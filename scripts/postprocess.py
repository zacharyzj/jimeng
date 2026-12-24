"""One-shot local enhancement using native nodes from the pinned ComfyUI portable runtime."""
import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import traceback
from contextlib import redirect_stdout
from fractions import Fraction
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))  # The embeddable Windows interpreter uses an isolated ._pth.
LOCAL = SCRIPTS.parent / ".local"
JOBS = LOCAL / "jobs"
COMFY = LOCAL / "ComfyUI_windows_portable" / "ComfyUI"
MODELS = COMFY / "models"
LABELS = {"deflicker": "减闪", "interpolate": "RIFE", "upscale": "Real-ESRGAN"}
EFFECTS = {"restoreFaces": "KEEP 修脸", **LABELS}
KEEP_MISSING = "KEEP 修脸未就绪，请运行 npm run local:keep。"
WEIGHTS = {
    "interpolate": (
        "frame_interpolation/rife_v4.26.safetensors", 22674688,
        "151874592c877740e5db11522f4514df569eeafb0a0fcb2696f16e9e8d317c94",
        "https://huggingface.co/Comfy-Org/Frame-Interpolation/resolve/"
        "aa7009be4d1471ea0bac91d6fe4d7e4b637cbbfc/frame_interpolation/rife_v4.26.safetensors",
    ),
    "upscale": (
        "upscale_models/RealESRGAN_x2plus.pth", 67061725,
        "49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb",
        "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth",
    ),
}


class JobError(Exception):
    pass


def verified(path, name):
    _, size, sha256, _ = WEIGHTS[name]
    if path.is_file() and path.stat().st_size == size:
        with path.open("rb") as f:
            return hashlib.file_digest(f, "sha256").hexdigest() == sha256
    return False


def install(name):
    rel, size, _, url = WEIGHTS[name]
    target = MODELS / rel
    if target.exists():
        if not verified(target, name):
            raise JobError(f"{target.name} 已存在但校验失败，请先移走原文件。")
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    cache = LOCAL / "comfy-downloads"
    cache.mkdir(parents=True, exist_ok=True)
    part = cache / (target.name + ".part")
    if not verified(part, name):
        subprocess.run([
            Path(os.environ["SystemRoot"]) / "System32" / "curl.exe",
            "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
            "--retry", "3", "--connect-timeout", "30", "--max-time", "600",
            "--max-filesize", str(size), "--output", part, url,
        ], check=True, creationflags=subprocess.CREATE_NO_WINDOW)
        if not verified(part, name):
            raise JobError(f"{target.name} 下载校验失败，请重新运行安装命令。")
    part.rename(target)


def keep_available():
    # The separately installed, optional model must not break existing effects.
    if not (SCRIPTS / "keep_faces.py").is_file():
        return False
    try:
        from keep_faces import ready
        return ready() is True
    except Exception:
        return False


def status():
    def present(*modules):
        return all(importlib.util.find_spec(name) is not None for name in modules)

    base = present("av", "numpy")
    gpu = base and present("torch", "comfy")
    nodes = COMFY / "comfy_extras"
    state = {
        "restoreFaces": base and present("torch") and keep_available(),
        "deflicker": base and present("scipy", "deflicker"),
        "interpolate": gpu and (nodes / "nodes_frame_interpolation.py").is_file(),
        "upscale": gpu and present("spandrel") and (nodes / "nodes_upscale_model.py").is_file(),
    }
    for name, (rel, *_) in WEIGHTS.items():
        state[name] = state[name] and verified(MODELS / rel, name)
    ready = "、".join(label for name, label in EFFECTS.items() if state[name])
    missing = "、".join(label for name, label in LABELS.items() if not state[name])
    detail = f"已就绪：{ready}。" if ready else ""
    if missing:
        detail += f"缺少{missing}，请运行 npm run local:postprocess。"
    if not state["restoreFaces"]:
        detail += "如需 KEEP 修脸，请运行 npm run local:keep。"
    return dict(state, ready=bool(ready), detail=detail)


