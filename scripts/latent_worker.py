"""Windows inference adapter for ByteDance LatentSync 1.6, pinned by setup-latentsync.py.

Based on LatentSync latentsync/pipelines/lipsync_pipeline.py and audio2feature.py
(Copyright 2024 ByteDance Ltd. and/or its affiliates, Apache-2.0, see repo/LICENSE).
Changes: PyAV and the studio tracker, shared local Whisper/VAE, memory-bounded
sampling and source-rate compositing. Run in the isolated MuseTalk interpreter.
"""
import sys
from types import ModuleType

import av
import cv2
import numpy as np
import torch
import yaml
from diffusers import AutoencoderKL, DDIMScheduler
from scipy.signal import resample_poly
from transformers import WhisperFeatureExtractor, WhisperModel


def load_unet(setup):
    # Expose only the hash-verified model package. Bypass util's optional
    # training, GUI and command-line FFmpeg imports for its one logging call.
    package = "_studio_latentsync"
    for suffix in ("", ".models", ".utils", ".utils.util"):
        mod = ModuleType(package + suffix)
        mod.__path__ = [str(setup.REPO / "latentsync/models")] if suffix == ".models" else []
        sys.modules[mod.__name__] = mod
    mod.zero_rank_log = lambda logger, msg: logger.info(msg)
    from _studio_latentsync.models.unet import UNet3DConditionModel
    config = yaml.safe_load((setup.REPO / "configs/unet/stage2_512.yaml").read_text(encoding="utf8"))
    # PyYAML treats the upstream spelling 1e-5 as a string, unlike OmegaConf.
    config["model"]["norm_eps"] = float(config["model"]["norm_eps"])
    net, _ = UNet3DConditionModel.from_pretrained(config["model"], str(setup.MODEL), device="cpu")
    return net.eval().half().cuda()


