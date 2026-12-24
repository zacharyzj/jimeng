"""Install and run a project-local ACE-Step 1.5 Turbo instrumental generator."""

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import BoundedSemaphore

ROOT = Path(__file__).resolve().parents[1]
LOCAL = (ROOT / ".local").resolve()
HOME = LOCAL / "ace-music"
PY = HOME / "venv/Scripts/python.exe"
UV = LOCAL / "tools/bin/uv.exe"
CHECKPOINTS = HOME / "checkpoints"
TURBO = "acestep-v15-turbo"
REV = "19671f406d603126926c1b7e2adc169acbcade22"
HF = f"https://huggingface.co/ACE-Step/Ace-Step1.5/resolve/{REV}/"
CURL = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/curl.exe"
CHUNK = 64 << 20
TRANSFERS = BoundedSemaphore(6)

# Pinned Hugging Face manifest. LFS entries use SHA-256, other files Git blob IDs.
# The Qwen embedding encoder is required even when the optional 5 Hz LM is off.
FILES = {
    "Qwen3-Embedding-0.6B/added_tokens.json": (707, "b54f9135e44c1e81047e8d05cb027af8bc039eed"),
    "Qwen3-Embedding-0.6B/chat_template.jinja": (4116, "699ff8df401fe4788525e9c1f9b86a99eadd6230"),
    "Qwen3-Embedding-0.6B/config.json": (1359, "21bd712c76114dc22587c6eeb84ab64186c9d245"),
    "Qwen3-Embedding-0.6B/merges.txt": (1671853, "31349551d90c7606f325fe0f11bbb8bd5fa0d7c7"),
    "Qwen3-Embedding-0.6B/model.safetensors": (1191586416, "0437e45c94563b09e13cb7a64478fc406947a93cb34a7e05870fc8dcd48e23fd"),
    "Qwen3-Embedding-0.6B/special_tokens_map.json": (613, "ac23c0aaa2434523c494330aeb79c58395378103"),
    "Qwen3-Embedding-0.6B/tokenizer.json": (11423705, "def76fb086971c7867b829c23a26261e38d9d74e02139253b38aeb9df8b4b50a"),
    "Qwen3-Embedding-0.6B/tokenizer_config.json": (5404, "ddaf69808214a44fdd26d3785b66c1367c78277a"),
    "Qwen3-Embedding-0.6B/vocab.json": (2776833, "4783fe10ac3adce15ac8f358ef5462739852c569"),
    "acestep-v15-turbo/config.json": (1968, "6a0b5c09a654614302947fd1d7041f7ed0764d8c"),
    "acestep-v15-turbo/model.safetensors": (4787825604, "3f6e0797fad420a39bd33979eb6e840e30989e34a3794e843d23b60ec6e422d7"),
    "acestep-v15-turbo/silence_latent.pt": (3841215, "a778e9dd942f5e8b2c09c55370782d318834432b03dabbcdf70e6ed49ad6358b"),
    "vae/config.json": (425, "f49eb7b261dde15ed29c0fa1e790251dcecbd280"),
    "vae/diffusion_pytorch_model.safetensors": (337431388, "da17edb604c40deaf09e9b24974e590d1ca83a374070e5d0884cfa4bed9a99b0"),
}


def download(url, path, byte_range=None):
    cmd = [CURL, "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
           "--retry", "4", "--retry-all-errors", "--connect-timeout", "60",
           "--speed-time", "180", "--speed-limit", "4096", "-o", path]
    if byte_range:
        start, end = byte_range
        cmd += ["--range", f"{start}-{end}", "--max-filesize", str(end - start + 1),
                "--write-out", "%{http_code}"]
    with TRANSFERS:
        result = subprocess.run([*cmd, url], capture_output=True, timeout=3600)
    if result.returncode:
        message = result.stderr.decode(errors="replace").strip()[-300:]
        raise RuntimeError(f"下载失败，可重试续传。{message}")
    if byte_range and result.stdout != b"206":
        raise ValueError("模型下载源不支持分段续传。")


def verify(path, expected):
    with path.open("rb") as stream:
        if len(expected) == 64:
            digest = hashlib.file_digest(stream, "sha256")
        else:
            digest = hashlib.sha1(f"blob {path.stat().st_size}\0".encode(), usedforsecurity=False)
            digest.update(stream.read())
    if digest.hexdigest() != expected:
        raise ValueError(f"文件校验未通过，请检查 {path}。")