def job_path(value, extensions):
    if not isinstance(value, str):
        raise JobError("需要提供本机视频路径。")
    path = Path(value)
    if (not path.is_absolute() or not path.is_relative_to(JOBS) or ".." in path.parts
            or path.suffix.lower() not in extensions or JOBS.resolve() != JOBS
            or any(":" in p or os.path.isreserved(p) for p in path.parts[1:])
            or path.resolve() != path or path.is_symlink()):
        raise JobError("请选择本项目任务目录内的视频文件。")
    return path


def read_request():
    try:
        req = json.loads(sys.stdin.buffer.read(8192).decode("utf-8-sig"))
    except ValueError:
        raise JobError("无法读取后处理参数。")
    if not isinstance(req, dict) or any(type(req.get(k, False)) is not bool for k in EFFECTS):
        raise JobError("后处理参数无效。")
    enabled = {k for k in EFFECTS if req.get(k)}
    strength = req.get("faceStrength", 0.6)
    if type(strength) not in (float, int) or not 0.1 <= strength <= 1:
        raise JobError("KEEP 修复强度应在 0.1 至 1 之间。")
    if "faceStrength" in req and "restoreFaces" not in enabled:
        raise JobError("请先启用 KEEP 修脸再选择修复强度。")
    if not enabled:
        raise JobError("请至少选择一项后处理。")
    src = job_path(req.get("input"), {".mp4", ".webm", ".mov"})
    dst = job_path(req.get("output"), {".mp4"})
    if not src.is_file() or dst.exists():
        raise JobError("未找到源视频，或目标文件已存在。")
    state = status()
    if "restoreFaces" in enabled and not state["restoreFaces"]:
        raise JobError(KEEP_MISSING)
    if any(not state[k] for k in enabled):
        raise JobError(state["detail"])
    return src, dst, enabled, strength


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("setup", "status", "run"))
    parser.add_argument("--part", choices=("all", *LABELS), default="all")
    args = parser.parse_args()
    try:
        if args.mode == "setup":
            for name in WEIGHTS:
                if args.part in (name, "all"):
                    install(name)
        if args.mode == "run":
            with redirect_stdout(sys.stderr):
                result = enhance(*read_request())
            emit(ok=True, detail="后处理完成。", **result)
        else:
            state = status()
            emit(**state)
            return int(args.mode == "setup" and any(
                not state[k] for k in LABELS if args.part in (k, "all")
            ))
    except Exception as exc:
        if os.environ.get("MUXU_POSTPROCESS_DEBUG") == "1":
            traceback.print_exc(file=sys.stderr)
        if isinstance(exc, JobError):
            detail = str(exc)
        elif args.mode == "setup":
            detail = "后处理组件安装失败，请检查网络和剩余磁盘空间后重试。"
        elif "out of memory" in str(exc).lower():
            detail = "显存不足，请等待其他生成任务完成后再试。"
        else:
            detail = "视频后处理失败，请检查源视频、可用空间和本机组件。"
        if args.mode == "status":
            emit(ready=False, restoreFaces=False, deflicker=False, upscale=False, interpolate=False, detail=detail)
        else:
            emit(ok=False, detail=detail)
        return 1


def emit(**result):
    print(json.dumps(result, ensure_ascii=False), flush=True)


def info(path):
    import av
    with av.open(str(path), options={"format_whitelist": "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"}) as source:
        if not source.streams.video:
            raise JobError("源文件没有视频轨道。")
        track = source.streams.video[0]
        w, h = track.width, track.height
        fps = track.average_rate or track.guessed_rate
        if (not fps or not 1 <= fps <= 60 or min(w, h) < 64 or max(w, h) > 1920
                or min(w, h) > 1080 or w % 2 or h % 2):
            raise JobError("请使用宽高为偶数、长边不超过 1920、短边 64 至 1080、最高 60 fps 的镜头。")
        if ((track.duration and track.duration * track.time_base > 60.1)
                or (source.duration and source.duration > av.time_base * 60.1)):
            raise JobError("每个待处理镜头最长 60 秒。")
        rate = Fraction(fps.numerator, fps.denominator).limit_denominator(100000)
        return w, h, rate, float((track.start_time or 0) * track.time_base)


