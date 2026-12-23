"""Isolated MuseTalk 1.5 setup and local MP4/WAV worker for Windows."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
import hashlib
from importlib.metadata import distributions
import io
from itertools import chain
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from urllib.parse import urlsplit


LOCAL = Path(__file__).resolve().parent.parent / ".local"
HOME = LOCAL / "musetalk"
REPO = HOME / "repo"
VENV = HOME / "venv"
PYTHON = VENV / "Scripts/python.exe"
UV = LOCAL / "tools/bin/uv.exe"
MODELS = HOME / "models"
CACHE = HOME / "cache"
GITHUB = "https://raw.githubusercontent.com/TMElyralab/MuseTalk/69963839c0cdb66f63a6530c98a329dc3015138b/"
SOURCES = {
    "LICENSE": (1091, "b3cbfe5251275eee8273e17fe22cffda6d9b5e0913bea64fd3c3f0b338cfc227"),
    "NOTICE": (13900, "ec6c6630b6b4a3bd13dc62aec55fa55f346b1bd01c317b08f6a6f5f900bd4021"),
    "musetalk/models/unet.py": (1686, "05d5dadfde2e726b61d8387a4876336d4dcacc696636e8dcfec69863ce819256"),
    "musetalk/models/vae.py": (5419, "6ecde3f4417178d8a9de5ed6045e2a4832efa65189b10b0672cab68efe529d32"),
    "musetalk/utils/audio_processor.py": (4227, "b7b62f3daa99678576138bf581a6394a10d346571a2530a760d1299ffd622b81"),
    "musetalk/utils/blending.py": (5337, "f1be04977db7e6fa1551dfe66dfbdea1e2f32c8d237edaf5a75a0ca4ddd80b53"),
    "musetalk/utils/face_parsing/__init__.py": (4700, "c2824281e80458b81b7ecdde6cfd2b5f0224b022f41aaf1c61144a52163b2494"),
    "musetalk/utils/face_parsing/model.py": (10676, "05d69d1bd77fbca7b537602fe3f7851e8b2e1a3ea0279f383b4223598157e2d2"),
    "musetalk/utils/face_parsing/resnet.py": (3706, "a3419dabeff41c535e24f4d056b054c1bfc70d56f9ee430808b440005cc3189f"),
}
HF = "https://huggingface.co/"
MUSE = HF + "TMElyralab/MuseTalk/resolve/b32b9e5e6dcb70f4c9206ca35d094a6e9eec5975/musetalkV15/"
VAE = HF + "stabilityai/sd-vae-ft-mse/resolve/31f26fdeee1355a5c34592e401dd41e45d25a493/"
WHISPER = HF + "openai/whisper-tiny/resolve/169d4a4341b33bc18d8881c4b69c2e104e1cc0af/"
PARSER = HF + "ManyOtherFunctions/face-parse-bisent/resolve/0073b233a5a3c4b1377d4dbf49245017938a72b5/"
YUNET = "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/"
WEIGHTS = {
    "musetalkV15/musetalk.json": (MUSE, 748, "b822db87e503a283fbbee73617f89dcd294cb91c"),
    "musetalkV15/unet.pth": (MUSE, 3400074924, "7ebf6c98c181e20838e4c0054e96e944ac60d5d692cc01db42839fe11b787007"),
    "sd-vae/config.json": (VAE, 547, "0db26717579be63eb0ddbf15b43faa43700dfe5a"),
    "sd-vae/diffusion_pytorch_model.safetensors": (VAE, 334643276, "a1d993488569e928462932c8c38a0760b874d166399b14414135bd9c42df5815"),
    "whisper/config.json": (WHISPER, 1983, "417aa9de49a132dd3eb6a56d3be2718b15f08917"),
    "whisper/model.safetensors": (WHISPER, 151061672, "7ebd0e69e78190ffe1438491fa05cc1f5c1aa3a4c4db3bc1723adbb551ea2395"),
    "whisper/preprocessor_config.json": (WHISPER, 184990, "c2048dfa9fd94a052e62e908d2c4dfb18534b4d2"),
    "face-parse-bisent/79999_iter.pth": (PARSER, 53289463, "468e13ca13a9b43cc0881a9f99083a430e9c0a38abd935431d1c28ee94b26567"),
    "face_detection_yunet_2023mar.onnx": (YUNET, 232589, "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
}
WHEELS = {
    "torch-2.11.0+cu128-cp311-cp311-win_amd64.whl": (2753148611, "90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5"),
    "torchvision-0.26.0+cu128-cp311-cp311-win_amd64.whl": (9313819, "d26091b15cd6e3c74c148d9b68c9a901ad6fb9b0f66fa3ea3ab09f04132a07d3"),
}
PACKAGES = (
    "diffusers==0.36.0", "transformers==4.57.6", "huggingface-hub==0.36.0",
    "opencv-python-headless==4.11.0.86", "numpy==1.26.4", "librosa==0.11.0",
    "av==16.1.0", "einops==0.8.2", "accelerate==1.12.0",
)
MARKER = VENV / "musetalk-ready"
VERSION = hashlib.sha256(repr((PACKAGES, WHEELS, SOURCES)).encode()).hexdigest()


class JobError(Exception):
    """Only these messages may be surfaced to callers."""


def matches(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    # Large files use SHA-256. HF Git-tracked JSON files have a Git blob id.
    h = hashlib.sha256() if len(digest) == 64 else hashlib.sha1(f"blob {size}\0".encode())
    with path.open("rb") as src:
        for data in iter(lambda: src.read(2**20), b""):
            h.update(data)
    return h.hexdigest() == digest


def download(path, url, size, digest):
    if matches(path, size, digest):
        return
    if path.exists():
        raise ValueError(f"{path.name} 校验失败，请移走后重试。")
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"下载并校验 {path.name}", flush=True)
    curl = Path(os.environ["SystemRoot"]) / "System32/curl.exe"
    block = 32 * 1024**2
    folder = CACHE / digest
    folder.mkdir(parents=True, exist_ok=True)

    def fetch(start):
        end = min(start + block, size) - 1
        part = folder / str(start)
        count = end - start + 1
        if not part.is_file() or part.stat().st_size != count:
            bounds = ["--range", f"{start}-{end}"] if size > block else []
            subprocess.run([
                curl, "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                "--connect-timeout", "60", "--retry", "4", "--retry-all-errors",
                "--speed-time", "180", "--speed-limit", "2048", "--max-filesize", str(count),
                *bounds, "--output", part, url,
            ], check=True)
        if part.stat().st_size != count:
            raise ValueError(f"{path.name} 下载不完整，请重新运行安装。")
        return part

    temp = folder / "assembled"
    with ThreadPoolExecutor(max_workers=4) as workers, temp.open("wb") as dest:
        for part in workers.map(fetch, range(0, size, block)):
            with part.open("rb") as src:
                shutil.copyfileobj(src, dest)
            if size > block:
                print(f"{path.name} {dest.tell() * 100 // size}%", flush=True)
    if not matches(temp, size, digest):
        raise ValueError(f"{path.name} 校验失败，请移走缓存 {digest} 后重试。")
    temp.replace(path)
    for start in range(0, size, block):
        (folder / str(start)).unlink()
    folder.rmdir()


def dependency_wheels(uv, wheels):
    # Keep verified wheels as files. On Windows, concurrent scans can block uv
    # from renaming freshly extracted package directories in the shared cache.
    requirements = CACHE / "requirements.in"
    lock = CACHE / "pylock.toml"
    requirements.write_text("\n".join([*PACKAGES, *map(str, wheels)]), encoding="utf-8")
    uv("pip", "compile", "--quiet", "--python", PYTHON, "--default-index", "https://pypi.org/simple",
       "--only-binary", ":all:", "--format", "pylock.toml", "--output-file", lock, requirements)

    def fetch(item):
        # The Windows-specific soundfile wheel includes libsndfile.
        selected = min(item["wheels"], key=lambda w: "win_amd64" not in w["url"])
        url = selected["url"]
        source = urlsplit(url)
        name = Path(source.path).name
        if source.scheme != "https" or source.netloc != "files.pythonhosted.org" or not name.endswith(".whl"):
            raise ValueError("依赖来源不是官方 PyPI。")
        path = HOME / "wheels/pypi" / name
        download(path, url, selected["size"], selected["hashes"]["sha256"])
        return path

    packages = tomllib.loads(lock.read_text(encoding="utf-8"))["packages"]
    with ThreadPoolExecutor(max_workers=4) as workers:
        return list(workers.map(fetch, (p for p in packages if p["name"] not in ("torch", "torchvision"))))


def runtime():
    if runtime_ready():
        print("已安装 MuseTalk 推理组件。", flush=True)
        return
    if not UV.is_file():
        raise ValueError("缺少项目内的 .local/tools/bin/uv.exe。")
    CACHE.mkdir(parents=True, exist_ok=True)
    os.environ.update(TEMP=str(CACHE), TMP=str(CACHE), UV_PYTHON_INSTALL_DIR=str(LOCAL / "pythons"), UV_HTTP_TIMEOUT="180",
                      UV_HTTP_RETRIES="5", UV_CONCURRENT_DOWNLOADS="1", UV_CONCURRENT_INSTALLS="1")

    def uv(*args):
        subprocess.run([UV, "--no-config", "--cache-dir", LOCAL / "uv-cache", *args], check=True)

    if not PYTHON.is_file():
        base = sys.executable if sys.version_info[:2] == (3, 11) else "3.11"
        uv("venv", "--python", base, VENV)
    wheels = []
    for name, spec in WHEELS.items():
        shared = LOCAL / "qwen-tts/wheels" / name
        path = shared if matches(shared, *spec) else HOME / "wheels" / name
        if path != shared:
            download(path, "https://download-r2.pytorch.org/whl/cu128/" + name.replace("+", "%2B"), *spec)
        wheels.append(path)
    if not (VENV / "Lib/site-packages/pip").is_dir():
        subprocess.run([PYTHON, "-I", "-m", "ensurepip", "--upgrade"], check=True)
    resolved = dependency_wheels(uv, wheels)
    pip = [PYTHON, "-I", "-m", "pip", "--isolated", "--disable-pip-version-check", "--no-cache-dir"]
    subprocess.run([*pip, "install", "--no-index", "--no-deps", "--no-compile",
                    "--only-binary=:all:", *wheels, *resolved], check=True)
    subprocess.run([*pip, "check"], check=True)
    print("正在检查 NVIDIA 驱动、模型依赖和视频编解码器。首次加载可能需要几分钟。", flush=True)
    subprocess.run([PYTHON, "-I", "-B", Path(__file__).resolve(), "check-runtime"], cwd=HOME, check=True)
    MARKER.write_text(VERSION, encoding="ascii")


def setup(part):
    if part in ("all", "source", "runtime"):
        for name, spec in SOURCES.items():
            download(REPO / name, GITHUB + name, *spec)
    if part in ("all", "runtime"):
        runtime()
    if part in ("all", "model"):
        for name, (url, size, digest) in WEIGHTS.items():
            download(MODELS / name, url + Path(name).name, size, digest)


def runtime_ready():
    if not PYTHON.is_file() or not MARKER.is_file() or MARKER.read_text(encoding="ascii") != VERSION:
        return False
    packages = {(dist.name or "").lower().replace("_", "-"): dist.version
                for dist in distributions(path=[str(VENV / "Lib/site-packages")])}
    required = dict(item.split("==") for item in PACKAGES)
    required.update({name.split("-")[0]: name.split("-")[1] for name in WHEELS})
    return all(packages.get(name) == version for name, version in required.items())


def status():
    if not runtime_ready():
        return False, "请安装或更新 MuseTalk 推理组件。"
    for name, spec in SOURCES.items():
        if not matches(REPO / name, *spec):
            return False, "MuseTalk 源码缺失或校验失败。"
    for name, (_, size, _) in WEIGHTS.items():
        path = MODELS / name
        if not path.is_file() or path.stat().st_size != size:
            return False, f"MuseTalk 尚缺少 {path.name}。"
    return True, "MuseTalk 1.5 已就绪。"


def job_paths(data):
    try:
        request = json.loads(data.decode("utf-8"))
    except (ValueError, UnicodeError):
        raise JobError("需要 UTF-8 JSON。") from None
    if not isinstance(request, dict) or any(not isinstance(request.get(k), str) for k in ("video", "audio", "output")):
        raise JobError("需要本机视频、配音和输出路径。")
    video, audio, output = (Path(request[k]) for k in ("video", "audio", "output"))
    job = video.parent
    if (job.parent != LOCAL / "jobs" or not re.fullmatch(r"sync-[a-zA-Z0-9_-]{1,80}", job.name)
            or audio.parent != job or output.parent != job
            or video.name not in ("input.mp4", "input.webm")
            or audio.name != "speech.wav" or output.name != "output.mp4"):
        raise JobError("仅支持项目口型任务目录内的 MP4、WebM 和 WAV 文件。")
    if any(p.is_symlink() or p.resolve() != p for p in (job, video, audio, output)):
        raise JobError("不允许链接或外部路径。")
    if output.exists() or not all(p.is_file() and 0 < p.stat().st_size <= 36 * 1024**2 for p in (video, audio)):
        raise JobError("输入文件无效或输出文件已存在。")
    return video, audio, output, mouth_hint(request)


def mouth_hint(request):
    if "mouth" not in request:
        return None
    hint = request["mouth"]
    if isinstance(hint, dict) and all(type(hint.get(k)) in (float, int) for k in ("x", "y", "width")):
        x, y, w = hint["x"], hint["y"], hint["width"]
        if .01 <= w <= .45 and w / 2 <= x <= 1 - w / 2 and 0 < y < 1:
            return x, y, w
    raise JobError("嘴部定位超出画面，请重新点选。")


def prepare_worker():
    # The official face parser expects ./models. Only load the verified subset of the repo.
    os.chdir(HOME)
    sys.path.insert(0, str(REPO))
    os.environ.update(
        HF_HOME=str(CACHE / "hf"), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
        HF_HUB_DISABLE_TELEMETRY="1", DO_NOT_TRACK="1", TORCH_HOME=str(CACHE / "torch"),
        TORCH_FORCE_WEIGHTS_ONLY_LOAD="1", NUMBA_CACHE_DIR=str(CACHE / "numba"),
    )


def check_runtime():
    prepare_worker()
    import av
    import cv2
    import torch
    from musetalk.models.unet import UNet
    from musetalk.models.vae import VAE as MuseVAE
    from musetalk.utils.audio_processor import AudioProcessor
    from musetalk.utils.blending import get_image
    from musetalk.utils.face_parsing import FaceParsing
    from transformers import WhisperModel

    av.Codec("libx264", "w")
    av.Codec("aac", "w")
    if not torch.cuda.is_available() or not hasattr(cv2, "FaceDetectorYN"):
        raise JobError("请检查 NVIDIA 驱动和 OpenCV 人脸检测组件。")


def open_video(path):
    import av
    return av.open(str(path), format="mov" if path.suffix == ".mp4" else "matroska",
                   options={"protocol_whitelist": "file"})


def measure(video):
    # WebM often has no frame count. Decode once to get the real frame count;
    # do not keep a full shot in RAM or loop frames to fit the voice track.
    with open_video(video) as source:
        stream = source.streams.video[0]
        w, h = stream.width, stream.height
        if not (0 < w * h <= 4096 * 2160) or w % 2 or h % 2:
            raise JobError("请使用宽高为偶数的有效视频。")
        count = 0
        for frame in source.decode(video=0):
            count += 1
            if count > 1800 or (frame.width, frame.height) != (w, h):
                raise JobError("视频帧数或画面尺寸无效。")
        if not count:
            raise JobError("视频中没有可用画面。")
        if stream.duration:
            duration = stream.duration * stream.time_base
        elif source.duration:
            duration = Fraction(source.duration, 1_000_000)
        else:
            duration = Fraction(count, 1) / (stream.average_rate or stream.guessed_rate or 24)
        if not Fraction(1, 4) <= duration <= 30:
            raise JobError("镜头时长应在 0.25 到 30 秒之间。")
        rate = (count / duration).limit_denominator(1000)
        if not 1 <= rate <= 120:
            raise JobError("视频帧率无效。")
        return w, h, count, rate


def read_voice(path, duration):
    import av
    import numpy as np

    target = round(duration * 24000)
    samples = np.zeros(target, dtype=np.float32)
    written = 0
    converter = av.AudioResampler(format="fltp", layout="mono", rate=24000)
    with av.open(str(path), format="wav", options={"protocol_whitelist": "file"}) as source:
        for frame in chain(source.decode(audio=0), (None,)):
            for converted in converter.resample(frame):
                chunk = converted.to_ndarray()[0]
                if written + len(chunk) > target + 1200:
                    raise JobError("配音时长超过镜头，请缩短台词或延长镜头。")
                take = min(len(chunk), max(0, target - written))
                samples[written:written + take] = chunk[:take]
                written += len(chunk)
    if not written or not np.isfinite(samples).all():
        raise JobError("配音文件无效。")
    return samples


def apply_face_delta(source, before, after, bt709):
    """Apply only model changes, retaining native luma and chroma elsewhere.

    RGB round trips can shift the exposure of an entire YUV frame. Difference
    two identical conversions so a silent frame and a spoken one stay matched.
    """
    import av
    import numpy as np

    original = source.to_ndarray(format="yuv420p")
    rows, cols = np.where(np.any(before != after, axis=2))
    if not len(rows):
        return source.reformat(format="yuv420p")
    # Even coordinates align 4:2:0 chroma. Include an unchanged guard band.
    w, h = source.width, source.height
    left, top = max(0, int(cols.min()) - 6) & ~1, max(0, int(rows.min()) - 6) & ~1
    right, bottom = min(w, int(cols.max()) + 8) & ~1, min(h, int(rows.max()) + 8) & ~1

    def convert(pixels):
        crop = np.ascontiguousarray(pixels[top:bottom, left:right])
        rgb = av.VideoFrame.from_ndarray(crop, format="bgr24")
        return rgb.reformat(format="yuv420p", dst_colorspace="ITU709" if bt709 else "ITU601").to_ndarray()

    delta = convert(after).astype(np.int16) - convert(before)
    height = bottom - top
    y = original[top:bottom, left:right]
    y[:] = np.clip(y + delta[:height], 0, 255)
    chroma = original[h:].reshape(2, h // 2, w // 2)
    uv = chroma[:, top // 2:bottom // 2, left // 2:right // 2]
    uv[:] = np.clip(uv + delta[height:].reshape(uv.shape), 0, 255)
    return av.VideoFrame.from_ndarray(original, format="yuv420p")


def encode(video, dest, info, samples, edit, speaking):
    import av

    width, height, count, fps = info
    with open_video(video) as source, av.open(str(dest), "w", format="mp4", options={"movflags": "+faststart"}) as out:
        image = out.add_stream("libx264", rate=fps, options={"crf": "14", "preset": "fast"})
        image.width, image.height, image.pix_fmt = width, height, "yuv420p"
        bt709 = source.streams.video[0].codec_context.colorspace == 1
        if bt709:
            image.codec_context.colorspace = 1
            image.codec_context.color_range = 1
        voice = out.add_stream("aac", rate=24000)
        voice.layout = "mono"
        found = 0
        for i, frame in enumerate(source.decode(video=0)):
            original = frame.to_ndarray(format="bgr24")
            changed = edit(i, original.copy())
            if changed is not None:
                found += 1
            if changed is None:
                rendered = frame.reformat(format="yuv420p")
            else:
                rendered = apply_face_delta(frame, original, changed, bt709)
            rendered.pts, rendered.time_base = i, 1 / fps
            out.mux(image.encode(rendered))
        if found < sum(speaking) * 0.2:
            raise JobError("对白时没有检测到足够清晰的人脸，请标记说话人的嘴部或使用画外音。")
        out.mux(image.encode())
        for offset in range(0, len(samples), 1024):
            chunk = samples[offset:offset + 1024].reshape(1, -1)
            frame = av.AudioFrame.from_ndarray(chunk, format="fltp", layout="mono")
            frame.sample_rate, frame.pts, frame.time_base = 24000, offset, Fraction(1, 24000)
            out.mux(voice.encode(frame))
        out.mux(voice.encode())
    with open_video(dest) as check:
        stream = check.streams.video[0]
        if (not check.streams.audio or stream.frames != count
                or abs(stream.duration * stream.time_base - count / fps) > Fraction(1, 1000)):
            raise JobError("输出视频时长校验失败。")


def speech_frames(samples, count, fps):
    import numpy as np

    # Keep the original drawing during pauses, including the silence appended
    # to short lines. A small guard band includes lip closures and consonants.
    span = 24000 / float(fps)
    energy = np.array([np.sqrt(np.mean(samples[round(i * span):round((i + 1) * span)] ** 2))
                       for i in range(count)])
    if not energy.size or energy.max() < 1e-5:
        raise JobError("没有检测到有效的对白声音。")
    threshold = max(1e-5, float(energy.max()) * .025)
    pad = max(1, round(float(fps) * .07))
    return [bool(np.max(energy[max(0, i - pad):i + pad + 1]) >= threshold) for i in range(count)]


def face_locator(width, height, hint=None, need_lips=False):
    import cv2
    import numpy as np

    # YuNet replaces DWPose + mmcv CUDA extensions on Windows. Track a single
    # dominant face. Leave ambiguous or occluded frames untouched.
    scale = min(1.0, 800 / max(width, height))
    size = (round(width * scale), round(height * scale))
    detector = cv2.FaceDetectorYN.create("models/face_detection_yunet_2023mar.onnx", "", size, 0.7)
    previous = None
    anchor = np.array([hint[0] * width, hint[1] * height], dtype=np.float32) if hint else None
    gray = None
    initial_width = None
    missing = 0

    def locate(frame):
        nonlocal previous, gray, anchor, initial_width, missing
        image = cv2.resize(frame, size, interpolation=cv2.INTER_AREA) if scale != 1 else frame
        _, rows = detector.detect(image)
        faces = sorted(rows / scale, key=lambda row: row[2] * row[3], reverse=True) if rows is not None else []
        region = None
        if hint:
            # Bind the click to one detected face. Follow the actual mouth with
            # optical flow; never fall back to a bigger face when the speaker exits.
            current = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            if gray is not None and not missing:
                tracked, valid, err = cv2.calcOpticalFlowPyrLK(
                    gray, current, anchor.reshape(1, 1, 2), None, winSize=(25, 25), maxLevel=2)
                if valid[0, 0] and err[0, 0] < 18 and np.linalg.norm(tracked[0, 0] - anchor) < initial_width * .28:
                    anchor = tracked[0, 0]
            gray = current
            candidates = []
            for row in faces:
                center = (row[10:12] + row[12:14]) * .5
                distance = np.linalg.norm(center - anchor)
                if initial_width and not .55 < row[2] / initial_width < 1.8:
                    continue
                if distance <= row[2] * .34:
                    candidates.append((distance, row))
            if len(candidates) != 1 or missing > 5:
                if initial_width is None:
                    raise JobError("首帧未能定位说话人的脸，请在嘴唇中心重新点选。")
                missing += 1
                return None
            face = candidates[0][1]
            missing = 0
            if initial_width is None:
                initial_width = face[2]
            lip_width = np.clip(hint[2] * width * face[2] / initial_width, .12 * face[2], .58 * face[2])
            region = (*anchor, float(lip_width))
        else:
            if not faces or (len(faces) > 1 and faces[1][2] * faces[1][3] > 0.6 * faces[0][2] * faces[0][3]):
                previous = None
                return None
            face = faces[0]
            if need_lips:
                center = (face[10:12] + face[12:14]) * .5
                span = np.clip(np.linalg.norm(face[10:12] - face[12:14]), .20 * face[2], .53 * face[2])
                region = (*center, float(span))
        x, y, w, h = face[:4]
        # Center the unmasked half around the bridge of the nose, as in v1.5.
        nose_bridge = ((face[5] + face[7]) / 2 + face[9]) / 2
        top = max(y - h * 0.12, min(y + h * 0.15, 2 * nose_bridge - (y + h)))
        pad = .1 * w if hint else 0
        box = (max(0, x - pad), max(0, top), min(width, x + w + pad), min(height, y + h + 10))
        if box[2] - box[0] < 48 or box[3] - box[1] < 48:
            previous = None
            return None
        if previous and max(abs(a - b) for a, b in zip(box, previous)) < 0.15 * w:
            box = tuple(0.7 * a + 0.3 * b for a, b in zip(box, previous))
        previous = box
        return tuple(round(float(v)) for v in box), region

    return locate


def face_parser(device):
    import torch
    from musetalk.utils.face_parsing import FaceParsing
    from musetalk.utils.face_parsing.model import BiSeNet

    class LocalParser(FaceParsing):
        def model_init(self):
            # Upstream first opens a redundant ResNet-18 TAR checkpoint, which
            # PyTorch >= 2.6 refuses in weights-only mode. The full, fine-tuned
            # BiSeNet checkpoint already contains the entire ResNet backbone.
            state = torch.load(MODELS / "face-parse-bisent/79999_iter.pth", map_location="cpu", weights_only=True)
            with io.BytesIO() as backbone:
                torch.save({k.removeprefix("cp.resnet."): v for k, v in state.items()
                            if k.startswith("cp.resnet.")}, backbone)
                backbone.seek(0)
                net = BiSeNet(backbone)
            net.load_state_dict(state, strict=True)
            return net.eval().to(device)

    return LocalParser(left_cheek_width=90, right_cheek_width=90)


def blend_lips(frame, prediction, box, region):
    """Feather only the selected lips. Match local colour without redrawing the jaw."""
    import cv2
    import numpy as np

    x, y, x2, y2 = box
    cx, cy, width = region
    patch = frame[y:y2, x:x2]
    yy, xx = np.ogrid[y:y2, x:x2]
    radius = ((xx - cx) / (.85 * width)) ** 2 + ((yy - cy) / (.65 * width)) ** 2
    ring = (radius > .6) & (radius < 1.2)
    if not ring.any():
        return None
    alpha = np.clip((1 - radius) / .64, 0, 1)[..., None]
    enhanced = prediction.astype(np.float32)
    enhanced += .52 * (enhanced - cv2.GaussianBlur(enhanced, (0, 0), max(.8, width * .053)))
    delta = enhanced - patch
    offset = np.clip(np.median(delta[ring], axis=0), -26, 26)
    patch[:] = np.clip(np.rint(patch + alpha * (delta - offset)), 0, 255)
    return frame


def whisper_index(index, fps, size):
    # The upstream feature window assumes 2 Whisper tokens per video frame.
    # Keep that 25 Hz grid even for 16/32 fps footage and sample the frame centre.
    return min(size - 1, int((index + .5) * 25 / float(fps)))


def timing_settings(request):
    model = request.get("model", "musetalk")
    offset = request.get("offsetMs", 0)
    start, end = request.get("start", 0), request.get("end")
    if model not in ("musetalk", "latentsync"):
        raise JobError("不支持的口型模型。")
    if type(offset) is not int or abs(offset) > 300:
        raise JobError("口型偏移必须在正负 300 毫秒内。")
    if "start" in request or "end" in request:
        if ("start" not in request or type(start) not in (float, int)
                or type(end) not in (float, int) or not 0 <= start < end <= 30):
            raise JobError("口型时间段无效。")
    return model, start, end, offset


def segment_settings(request):
    if "segments" not in request:
        return None
    if request.get("model") != "latentsync" or any(k in request for k in ("start", "end", "mouth")):
        raise JobError("分段口型仅支持 LatentSync，不能同时指定整镜嘴部或时间段。")
    parts = request["segments"]
    if not isinstance(parts, list) or not 1 <= len(parts) <= 24:
        raise JobError("请指定 1 到 24 段画内对白。")
    segments = []
    previous = 0
    for number, part in enumerate(parts, 1):
        if not isinstance(part, dict) or "mouth" not in part:
            raise JobError(f"第 {number} 段对白需要标记说话人的嘴部。")
        start, end = part.get("start"), part.get("end")
        if (type(start) not in (int, float) or type(end) not in (int, float)
                or not previous <= start < end <= 30):
            raise JobError(f"第 {number} 段对白时间无效，请按时间排序且不要重叠。")
        try:
            segments.append((start, end, mouth_hint(part)))
        except JobError as exc:
            raise JobError(f"第 {number} 段对白的{exc}") from None
        previous = end
    return segments


def drive_track(voice, start, end, offset):
    """Isolate the requested span and move only the model conditioning, never the export audio."""
    import numpy as np
    first, last = round(start * 24000), len(voice) if end is None else round(end * 24000)
    if first >= len(voice) or last > len(voice) + 240:
        raise JobError("口型时间段超出视频。")
    shift = offset * 24
    out = np.zeros_like(voice)
    lo, hi = max(first, first + shift), min(len(voice), last, last + shift, len(voice) + shift)
    if lo < hi:
        out[lo:hi] = voice[lo - shift:hi - shift]
    return out


def speech_window(voice, start, end, offset, count, fps):
    drive = drive_track(voice, start, end, offset)
    speaking = [active and start <= (i + .5) / float(fps) < (end or 31)
                for i, active in enumerate(speech_frames(drive, count, fps))]
    if not any(speaking):
        raise JobError("所选时间段没有可用于口型同步的对白。")
    return drive, speaking


def segment_predictions(runner, video, info, voice, segments, offset, folder):
    """Each first-frame target gets an isolated conditioning track and tracker.

    Group repeated turns by anchor. All predictions use the untouched input,
    and the disjoint speaking masks allow a single final encode.
    """
    import numpy as np
    width, height, count, fps = info
    owners = [None] * count
    tracks = {}
    for number, (start, end, hint) in enumerate(segments, 1):
        try:
            drive, speaking = speech_window(voice, start, end, offset, count, fps)
        except JobError as exc:
            raise JobError(f"第 {number} 段对白无法同步。{exc}") from None
        if hint not in tracks:
            tracks[hint] = (np.zeros_like(voice), [False] * count)
        isolated, active = tracks[hint]
        isolated += drive
        for i, talking in enumerate(speaking):
            if talking:
                owners[i] = (number, hint)
                active[i] = True

    edits = {}
    for hint, (isolated, active) in tracks.items():
        locate = face_locator(width, height, hint, need_lips=True)
        try:
            edits[hint] = runner.predict(video, info, isolated, active, locate, folder, strict=True)
        except (JobError, ValueError) as exc:
            turns = "、".join(str(n) for n, (_, _, h) in enumerate(segments, 1) if h == hint)
            raise JobError(f"第 {turns} 段对白同步失败。{exc}") from None

    def edit(index, frame):
        if owners[index] is None:
            return None
        number, hint = owners[index]
        changed = edits[hint](index, frame)
        if changed is None:
            raise JobError(f"第 {number} 段对白未定位到说话人，请重新标记嘴部。")
        return changed

    return edit, [owner is not None for owner in owners]


def local_module(name):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def render(video, audio, output, hint=None, timing=("musetalk", 0, None, 0), segments=None):
    prepare_worker()
    import torch
    info = measure(video)
    width, height, count, fps = info
    voice = read_voice(audio, count / fps)
    model_name, start, end, offset = timing
    if segments is None:
        drive, speaking = speech_window(voice, start, end, offset, count, fps)
        locate = face_locator(width, height, hint, need_lips=model_name == "latentsync")
    if not torch.cuda.is_available():
        raise JobError("本机口型同步需要可用的 NVIDIA GPU。")
    if model_name == "latentsync":
        adapter = local_module("latent_worker")
        setup = local_module("setup-latentsync")
        try:
            setup.verified()
            with torch.inference_mode(), tempfile.TemporaryDirectory(dir=output.parent) as temp:
                runner = adapter.LatentSync(setup, MODELS)
                if segments is None:
                    predictions = runner.predict(video, info, drive, speaking, locate, Path(temp))
                else:
                    predictions, speaking = segment_predictions(
                        runner, video, info, voice, segments, offset, Path(temp))
                result = Path(temp) / "render.mp4"
                encode(video, result, info, voice, predictions, speaking)
                result.rename(output)
        except ValueError as exc:
            raise JobError(str(exc)) from None
        return
    import cv2
    from scipy.signal import resample_poly
    from transformers import WhisperModel
    from musetalk.models.unet import UNet
    from musetalk.models.vae import VAE as MuseVAE
    from musetalk.utils.audio_processor import AudioProcessor
    from musetalk.utils.blending import get_image
    device = torch.device("cuda:0")
    with torch.inference_mode():
        processor = AudioProcessor("models/whisper")
        whisper = WhisperModel.from_pretrained("models/whisper", local_files_only=True)
        whisper.to(device=device, dtype=torch.float16).eval()
        signal = resample_poly(drive, 2, 3)
        features = processor.feature_extractor(signal, return_tensors="pt", sampling_rate=16000).input_features
        # Passing 16 directly adds 8 tokens of left padding instead of 4.
        try:
            chunks = processor.get_whisper_chunk(
                [features], device, torch.float16, whisper, len(signal), fps=25,
            )
        except SystemExit:
            # The upstream helper exits directly when it cannot align a frame.
            raise JobError("配音与视频时长对齐失败。") from None
        del whisper, processor, features
        torch.cuda.empty_cache()
        model = UNet("models/musetalkV15/musetalk.json", "models/musetalkV15/unet.pth",
                     use_float16=True, device=device)
        model.model.eval()
        position = model.pe.half().to(device)
        vae = MuseVAE("models/sd-vae", use_float16=True)
        vae.vae.eval()
        parser = None if hint else face_parser(device)
        timestep = torch.tensor([0], device=device)

        def edit(index, frame):
            match = locate(frame)
            if match is None or not speaking[index]:
                return None
            box, region = match
            x, y, x2, y2 = box
            crop = cv2.resize(frame[y:y2, x:x2], (256, 256), interpolation=cv2.INTER_LANCZOS4)
            # Keep the VAE sampling noise stable between neighbouring frames.
            torch.cuda.manual_seed(1234)
            latent = vae.get_latents_for_unet(crop)
            offset = whisper_index(index, fps, len(chunks))
            condition = position(chunks[offset:offset + 1])
            result = model.model(latent, timestep, encoder_hidden_states=condition).sample
            mouth = cv2.resize(vae.decode_latents(result)[0], (x2 - x, y2 - y))
            if region is not None:
                return blend_lips(frame, mouth, box, region)
            return get_image(frame, mouth, box, mode="jaw", fp=parser)

        with tempfile.TemporaryDirectory(dir=output.parent) as stage:
            result = Path(stage) / "render.mp4"
            encode(video, result, info, voice, edit, speaking)
            result.rename(output)


def report(ready, detail):
    print(json.dumps({"ready": ready, "ok": ready, "detail": detail}, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    actions = parser.add_subparsers(dest="action", required=True)
    setup_args = actions.add_parser("setup")
    setup_args.add_argument("--part", choices=("source", "model", "runtime", "all"), default="all")
    actions.add_parser("status")
    actions.add_parser("run")
    actions.add_parser("check-runtime")
    args = parser.parse_args()
    if args.action == "setup":
        setup(args.part)
        report(*status())
        return 0
    if args.action == "check-runtime":
        check_runtime()
        return 0
    if args.action == "status":
        ready, detail = status()
        try:
            latent, note = local_module("setup-latentsync").status()
        except (ImportError, OSError, ValueError):
            latent, note = False, "需要安装 LatentSync。"
        print(json.dumps(dict(ready=ready, ok=ready, detail=detail, segmented=True,
                              latentsync=dict(ready=latent, detail=note)), ensure_ascii=False), flush=True)
        return 0
    data = sys.stdin.buffer.read(16385)
    if len(data) > 16384:
        raise JobError("口型请求过大。")
    paths = job_paths(data)
    request = json.loads(data)
    timing = timing_settings(request)
    segments = segment_settings(request)
    ready, detail = status()
    if not ready:
        raise JobError(detail)
    if Path(sys.prefix) != VENV or not sys.flags.isolated:
        return subprocess.run([PYTHON, "-I", "-B", Path(__file__).resolve(), "run"],
                              cwd=HOME, input=data, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode
    if timing[0] == "musetalk":
        for name, (_, size, digest) in WEIGHTS.items():
            if not matches(MODELS / name, size, digest):
                raise JobError("MuseTalk 模型校验失败，请重新安装。")
    render(*paths, timing=timing, segments=segments)
    report(True, "口型同步完成。")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except JobError as exc:
        report(False, str(exc))
        sys.exit(1)
    except Exception as exc:
        if sys.argv[1:2] in (["setup"], ["check-runtime"]):
            raise
        memory = isinstance(exc, MemoryError) or re.search("out of memory|allocation failed|paging file", str(exc), re.I)
        report(False, "显存或内存不足，请释放资源或切换口型模型。" if memory else "请检查口型模型安装和媒体格式。")
        sys.exit(1)