def install_file(url, target, size, digest):
    name = target.name
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.is_file() and target.stat().st_size == size:
        verify(target, digest)
        return
    temp = target.with_suffix(target.suffix + ".part")
    if size <= CHUNK:
        download(url, temp)
    else:
        parts = HOME / "downloads" / digest
        parts.mkdir(parents=True, exist_ok=True)

        def fetch(start):
            path = parts / f"{start}.part"
            last = min(size, start + CHUNK) - 1
            if not path.exists() or path.stat().st_size != last - start + 1:
                download(url, path, (start, last))
            if path.stat().st_size != last - start + 1:
                raise ValueError(f"下载片段不完整，请重试 {name}。")
            return path

        with ThreadPoolExecutor(max_workers=6) as pool, temp.open("wb") as stream:
            chunks = list(pool.map(fetch, range(0, size, CHUNK)))
            for part in chunks:
                with part.open("rb") as source:
                    shutil.copyfileobj(source, stream)
    try:
        verify(temp, digest)
    except ValueError:
        # A completed but corrupt chunk would otherwise be reused indefinitely.
        if size > CHUNK:
            for part in chunks:
                part.unlink(missing_ok=True)
        raise
    temp.replace(target)
    if size > CHUNK:
        for part in chunks:
            part.unlink()
    print(f"已校验 {name}", flush=True)


def install_models():
    def install_model(name):
        install_file(HF + name, CHECKPOINTS / name, *FILES[name])

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(install_model, FILES))


SRC_REV = "2e59c9d00d62c86ddb3d3b779203a20663f001f7"
SRC_HASH = "db384fc2f01dd2a4b25079198217b8075a86036d7113bc1ea15f8000c1dc778d"
SOURCE = HOME / f"ACE-Step-1.5-{SRC_REV}"
READY = HOME / "venv/deps.json"
CUDA = {
    "torch-2.7.1": (3273066072, "138c66dcd0ed2f07aafba3ed8b7958e2bed893694990e0b4b55b6b2b4a336aa6"),
    "torchaudio-2.7.1": (4660477, "37a42de8c0f601dc0bc7dcccc4049644ef5adcf45920dd5813c339121e5b5a8c"),
    "torchvision-0.22.1": (7638405, "85ecd729c947151eccea502853be6efc2c0029dc26e6e5148e04684aed008390"),
}
# Versions from the upstream Windows uv.lock, limited to inference.
PACKAGES = [
    "torch==2.7.1+cu128", "torchaudio==2.7.1+cu128", "torchvision==0.22.1+cu128",
    "numpy==2.3.5", "scipy==1.17.0", "soundfile==0.13.1", "transformers==4.57.6",
    "safetensors==0.7.0", "huggingface-hub==0.36.0", "accelerate==1.12.0",
    "diffusers==0.37.1", "einops==0.8.2", "vector-quantize-pytorch==1.27.20",
    "loguru==0.7.3", "peft==0.18.1", "setuptools==71.1.0",
]


