"""Project-local Qwen3-TTS CustomVoice and optional Base installer and offline WAV worker."""
import argparse
from contextlib import redirect_stdout
import hashlib
from importlib.metadata import distributions
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import wave


LOCAL = Path(__file__).resolve().parent.parent / ".local"
JOBS = LOCAL / "jobs"
HOME = LOCAL / "qwen-tts"
VENV = HOME / "venv"
PYTHON = VENV / "Scripts/python.exe"
UV = LOCAL / "tools/bin/uv.exe"
MODEL = HOME / "Qwen3-TTS-12Hz-0.6B-CustomVoice"
REVISION = "85e237c12c027371202489a0ec509ded67b5e4b5"
BASE = HOME / "Qwen3-TTS-12Hz-0.6B-Base"
BASE_REVISION = "5d83992436eae1d760afd27aff78a71d676296fc"
# Hugging Face uses SHA-256 for LFS files and Git blob IDs for repository files.
MODEL_FILES = {
    "config.json": (4908, "5e8d5fc100536984e3a89bd87ef08e59e322b29b"),
    "generation_config.json": (245, "1872b16d4535564abf2db5d6debe6cddd82b7f2e"),
    "merges.txt": (1671839, "20024bfe7c83998e9aeaf98a0cd6a2ce6306c2f0"),
    "model.safetensors": (1811626576, "bc3c7e785eb961179c25450d1acff03f839e0002f2f3a5aeb67b5735c0fa2adb"),
    "preprocessor_config.json": (127, "0525dd953bb9241912f7147666f0d535165d5d4f"),
    "speech_tokenizer/config.json": (2336, "06cc8dc4c5ec8a1929086b71b98c313020d9268b"),
    "speech_tokenizer/configuration.json": (76, "ab58e2eaf53cd14a1a2a7527d9261ceea93a24cd"),
    "speech_tokenizer/model.safetensors": (682293092, "836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258"),
    "speech_tokenizer/preprocessor_config.json": (234, "ba40914f4f49ab98a8ca545d4892ef7291a39592"),
    "tokenizer_config.json": (7344, "6ff9fd60cc623bb54bbd603cbd418c97a11528d7"),
    "vocab.json": (2776833, "4783fe10ac3adce15ac8f358ef5462739852c569"),
}
# Both official releases have the same tokenizer and generation settings.
BASE_FILES = {
    **MODEL_FILES,
    "config.json": (4494, "4e923f500f5c3eeb78d44072e7049b28817c2e04"),
    "model.safetensors": (1829344272, "180b3b10eb1c9f1b4db7806d5475bae3071c0243c299d49926bab1da3b6946f6"),
}
# Official CUDA 12.8 wheels for CPython 3.11 x64, fetched separately for resumability.
WHEELS = {
    "torch-2.11.0+cu128-cp311-cp311-win_amd64.whl": (2753148611, "90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5"),
    "torchaudio-2.11.0+cu128-cp311-cp311-win_amd64.whl": (1671592, "0f2995101f526a2220dc348d35b153f327ed59b247fa249adddc4c478cece566"),
}
VOICES = ("Vivian", "Serena", "Uncle_Fu", "Dylan", "Eric", "Ryan", "Aiden", "Ono_Anna", "Sohee")


