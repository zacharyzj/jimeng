"""KEEP video face restoration, loaded only on explicit request by postprocess.py."""
import sys
from pathlib import Path

# The ComfyUI embedded interpreter has an isolated ._pth. Status must remain cheap.
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import keep_setup


def ready():
    return keep_setup.ready()


def load_model():
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("KEEP 需要可用的 NVIDIA CUDA 显卡。")
    return keep_setup.load_cpu().to("cuda")


def infer(net, crops):
    import numpy as np
    import torch

    # KEEP needs at least one optical-flow pair even at the edge of a track.
    with torch.inference_mode():
        bgr = np.stack(crops if len(crops) > 1 else crops * 2)
        video = torch.from_numpy(bgr).to("cuda").flip(-1).permute(0, 3, 1, 2).float()
        video = video.div_(127.5).sub_(1).unsqueeze(0)
        out = net(video, need_upscale=False)[0, :len(crops)]
        if not torch.isfinite(out).all():
            raise ValueError("KEEP 输出无效")
        return out.add_(1).mul_(127.5).round_().clamp_(0, 255).byte().permute(0, 2, 3, 1).flip(-1).cpu().numpy()


def local_blend(image, mat, restored, strength):
    """Paste the inner face only. Preserve original low-frequency light and skin colour."""
    import cv2
    import numpy as np

    inv = cv2.invertAffineTransform(mat)
    center = inv[:, :2] @ [256., 290.] + inv[:, 2]
    scale = np.linalg.norm(inv[:, 0])
    radius = 175 * scale
    x, y = np.maximum(0, np.floor(center - radius).astype(int))
    x2, y2 = np.minimum(image.shape[1::-1], np.ceil(center + radius).astype(int))
    if x >= x2 or y >= y2:
        return
    roi = image[y:y2, x:x2]
    dy, dx = np.mgrid[y:y2, x:x2].astype(np.float32)
    u = (mat[0, 0] * dx + mat[0, 1] * dy + mat[0, 2] - 256) / 137
    v = (mat[1, 0] * dx + mat[1, 1] * dy + mat[1, 2] - 290) / 164
    alpha = np.clip((1. - u * u - v * v) * 2., 0., 1.)
    alpha = (strength * alpha * alpha * (3. - 2. * alpha))[:, :, None]
    # The aligned eyes lie at (193,240) and (319,240). Preserve the source
    # eyelid aperture and gaze during blinks with a soft, local reduction.
    # At 60% overall strength the iris centres receive 33%, not a new gaze.
    eye_dist = ((np.abs(u * 137) - 63) / 43) ** 2 + ((v * 164 + 50) / 24) ** 2
    eye_weight = np.clip(1. - eye_dist / 2., 0., 1.)
    alpha *= (1. - .45 * eye_weight ** 2 * (3. - 2. * eye_weight))[:, :, None]
    # Area resample *before* warping. Direct subsampling of a 512px restoration
    # into a 30px face produces sparkling eyes and unstable high frequencies.
    dim = min(512, max(32, int(round(512 * scale * 1.35))))
    patch = cv2.resize(restored, (dim, dim), interpolation=cv2.INTER_AREA)
    inv[:, 2] -= (x, y)
    inv[:, :2] *= 512 / dim
    inv[:, 2] += inv[:, :2] @ np.full(2, .5 * (1 - dim / 512))
    target = cv2.warpAffine(patch, inv, (x2 - x, y2 - y), borderMode=cv2.BORDER_REPLICATE)
    delta = target.astype(np.float32) - roi
    delta -= cv2.GaussianBlur(delta, (0, 0), max(1.8, 40 * scale)) * .9
    roi[:] = np.clip(np.rint(roi + alpha * np.clip(delta, -78, 78)), 0, 255).astype(np.uint8)


def windows(images, plan, predict, window=10, overlap=2):
    """Bound decoded memory. Overlap *same-track* predictions across temporal windows."""
    from itertools import islice
    import cv2

    if not 0 < overlap < window / 2:
        raise ValueError("invalid overlap")
    frames, pending = [], []
    start = 0
    while start < len(plan):
        count = min(window, len(plan) - start)
        frames.extend(islice(images, count - len(frames)))
        if len(frames) != count:
            raise ValueError("视频解码帧数不一致")
        pending.extend({} for _ in range(count - len(pending)))
        last = start + count == len(plan)
        visible = plan[start:start + count]
        for key in sorted(set().union(*visible)):
            i = 0
            while i < count:
                if key not in visible[i]:
                    i += 1
                    continue
                first = i
                crops = []
                while i < count and key in visible[i]:
                    mat, _ = visible[i][key]
                    crops.append(cv2.warpAffine(frames[i], mat, (512, 512), flags=cv2.INTER_CUBIC,
                                                borderMode=cv2.BORDER_REFLECT_101))
                    i += 1
                if all(key in pending[j] for j in range(first, i)):
                    continue
                if not last and first >= count - overlap:
                    continue
                for j, face in enumerate(predict(crops), first):
                    if key in pending[j]:
                        weight = (j + 1) / (overlap + 1)
                        face = cv2.addWeighted(pending[j][key], 1 - weight, face, weight, 0)
                    pending[j][key] = face.copy()
        commit = count if last else count - overlap
        for j in range(commit):
            if visible[j].keys() != pending[j].keys():
                raise ValueError("修复轨迹不完整")
            yield frames[j], visible[j], pending[j]
        start += commit
        frames, pending = frames[commit:], pending[commit:]
    if next(images, None) is not None:
        raise ValueError("视频解码帧数不一致")


def restore_video(src, dst, strength=0.6):
    import av
    import gc

    if not .1 <= strength <= 1:
        raise ValueError("修复强度超出范围")
    keep_setup.verify()
    if str(keep_setup.SITE) not in sys.path:
        sys.path.insert(0, str(keep_setup.SITE))
    from keep_tracking import analyze

    def decoded(container):
        for frame in container.decode(video=0):
            if (frame.width, frame.height) != (w, h):
                raise ValueError("视频尺寸变化")
            yield frame.to_ndarray(format="bgr24")

    with av.open(str(src)) as source:
        stream = source.streams.video[0]
        w, h = stream.width, stream.height
        fps = stream.average_rate or stream.guessed_rate
        plan, detected = analyze(decoded(source), keep_setup.YUNET, fps * 60.1)
    repaired = sum(map(len, plan))
    report = dict(tracks=len(set().union(*plan)), frames=sum(bool(f) for f in plan),
                  faces=repaired, skipped=detected - repaired)
    model = None
    try:
        if repaired:
            import torch
            model = load_model()
        with av.open(str(src)) as source, av.open(str(dst), "w", format="matroska") as target:
            video = target.add_stream("ffv1", rate=fps)
            video.width, video.height, video.pix_fmt = w, h, "bgr0"
            processed = windows(decoded(source), plan, lambda crops: infer(model, crops))
            for index, (image, visible, restored) in enumerate(processed):
                for key, (mat, opacity) in visible.items():
                    local_blend(image, mat, restored[key], strength * opacity)
                frame = av.VideoFrame.from_ndarray(image, format="bgr24")
                frame.pts = index
                for packet in video.encode(frame):
                    target.mux(packet)
            for packet in video.encode():
                target.mux(packet)
        return report
    finally:
        if model is not None:
            del model
            gc.collect()
            torch.cuda.empty_cache()