def configure():
    if LOCAL.parent != ROOT or not HOME.resolve().is_relative_to(LOCAL):
        raise RuntimeError("配乐工具只允许使用项目内的 .local 目录。")
    os.environ.update(
        PYTHONUTF8="1",
        UV_CACHE_DIR=str(LOCAL / "uv-cache"),
        UV_PYTHON_INSTALL_DIR=str(LOCAL / "pythons"),
        HF_HOME=str(HOME / "hf"),
        TORCH_HOME=str(HOME / "torch"),
        XDG_CACHE_HOME=str(HOME / "cache"),
        HF_HUB_DISABLE_TELEMETRY="1",
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        ACESTEP_INIT_LLM="false",
        ACESTEP_CHECKPOINTS_DIR=str(CHECKPOINTS),
    )
    os.environ.pop("ACESTEP_VAE_CHECKPOINT", None)
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def install_deps():
    import zipfile

    if sys.version_info[:2] != (3, 11) or sys.platform != "win32":
        raise RuntimeError("请在 Windows x64 中使用项目的 Python 3.11。")
    if not UV.is_file():
        raise RuntimeError("缺少 .local/tools/bin/uv.exe，请先准备项目 Python 环境。")
    archive = HOME / "ace.zip"
    if not archive.exists():
        temp = archive.with_suffix(".part")
        download(f"https://codeload.github.com/ace-step/ACE-Step-1.5/zip/{SRC_REV}", temp)
        verify(temp, SRC_HASH)
        temp.replace(archive)
    verify(archive, SRC_HASH)
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(HOME)
    if not PY.exists():
        subprocess.run([UV, "venv", "--python", sys.executable, HOME / "venv"], check=True)
    # Extract the pinned CUDA wheels directly with the venv's pip. Some
    # Windows systems lock the unpacked DLLs during uv's cache rename.
    wheels = []
    for package, (size, digest) in CUDA.items():
        file = f"{package}+cu128-cp311-cp311-win_amd64.whl"
        path = HOME / "wheels" / file
        url = "https://download.pytorch.org/whl/cu128/" + file.replace("+", "%2B")
        install_file(url, path, size, digest)
        wheels.append(path)
    subprocess.run([PY, "-I", "-m", "ensurepip"], check=True)
    subprocess.run([
        PY, "-I", "-m", "pip", "--isolated", "install", "--no-index", "--no-cache-dir",
        "--no-compile", "--no-deps", *wheels,
    ], check=True)
    subprocess.run([
        PY, "-I", "-m", "pip", "--isolated", "--cache-dir", HOME / "pip-cache",
        "install", "--disable-pip-version-check", "--no-compile", "--only-binary=:all:", *PACKAGES,
    ], check=True)
    subprocess.run([PY, "-I", Path(__file__), "_check"], cwd=HOME, check=True)
    READY.write_text(json.dumps([SRC_REV, PACKAGES]), encoding="utf-8")


def missing_models():
    return [name for name, (size, _) in FILES.items()
            if not (CHECKPOINTS / name).is_file() or (CHECKPOINTS / name).stat().st_size != size]


def status():
    if (not PY.is_file() or not READY.is_file() or not (SOURCE / "acestep/handler.py").is_file()
            or READY.read_text(encoding="utf-8") != json.dumps([SRC_REV, PACKAGES])):
        return False, "尚未安装 ACE-Step 运行环境，请运行 setup deps。"
    if missing_models():
        return False, "ACE-Step 配乐模型不完整，请运行 setup models。"
    return True, "ACE-Step 1.5 Turbo 已就绪 · 本机纯音乐"


def read_input():
    data = sys.stdin.buffer.read(65537)
    if len(data) > 65536:
        raise ValueError("配乐参数过长。")
    return data


def request():
    payload = json.loads(read_input().decode("utf-8-sig"))
    if not isinstance(payload, dict):
        raise ValueError("需要 JSON 对象。")
    prompt, seconds, output = (payload.get(name) for name in ("prompt", "seconds", "output"))
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 2048:
        raise ValueError("请提供 1 至 2048 字的配乐提示词。")
    if type(seconds) not in (int, float) or not 1 <= seconds <= 120:
        raise ValueError("配乐时长必须为 1 至 120 秒。")
    path = Path(output) if isinstance(output, str) else Path()
    if (not path.is_absolute() or ":" in str(path.relative_to(path.anchor))
            or path.is_reserved() or path.suffix.lower() != ".wav"):
        raise ValueError("需要本机 WAV 文件的绝对路径。")
    if (".." in path.parts or not path.is_relative_to(LOCAL)
            or not path.resolve().is_relative_to(LOCAL)):
        raise ValueError("配乐仅可写入本项目的 .local 目录。")
    if path.exists() or path.is_symlink():
        raise ValueError("配乐输出文件已存在，请选择新文件。")
    return prompt.strip(), float(seconds), path.resolve()