def audio_features(extractor, encoder, voice):
    # Upstream keeps all five encoder states *before* final LayerNorm.
    signal = resample_poly(voice, 2, 3)
    inputs = extractor(signal, sampling_rate=16000, return_tensors="pt").input_features.cuda()
    last = []
    hook = encoder.layer_norm.register_forward_pre_hook(lambda _, args: last.append(args[0]))
    try:
        states = encoder(inputs, output_hidden_states=True).hidden_states
    finally:
        hook.remove()
    tokens = torch.stack((*states[:-1], last[0]), dim=2)[0]
    return tokens[:max(1, len(signal) // 320)].half()


def crop(frame, match):
    # The upstream 75:100 aligned crop places eyes near 20% and the nose near 40%.
    # Clamp the marked target inside the fixed 512px inpainting mask.
    (l, t, r, b), (cx, cy, width) = match
    w = max((r - l) * .82, (b - t) * .51)
    h = w * 4 / 3
    x = int(round(np.clip((l + r) / 2, cx - .23 * w, cx + .23 * w) - w * .5))
    y = int(round(cy - h * .61))
    w, h = round(w), round(h)
    matrix = np.float32([[w / 512, 0, x], [0, h / 512, y]])
    rgb = cv2.warpAffine(frame, matrix, (512, 512), flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
                         borderMode=cv2.BORDER_REPLICATE)
    return cv2.cvtColor(rgb, cv2.COLOR_BGR2RGB), (x, y, w, h, cx, cy, width)


def patch(prediction, coords, frame_size):
    # Discard the generated cheeks, nose, background and other speakers.
    x, y, w, h, cx, cy, width = coords
    left, right = max(0, int(cx - width)), min(frame_size[0], int(cx + width) + 1)
    top, bottom = max(0, int(cy - width)), min(frame_size[1], int(cy + width) + 1)
    xx, yy = np.meshgrid(np.arange(left, right), np.arange(top, bottom))
    radius = ((xx - cx) / (.79 * width)) ** 2 + ((yy - cy - .05 * width) / (.63 * width)) ** 2
    alpha = np.clip((1 - radius) / .57, 0, 1)
    alpha = (alpha * alpha * (3 - 2 * alpha))[..., None]
    mapped = cv2.remap(prediction, ((xx - x) * (512 / w)).astype("f"),
                       ((yy - y) * (512 / h)).astype("f"), cv2.INTER_LANCZOS4,
                       borderMode=cv2.BORDER_REPLICATE)
    return left, top, mapped[:, :, ::-1], alpha


class LatentSync:
    def __init__(self, setup, models):
        whisper = str(models / "whisper")
        self.extractor = WhisperFeatureExtractor.from_pretrained(whisper, local_files_only=True)
        self.encoder = WhisperModel.from_pretrained(whisper, local_files_only=True).encoder.eval().cuda()
        self.net = load_unet(setup)
        self.vae = AutoencoderKL.from_pretrained(str(models / "sd-vae"), torch_dtype=torch.float16,
                                                local_files_only=True, use_safetensors=True).eval().cuda()
        self.scheduler = DDIMScheduler.from_pretrained(str(setup.REPO / "configs"), local_files_only=True)
        self.scheduler.set_timesteps(20, device="cuda")
        mask = cv2.imdecode(np.fromfile(setup.REPO / "latentsync/utils/mask.png", np.uint8), 0)
        mask = cv2.resize(mask, (512, 512), interpolation=cv2.INTER_LANCZOS4)
        self.mask = torch.from_numpy(mask).cuda().half().view(1, 1, 512, 512) / 255
        self.noise = torch.randn((1, 4, 1, 64, 64), device="cuda", dtype=torch.float16,
                                 generator=torch.Generator(device="cuda").manual_seed(1247))

    def sample(self, frames, context):
        images = torch.from_numpy(np.stack(frames)).cuda().half().permute(0, 3, 1, 2) / 127.5 - 1
        count = len(frames)
        def encode(pixels):
            # Slice VAE in small batches so its activation peak stays independent of shot length.
            latent = torch.cat([self.vae.encode(part).latent_dist.sample() for part in pixels.split(2)])
            return latent.transpose(0, 1).unsqueeze(0) * .18215

        mask = torch.nn.functional.interpolate(self.mask, size=(64, 64)).unsqueeze(2)
        cond = torch.cat([mask.expand(1, 1, count, 64, 64), encode(images * self.mask), encode(images)], dim=1)
        z = self.noise.repeat(1, 1, count, 1, 1) * self.scheduler.init_noise_sigma
        silence = torch.zeros_like(context)
        for step in self.scheduler.timesteps:
            inputs = torch.cat([self.scheduler.scale_model_input(z, step), cond], dim=1)
            # Sequential CFG is equivalent to the two-item batch, with lower peak VRAM.
            quiet = self.net(inputs, step, encoder_hidden_states=silence).sample
            guided = self.net(inputs, step, encoder_hidden_states=context).sample
            z = self.scheduler.step(quiet + 1.5 * (guided - quiet), step, z).prev_sample
        pixels = torch.cat([self.vae.decode(p).sample for p in (z[0].transpose(0, 1) / .18215).split(2)])
        if not torch.isfinite(pixels).all():
            raise ValueError("LatentSync 输出异常，本次未替换视频。")
        return ((pixels.permute(0, 2, 3, 1).float().clamp(-1, 1) + 1) * 127.5).round().byte().cpu().numpy()

    def predict(self, video, info, drive, speaking, locate, folder, *, strict=False):
        width, height, count, rate = info
        torch.manual_seed(1247)
        audio = audio_features(self.extractor, self.encoder, drive)
        positions = {}
        batch = []
        fps = float(rate)

        def flush():
            if not batch:
                return
            # A single compact window at the end can be shorter than 16 frames.
            ix = torch.tensor([int((i + .5) * 50 / fps) for i, _, _ in batch], device="cuda")
            tokens = (ix[:, None] + torch.arange(-4, 6, device="cuda")).clamp(0, len(audio) - 1)
            context = audio[tokens].reshape(len(batch), 50, 384)
            predictions = self.sample([f for _, f, _ in batch], context)
            for (index, _, coords), pred in zip(batch, predictions):
                if not speaking[index]:
                    continue
                x, y, region, alpha = patch(pred, coords, (width, height))
                positions[index] = (x, y)
                rgba = np.dstack([region, np.rint(alpha * 255).astype(np.uint8)])
                cv2.imencode(".png", rgba)[1].tofile(folder / f"{index}.png")
            batch.clear()

        # A first-frame marker must be tracked from frame zero, even when its
        # first line is later. Stop after its last active context window.
        last = max(i for i, active in enumerate(speaking) if active) + 2
        with av.open(str(video), options={"protocol_whitelist": "file"}) as stream:
            for i, f in enumerate(stream.decode(video=0)):
                if i > last:
                    break
                frame = f.to_ndarray(format="bgr24")
                target = locate(frame)
                if strict and speaking[i] and not target:
                    raise ValueError(f"{i / fps:.2f} 秒处无法确认说话人，请检查嘴部标记或排除画外对白。")
                if not target or not any(speaking[max(0, i - 2):i + 3]):
                    flush()
                    continue
                batch.append((i, *crop(frame, target)))
                if len(batch) == 16:
                    flush()
            flush()
        if len(positions) < sum(speaking) * .2:
            raise ValueError("对白期间无法持续定位说话人，请标记嘴唇中心，或将画外对白排除在时间段外。")

        def edit(index, frame):
            if index not in positions:
                return None
            left, top = positions[index]
            data = cv2.imdecode(np.fromfile(folder / f"{index}.png", np.uint8), cv2.IMREAD_UNCHANGED)
            src = frame[top:top + data.shape[0], left:left + data.shape[1]]
            alpha = data[:, :, 3:].astype("f") / 255
            src[:] = np.rint(src * (1 - alpha) + data[:, :, :3] * alpha)
            return frame
        return edit