def matches(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    h = hashlib.sha256() if len(digest) == 64 else hashlib.sha1(f"blob {size}\0".encode())
    with path.open("rb") as src:
        for chunk in iter(lambda: src.read(2**20), b""):
            h.update(chunk)
    return h.hexdigest() == digest


def download(url, dest, size, digest):
    if dest.exists():
        if not matches(dest, size, digest):
            raise ValueError(f"{dest.name} 未通过校验，请移走后重试")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    print(f"下载并校验 {dest.name}", flush=True)
    if not part.exists() or part.stat().st_size != size:
        curl = Path(os.environ["SystemRoot"]) / "System32/curl.exe"
        subprocess.run([
            curl, "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
            "--connect-timeout", "60", "--retry", "5", "--retry-all-errors",
            "--speed-time", "180", "--speed-limit", "1024", "--max-filesize", str(size),
            "--continue-at", "-", "--output", part, url,
        ], check=True)
    if not matches(part, size, digest):
        if part.exists() and part.stat().st_size >= size:
            part.unlink()
        raise ValueError(f"{dest.name} 下载未通过校验，请重新运行安装命令")
    part.replace(dest)


def install_model(clone=False):
    target, other, revision, files = ((BASE, MODEL, BASE_REVISION, BASE_FILES) if clone
                                      else (MODEL, BASE, REVISION, MODEL_FILES))
    source = f"https://huggingface.co/Qwen/{target.name}/resolve/{revision}/"
    for name, info in files.items():
        dest = target / name
        shared = other / name
        if not dest.exists() and matches(shared, *info):
            dest.parent.mkdir(parents=True, exist_ok=True)
            try:
                dest.hardlink_to(shared)
            except OSError:
                # Non-NTFS installations may not support hard links.
                part = dest.with_suffix(dest.suffix + ".part")
                shutil.copyfile(shared, part)
                part.replace(dest)
        download(source + name, dest, *info)


def uv(*args):
    # Concurrent Windows installers for video and audio can hold the same wheel lock.
    subprocess.run([UV, "--no-config", "--cache-dir", HOME / "uv-cache", *args], check=True)


def install_runtime():
    if not UV.is_file():
        raise ValueError("需要项目内的 .local/tools/bin/uv.exe")
    os.environ["UV_PYTHON_INSTALL_DIR"] = str(LOCAL / "pythons")
    os.environ["UV_HTTP_TIMEOUT"] = "180"
    os.environ["UV_HTTP_RETRIES"] = "5"
    os.environ.setdefault("UV_CONCURRENT_DOWNLOADS", "4")
    if not PYTHON.is_file():
        base = sys.executable if sys.version_info[:2] == (3, 11) else "3.11"
        uv("venv", "--python", base, VENV)
    wheels = HOME / "wheels"
    for name, info in WHEELS.items():
        url = "https://download-r2.pytorch.org/whl/cu128/" + name.replace("+", "%2B")
        download(url, wheels / name, *info)
    print("安装 Qwen3-TTS 与 CUDA 依赖", flush=True)
    requirements = [*(wheels / name for name in WHEELS), "qwen-tts==0.1.1"]
    if os.environ.get("QWEN_TTS_USE_PIP") == "1":
        # Fallback if Windows prevents uv from renaming a cached wheel directory.
        subprocess.run([PYTHON, "-I", "-m", "ensurepip", "--upgrade"], check=True)
        pip = [PYTHON, "-I", "-m", "pip", "--isolated", "--cache-dir", HOME / "pip-cache"]
        subprocess.run([*pip, "install", "--index-url", "https://pypi.org/simple",
                        "--timeout", "240", "--retries", "5", "--only-binary=:all:",
                        "--no-binary=sox", *requirements], check=True)
        subprocess.run([*pip, "check"], check=True)
    else:
        uv("pip", "install", "--python", PYTHON, "--default-index", "https://pypi.org/simple",
           *requirements)
        uv("pip", "check", "--python", PYTHON)


def runtime_ready():
    required = {
        "qwen-tts": "0.1.1", "torch": "2.11.0+cu128", "torchaudio": "2.11.0+cu128",
        "transformers": "4.57.3", "accelerate": "1.12.0",
    }
    packages = {}
    for dist in distributions(path=[str(VENV / "Lib/site-packages")]):
        name = (dist.name or "").lower().replace("_", "-")
        if name in required:
            packages[name] = dist.version
    return PYTHON.is_file() and packages == required


def status(clone=False):
    if not runtime_ready():
        return False, "请运行 Qwen3-TTS 的 setup --part runtime 安装依赖"
    target, files = (BASE, BASE_FILES) if clone else (MODEL, MODEL_FILES)
    for name, (size, _) in files.items():
        path = target / name
        if not path.is_file() or path.stat().st_size != size:
            if clone:
                return False, "请运行 npm run local:speech -- setup --part clone 安装 Qwen3-TTS 0.6B Base"
            return False, "请运行 Qwen3-TTS 的 setup --part model 补全语音模型"
    if clone:
        return True, "Qwen3-TTS 0.6B Base 已安装，可离线使用授权参考音频"
    return True, "Qwen3-TTS 0.6B CustomVoice 已安装，可离线合成中英文"


def read_reference(value, output):
    # The SDK accepts URLs, paths and base64. Supply only locally decoded PCM so
    # it cannot interpret a client-controlled string as a network location.
    path = output.with_name("reference.wav")
    if (not isinstance(value, str) or Path(value) != path or path == output
            or path.resolve() != path or path.is_symlink() or not path.is_file()
            or path.stat().st_size > 1024 ** 2):
        raise ValueError("需要同一任务目录下的 reference.wav")
    try:
        with wave.open(str(path), "rb") as source:
            count = source.getnframes()
            if ((source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 24000)
                    or source.getcomptype() != "NONE" or not 3 * 24000 <= count <= 20 * 24000):
                raise ValueError("参考音频需为 3 至 20 秒的 24 kHz 单声道 16 位 PCM WAV")
            samples = source.readframes(count)
    except (wave.Error, EOFError):
        raise ValueError("参考音频不是有效的 WAV") from None
    if len(samples) != 2 * count or not any(samples):
        raise ValueError("参考音频不完整或为静音")
    return samples


def read_request():
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise ValueError("语音请求过大")
    try:
        req = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError("语音请求需要 UTF-8 JSON") from None
    if not isinstance(req, dict) or any(not isinstance(req.get(k), str) for k in ("text", "output")):
        raise ValueError("语音请求缺少 text 或 output")
    text = req["text"].strip()
    if not text or len(text) > 600 or not any(c.isalnum() for c in text):
        raise ValueError("请提供含文字或数字的台词，每段最多 600 字")
    output = Path(req["output"])
    if (not output.is_absolute() or output.drive.lower() != LOCAL.drive.lower()
            or output.suffix.lower() != ".wav" or ".." in output.parts
            or any(":" in p or Path(p).is_reserved() for p in output.parts[1:])):
        raise ValueError("需要本机 .local/jobs 工作目录下的绝对 WAV 路径")
    if JOBS.resolve() != JOBS or not output.is_relative_to(JOBS) or not output.resolve().is_relative_to(JOBS):
        raise ValueError("WAV 路径超出项目工作目录")
    if output.exists() or output.is_symlink():
        raise ValueError("目标音频已存在，请指定新的文件名")
    if "reference" in req:
        transcript = req.get("referenceText", "")
        if not isinstance(transcript, str) or len(transcript) > 600:
            raise ValueError("参考音频原文最多 600 字")
        reference = read_reference(req["reference"], output)
        return dict(text=text, output=output, reference=reference, transcript=transcript.strip())
    requested = req.get("voice")
    if not isinstance(requested, str) or req.get("referenceText"):
        raise ValueError("请选择有效的 Qwen3-TTS 预设声音或提供授权参考音频")
    voice = next((v for v in VOICES if v.lower() == requested.strip().lower()), None)
    if not voice:
        raise ValueError("请选择有效的 Qwen3-TTS 预设声音")
    return dict(text=text, voice=voice, output=output)


def segments(text, limit=120):
    # Keep punctuation with its sentence and avoid cutting short lines mid-word.
    while len(text) > limit:
        ends = list(re.finditer(r"[。！？!?；;\n，,、\s]", text[:limit]))
        pos = ends[-1].end() if ends and ends[-1].end() >= limit // 2 else limit
        part, text = text[:pos].strip(), text[pos:].lstrip()
        if any(c.isalnum() for c in part):
            yield part
    if any(c.isalnum() for c in text):
        yield text


def synthesize(text, output, voice=None, reference=None, transcript=""):
    os.environ.update(
        HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
        HF_HOME=str(HOME / "hf"), TORCH_HOME=str(HOME / "torch"),
        NUMBA_CACHE_DIR=str(HOME / "numba"), DO_NOT_TRACK="1",
    )
    import numpy as np
    import soundfile as sf
    import torch
    from qwen_tts import Qwen3TTSModel

    if not torch.cuda.is_available():
        raise RuntimeError("未检测到可用的 NVIDIA CUDA 显卡")
    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    model = Qwen3TTSModel.from_pretrained(
        str(BASE if reference is not None else MODEL), device_map="cuda:0", dtype=dtype, attn_implementation="sdpa",
        local_files_only=True,
    )
    chunks = []
    language = "Chinese" if re.search(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]", text) else "English"
    with torch.inference_mode():
        if reference is not None:
            waveform = np.frombuffer(reference, dtype="<i2").astype(np.float32) / 32768.0
            # Extract once and reuse across long dialogue. Never persist the prompt.
            prompt = model.create_voice_clone_prompt(
                ref_audio=(waveform, 24000), ref_text=transcript or None,
                x_vector_only_mode=not transcript,
            )
        for fragment in segments(text):
            # Cap anomalous repeats on short dialogue (12.5 audio frames per second).
            options = dict(
                text=fragment, language=language,
                max_new_tokens=max(128, 10 * len(fragment) + 48),
            )
            if reference is not None:
                wavs, rate = model.generate_voice_clone(**options, voice_clone_prompt=prompt)
            else:
                wavs, rate = model.generate_custom_voice(**options, speaker=voice)
            samples = np.asarray(wavs[0], dtype=np.float32).reshape(-1)
            if rate != 24000 or not samples.size or not np.isfinite(samples).all() or not samples.any():
                raise RuntimeError("模型未输出有效音频")
            if chunks:
                chunks.append(np.zeros(rate // 8, dtype=np.float32))
            chunks.append(samples)
    samples = np.concatenate(chunks)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as dst:
        sf.write(dst, samples, rate, format="WAV", subtype="PCM_16")
    return round(samples.size / rate, 3)


def emit(**values):
    print(json.dumps(values, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    actions = parser.add_subparsers(dest="action", required=True)
    setup = actions.add_parser("setup")
    setup.add_argument("--part", choices=("runtime", "model", "clone", "all"), default="all")
    actions.add_parser("status")
    actions.add_parser("run")
    args = parser.parse_args()
    if args.action == "status":
        ready, detail = status()
        clone_ready, clone_detail = status(clone=True)
        emit(ready=ready, detail=detail, clone={"ready": clone_ready, "detail": clone_detail})
        return
    if args.action == "setup":
        try:
            if args.part in ("runtime", "all") or (args.part == "clone" and not runtime_ready()):
                install_runtime()
            if args.part in ("model", "all"):
                install_model()
            if args.part == "clone":
                install_model(clone=True)
        except (OSError, ValueError, subprocess.CalledProcessError) as exc:
            print(f"安装未完成，可重新运行 setup --part {args.part} 继续。{exc}", file=sys.stderr)
            return 1
        print("安装与校验完成")
        return
    if PYTHON.is_file() and Path(sys.prefix) != VENV:
        return subprocess.call(
            [PYTHON, "-I", __file__, "run"],
            stdin=sys.stdin, stdout=sys.stdout, stderr=sys.stderr,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    try:
        request = read_request()
        ready, detail = status(clone="reference" in request)
        if not ready:
            raise ValueError(detail)
    except (OSError, ValueError) as exc:
        emit(ok=False, detail=str(exc))
        return 1
    try:
        with redirect_stdout(sys.stderr):
            duration = synthesize(**request)
    except Exception as exc:
        if sys.flags.dev_mode:
            raise
        if "out of memory" in str(exc).lower():
            reason = "显存不足，请先结束同时运行的图片或视频生成任务"
        elif isinstance(exc, RuntimeError) and str(exc).startswith(("未检测到", "模型未输出")):
            reason = str(exc)
        else:
            reason = f"本机语音合成失败（{type(exc).__name__}），请检查模型与 CUDA 依赖"
        emit(ok=False, detail=reason)
        return 1
    emit(ok=True, detail="本机语音已生成", seconds=duration)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