def load_engine():
    sys.path.insert(0, str(SOURCE))
    import soundfile
    import torch
    from acestep.handler import AceStepHandler
    from acestep.inference import GenerationConfig, GenerationParams, generate_music
    from acestep.models.turbo import modeling_acestep_v15_turbo  # Verify imports during setup.

    if not torch.cuda.is_available():
        raise RuntimeError("未检测到可用的 CUDA 显卡，请检查 NVIDIA 驱动。")

    class OfflineEngine(AceStepHandler):
        # The upstream downloader also requires an unnecessary 1.7B model.
        # Check the exact files for DiT-only inference and never auto-download.
        def _ensure_models_present(self, *, checkpoint_path, config_path, **kwargs):
            if (checkpoint_path.resolve() != CHECKPOINTS.resolve() or config_path != TURBO
                    or missing_models()):
                return "本机 ACE-Step 模型不完整，请运行 setup models。", False
            return None

    return OfflineEngine, GenerationConfig, GenerationParams, generate_music


def run():
    prompt, seconds, output = request()
    ready, detail = status()
    if not ready:
        raise RuntimeError(detail)
    engine, config, params, generate = load_engine()
    handler = engine()
    info, ok = handler.initialize_service(
        project_root=str(HOME), config_path=TURBO, device="cuda", use_mlx_dit=False,
    )
    if not ok:
        raise RuntimeError(f"配乐模型加载失败。{info}")
    result = generate(
        handler, None,
        params(
            # Very short clips can fade several seconds before the requested
            # endpoint. Generate a longer phrase and trim it in write_wav.
            caption=prompt, duration=min(120, max(24, math.ceil(seconds) + 5)), inference_steps=8,
            lyrics="[Instrumental]", instrumental=True, vocal_language="unknown",
            thinking=False, use_cot_metas=False, use_cot_caption=False, use_cot_language=False,
        ),
        config(batch_size=1, audio_format="wav"),
    )
    if not result.success or not result.audios:
        raise RuntimeError(result.error or "未生成可用配乐。")
    audio = result.audios[0]
    write_wav(output, audio["tensor"].detach().cpu().float().numpy().T, audio["sample_rate"], seconds)


def write_wav(output, samples, rate, seconds):
    import numpy as np
    import soundfile as sf

    frames = round(rate * seconds)
    samples = samples[:frames].copy()
    if (samples.ndim != 2 or samples.shape[1] != 2 or rate != 48000 or not len(samples)
            or not np.isfinite(samples).all() or not np.any(samples)):
        raise ValueError("生成音频无效。")
    fade = min(len(samples) // 2, rate // 4)
    if fade:
        samples[-fade:] *= np.linspace(1.0, 0.0, fade)[:, None]
    if len(samples) < frames:
        samples = np.pad(samples, ((0, frames - len(samples)), (0, 0)))
    output.parent.mkdir(parents=True, exist_ok=True)
    # The temporary WAV is published only once complete. Windows rename fails
    # if another process has already created the requested destination.
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        staged = Path(tmp) / "music.wav"
        sf.write(staged, samples, rate, subtype="PCM_16")
        staged.rename(output)


def main():
    configure()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("status", "setup", "run", "_check"))
    parser.add_argument("part", nargs="?", choices=("deps", "models"))
    args = parser.parse_args()
    if args.part and args.action != "setup":
        parser.error("只有 setup 支持 deps 或 models 参数。")
    if args.action == "status":
        ready, detail = status()
        print(json.dumps(dict(ready=ready, detail=detail), ensure_ascii=False))
        return
    if args.action == "setup":
        HOME.mkdir(parents=True, exist_ok=True)
        if args.part != "models":
            install_deps()
        if args.part != "deps":
            install_models()
        detail = "ACE-Step 安装步骤完成。"
    elif args.action == "_check":
        load_engine()
        detail = "依赖和 CUDA 检查通过。"
    elif Path(sys.prefix).resolve() != PY.parents[1].resolve():
        if not PY.is_file():
            raise RuntimeError(status()[1])
        # Forward a bounded request through a fresh pipe. On Windows a nested
        # interpreter can otherwise wait forever on Node's inherited stdin.
        sys.exit(subprocess.run([PY, "-I", "-B", Path(__file__).resolve(), "run"], cwd=HOME,
                                input=read_input(), stdout=sys.stdout, stderr=sys.stderr,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode)
    else:
        run()
        detail = "配乐已保存。"
    print(json.dumps(dict(ok=True, detail=detail), ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps(dict(ok=False, ready=False, detail=str(exc)[:800]), ensure_ascii=False))
        sys.exit(1)