def native_frames(source, enabled):
    """Interpolate small overlapping batches, then upscale. Keep only one carry frame."""
    import av
    import numpy as np
    import torch

    if not torch.cuda.is_available():
        raise JobError("补帧或超分需要可用的 NVIDIA CUDA 显卡。")
    rife = sr = None
    with torch.inference_mode():
        if "interpolate" in enabled:
            from comfy_extras.nodes_frame_interpolation import FrameInterpolationModelLoader, FrameInterpolate
            rife = FrameInterpolationModelLoader.execute(Path(WEIGHTS["interpolate"][0]).name)[0]
        if "upscale" in enabled:
            from comfy_extras.nodes_upscale_model import UpscaleModelLoader, ImageUpscaleWithModel
            sr = UpscaleModelLoader.execute(Path(WEIGHTS["upscale"][0]).name)[0]
            torch.backends.cudnn.allow_tf32 = True

        def transform(frames):
            data = torch.from_numpy(np.stack(frames)).float().div_(255)
            if rife is not None and len(frames) > 1:
                # Discard the last anchor here. It starts the next batch unchanged.
                data = FrameInterpolate.execute(rife, data, 2)[0][:-1]
            if sr is not None:
                data = ImageUpscaleWithModel.execute(sr, data)[0]
            for tensor in data:
                rgb = tensor.mul(255).round_().byte().cpu().numpy()
                yield av.VideoFrame.from_ndarray(rgb, format="rgb24").reformat(
                    format="yuv420p", dst_colorspace="ITU709"
                )

        track = source.streams.video[0]
        batch = max(2, min(8, 3_500_000 // (track.width * track.height)))
        pending = []
        for frame in source.decode(video=0):
            if (frame.width, frame.height) != (track.width, track.height):
                raise JobError("请使用分辨率固定的镜头。")
            pending.append(frame.to_ndarray(format="rgb24"))
            if len(pending) == batch + int(rife is not None):
                yield from transform(pending)
                pending = pending[-1:] if rife is not None else []
        if pending:
            if rife is None:
                yield from transform(pending)
            else:
                if len(pending) > 1:
                    yield from transform(pending)
                # Native RIFE returns 2N-1 frames. Hold the final half-interval to stay at N/fps.
                last = next(transform(pending[-1:]))
                yield last
                yield last


def encode_audio(source, target, stream, offset, duration):
    """Convert the original audio once for MP4, irrespective of the intermediate video."""
    import av

    rate = 48000
    samples = round(duration * rate)
    resampler = av.AudioResampler(format="fltp", layout=stream.layout.name, rate=rate)
    position = None

    def write(frame):
        nonlocal position
        if position is None:
            position = round((float((frame.pts or 0) * frame.time_base) - offset) * rate)
        start, end = max(0, -position), min(frame.samples, samples - position)
        if end > start:
            if start or end != frame.samples:
                data = frame.to_ndarray()[:, start:end].copy()
                frame = av.AudioFrame.from_ndarray(data, format="fltp", layout=stream.layout.name)
                frame.sample_rate = rate
            frame.time_base = Fraction(1, rate)
            frame.pts = position + start
            for packet in stream.encode(frame):
                target.mux(packet)
        position += max(0, end)

    for audio in source.decode(audio=0):
        for converted in resampler.resample(audio):
            write(converted)
        if position is not None and position >= samples:
            break
    for converted in resampler.resample(None):
        write(converted)
    for packet in stream.encode():
        target.mux(packet)


def restored_frames(source, w, h):
    # The lossless FFV1 intermediate uses RGB. Convert to HD video only once.
    for frame in source.decode(video=0):
        if (frame.width, frame.height) != (w, h):
            raise JobError("KEEP 修脸后画面尺寸发生变化。")
        yield frame.reformat(format="yuv420p", dst_colorspace="ITU709")


def render(src, picture, output, enabled, metadata):
    import av

    w, h, fps, offset = metadata
    if "upscale" in enabled:
        w, h = w * 2, h * 2
    if "interpolate" in enabled:
        fps *= 2
    native = bool(enabled & WEIGHTS.keys())
    process = native or ("restoreFaces" in enabled and "deflicker" not in enabled)
    count = 0
    with (av.open(str(src)) as original, av.open(str(picture)) as source,
          av.open(str(output), "w", options={"movflags": "+faststart"}) as target):
        if process:
            video = target.add_stream("libx264", rate=fps)
            video.width, video.height, video.pix_fmt = w, h, "yuv420p"
            video.codec_context.colorspace = 1
            video.codec_context.color_range = 1
            video.options = {"crf": "16", "preset": "fast", "threads": "4", "x264-params": "colormatrix=bt709"}
        else:
            # A deflicker-only pass already encoded its video. Never recompress it.
            video = target.add_stream_from_template(source.streams.video[0])
        audio = None
        if original.streams.audio:
            channels = original.streams.audio[0].codec_context.channels
            audio = target.add_stream("aac", rate=48000, layout="mono" if channels == 1 else "stereo")
            audio.bit_rate = 192000
        if process:
            frames = native_frames(source, enabled) if native else restored_frames(source, w, h)
            for frame in frames:
                if count >= fps * 60.1:
                    raise JobError("每个待处理镜头最长 60 秒。")
                # Matroska timestamps are normally in milliseconds, not frame indices.
                frame.time_base = 1 / fps
                frame.pts = count
                for packet in video.encode(frame):
                    target.mux(packet)
                count += 1
            for packet in video.encode():
                target.mux(packet)
        else:
            for packet in source.demux(video=0):
                if packet.dts is not None:
                    packet.stream = video
                    target.mux(packet)
                    count += 1
        if not count:
            raise JobError("未解码出有效视频画面。")
        if "restoreFaces" in enabled:
            expected = original.streams.video[0].frames * (2 if "interpolate" in enabled else 1)
            if expected and count != expected:
                raise JobError("KEEP 修脸前后帧数不匹配。")
        if audio is not None:
            encode_audio(original, target, audio, offset, count / fps)
    return dict(seconds=round(count / float(fps), 6), width=w, height=h, fps=float(fps))


def restore(src, dst, strength):
    try:
        from keep_faces import restore_video
        report = restore_video(src, dst, strength)
    except Exception as exc:
        if "out of memory" in str(exc).lower():
            raise
        raise JobError("KEEP 修脸失败，请检查本机模型、可用空间和视频素材。") from exc
    fields = ("tracks", "frames", "faces", "skipped")
    if not isinstance(report, dict) or any(type(report.get(k)) is not int or report[k] < 0 for k in fields):
        raise JobError("KEEP 未返回有效的人脸修复报告。")
    return {k: report[k] for k in fields}


def enhance(src, dst, enabled, strength=0.6):
    metadata = info(src)
    dst.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dst.parent) as temp:
        picture = src
        report = None
        output = Path(temp) / "enhanced.mp4"
        if "restoreFaces" in enabled:
            repaired = Path(temp) / "faces.mkv"
            report = restore(src, repaired, strength)
            if report["frames"]:
                if not repaired.is_file() or info(repaired)[:2] != metadata[:2]:
                    raise JobError("KEEP 未输出与原片尺寸一致的中间视频。")
                picture = repaired
            elif enabled == {"restoreFaces"} and src.suffix.lower() == ".mp4":
                # With no usable track, keep an MP4 byte-for-byte, including audio.
                import av
                w, h, fps, _ = metadata
                with av.open(str(src)) as original:
                    count = original.streams.video[0].frames
                if count and count <= fps * 60.1:
                    shutil.copyfile(src, output)
                    output.rename(dst)
                    return dict(width=w, height=h, fps=float(fps), seconds=round(count / float(fps), 6),
                                faceReport=report)
        if "deflicker" in enabled:
            from deflicker import stabilize_video
            # KEEP and stabilization are silent stages. Avoid another H.264
            # generation if RIFE or Real-ESRGAN will encode the final frames.
            lossless = report is not None and bool(enabled & WEIGHTS.keys())
            stable = Path(temp) / ("stable.mkv" if lossless else "stable.mp4")
            if lossless:
                stabilize_video(picture, stable, lossless=True)
            else:
                stabilize_video(picture, stable)
            picture = stable
        result = render(src, picture, output, enabled, metadata)
        if report is not None:
            result["faceReport"] = report
        output.rename(dst)
    return result


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
