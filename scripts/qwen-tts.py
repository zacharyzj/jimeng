"""Project-local Qwen3-TTS, optional Base, CustomVoice, VoiceDesign and forced alignment."""
import argparse
from contextlib import redirect_stdout
from functools import cache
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
INSTRUCTED = HOME / "Qwen3-TTS-12Hz-1.7B-CustomVoice"
INSTRUCTED_REVISION = "0c0e3051f131929182e2c023b9537f8b1c68adfe"
DESIGN = HOME / "Qwen3-TTS-12Hz-1.7B-VoiceDesign"
DESIGN_REVISION = "5ecdb67327fd37bb2e042aab12ff7391903235d3"
ALIGN_HOME = LOCAL / "qwen-align"
ALIGN_VENV = ALIGN_HOME / "venv"
ALIGN_PYTHON = ALIGN_VENV / "Scripts/python.exe"
ALIGN_MODEL = ALIGN_HOME / "Qwen3-ForcedAligner-0.6B"
ALIGN_REVISION = "c7cbfc2048c462b0d63a45797104fc9db3ad62b7"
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
# These TTS releases have the same tokenizer and generation settings.
BASE_FILES = {
    **MODEL_FILES,
    "config.json": (4494, "4e923f500f5c3eeb78d44072e7049b28817c2e04"),
    "model.safetensors": (1829344272, "180b3b10eb1c9f1b4db7806d5475bae3071c0243c299d49926bab1da3b6946f6"),
}
INSTRUCTED_FILES = {
    **MODEL_FILES,
    "config.json": (4908, "95d74b20b7485f5dfa09d05988d6c606ec226811"),
    "model.safetensors": (3833402552, "38b1d5971bdbd982b561cccec982669a53b0537c3cf5e9bd4778ed07bb2f5137"),
}
DESIGN_FILES = {
    **MODEL_FILES,
    "config.json": (4421, "2c2c027c574a85c0d5a5d48e3cfed1a8a051ff9d"),
    "model.safetensors": (3833402552, "391e8db219f292c515297cdceeb43e4eae67cdde35fa57e79a6a8a532fca0522"),
}
ALIGN_FILES = {
    "chat_template.json": (1161, "c44736493efd71ec96218cc626904698cdb13235"),
    "config.json": (5982, "7b9883fe52d0ba896773687a7fdad38eacab062d"),
    "generation_config.json": (115, "b0a540032cf7b6b5ba1438d04ab69b7e787d9b8e"),
    "merges.txt": (1671853, "31349551d90c7606f325fe0f11bbb8bd5fa0d7c7"),
    "model.safetensors": (1835544544, "47831d0e82f96b20e9034dba01a075ee06436654719f6a68289e49f1b65ce0e7"),
    "preprocessor_config.json": (330, "8f7f07346466d5d494ec0d4969d1c3d0190eed72"),
    "tokenizer_config.json": (12666, "3df92df83b22342e36a7b11cf9a70de2a2996bec"),
    "vocab.json": (2776833, "4783fe10ac3adce15ac8f358ef5462739852c569"),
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


def install_model(target, revision, files):
    source = f"https://huggingface.co/Qwen/{target.name}/resolve/{revision}/"
    for name, info in files.items():
        dest = target / name
        # The 1.7B weights have the same byte count but distinct contents.
        shared = None
        if name != "model.safetensors" and not dest.exists():
            shared = next((folder / name for folder in (MODEL, BASE, INSTRUCTED, DESIGN)
                           if folder != target and matches(folder / name, *info)), None)
        if shared is not None:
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


def install_runtime(align=False):
    if not UV.is_file():
        raise ValueError("需要项目内的 .local/tools/bin/uv.exe")
    os.environ["UV_PYTHON_INSTALL_DIR"] = str(LOCAL / "pythons")
    os.environ["UV_HTTP_TIMEOUT"] = "180"
    os.environ["UV_HTTP_RETRIES"] = "5"
    os.environ.setdefault("UV_CONCURRENT_DOWNLOADS", "4")
    python, venv = (ALIGN_PYTHON, ALIGN_VENV) if align else (PYTHON, VENV)
    if not python.is_file():
        base = sys.executable if sys.version_info[:2] == (3, 11) else "3.11"
        uv("venv", "--python", base, venv)
    if align:
        # qwen-asr pins a different Transformers release. Use CPU-only Windows
        # wheels here so the aligner can run without occupying video GPU memory.
        print("安装 Qwen3-ForcedAligner 独立 CPU 环境", flush=True)
        uv("pip", "install", "--python", python, "--default-index", "https://pypi.org/simple",
           "torch==2.11.0", "torchaudio==2.11.0", "torchvision==0.26.0",
           "numpy<2", "qwen-asr==0.0.6")
        uv("pip", "check", "--python", python)
        return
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


@cache
def runtime_ready(align=False):
    python, venv = (ALIGN_PYTHON, ALIGN_VENV) if align else (PYTHON, VENV)
    required = {
        "qwen-asr": "0.0.6", "torch": "2.11.0", "transformers": "4.57.6",
        "accelerate": "1.12.0", "torchaudio": "2.11.0", "torchvision": "0.26.0",
    } if align else {
        "qwen-tts": "0.1.1", "torch": "2.11.0+cu128", "torchaudio": "2.11.0+cu128",
        "transformers": "4.57.3", "accelerate": "1.12.0",
    }
    packages = {}
    for dist in distributions(path=[str(venv / "Lib/site-packages")]):
        name = (dist.name or "").lower().replace("_", "-")
        if name in required:
            packages[name] = dist.version
    return python.is_file() and packages == required


def model_ready(target, files):
    for name, (size, digest) in files.items():
        path = target / name
        if not path.is_file() or path.stat().st_size != size:
            return False
        # The two CustomVoice configs are the same length.
        if name == "config.json" and not matches(path, size, digest):
            return False
    return True


def status(clone=False, instructed=False, align=False, design=False):
    if align:
        if not runtime_ready(align=True) or not model_ready(ALIGN_MODEL, ALIGN_FILES):
            return False, "请运行 npm run local:speech -- setup --part align 安装逐词对齐"
        return True, "Qwen3-ForcedAligner 0.6B 已安装，可在 CPU 上对齐中英文台词"
    if design:
        if not runtime_ready() or not model_ready(DESIGN, DESIGN_FILES):
            return False, "请运行 npm run local:speech -- setup --part design 安装声线设计"
        return True, "Qwen3-TTS 1.7B VoiceDesign 已安装，可按角色声线与表演指令配音"
    if instructed:
        if not runtime_ready() or not model_ready(INSTRUCTED, INSTRUCTED_FILES):
            return False, "请运行 npm run local:speech -- setup --part instructed 安装表演指令配音"
        return True, "Qwen3-TTS 1.7B CustomVoice 已安装，可用预设音色按表演指令配音"
    if not runtime_ready():
        return False, "请运行 Qwen3-TTS 的 setup --part runtime 安装依赖"
    target, files = (BASE, BASE_FILES) if clone else (MODEL, MODEL_FILES)
    if not model_ready(target, files):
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


def read_json():
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise ValueError("语音请求过大")
    try:
        req = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError("语音请求需要 UTF-8 JSON") from None
    if not isinstance(req, dict):
        raise ValueError("语音请求需要 JSON 对象")
    return req


def read_request():
    req = read_json()
    if any(not isinstance(req.get(k), str) for k in ("text", "output")):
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
    if "instruct" in req:
        instruct = req["instruct"]
        if not isinstance(instruct, str) or not instruct.strip() or len(instruct) > 400 or "\0" in instruct:
            raise ValueError("表演指令需为 1 至 400 字")
        if "reference" in req:
            raise ValueError("授权参考音频不支持表演指令")
    if "design" in req:
        design = req["design"]
        if (not isinstance(design, str) or not design.strip() or len(design) > 80
                or "\0" in design or not any(c.isalnum() for c in design)):
            raise ValueError("声线描述需为 1 至 80 字")
        if "instruct" not in req or "reference" in req or "referenceText" in req:
            raise ValueError("声线设计需要表演指令，且不能使用参考音频")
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
    return dict(text=text, voice=voice, output=output, instruct=req.get("instruct", "").strip(),
                design=req.get("design", "").strip())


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


def synthesize(text, output, voice=None, reference=None, transcript="", instruct="", design=""):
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
    if reference is not None:
        target = BASE
    elif design:
        target = DESIGN
    else:
        target = INSTRUCTED if instruct else MODEL
    model = Qwen3TTSModel.from_pretrained(
        str(target), device_map="cuda:0", dtype=dtype, attn_implementation="sdpa",
        local_files_only=True,
    )
    chunks = []
    language = "Chinese" if re.search(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]", text) else "English"
    with torch.inference_mode():
        if design:
            # Only the stable character description determines the seed. The
            # direction already includes that description plus this line's acting.
            torch.manual_seed(int(hashlib.sha256(design.encode("utf-8")).hexdigest()[:7], 16))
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
            elif design:
                wavs, rate = model.generate_voice_design(**options, instruct=instruct)
            else:
                if instruct:
                    options["instruct"] = instruct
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


def read_alignment():
    req = read_json()
    text = req.get("text")
    if not isinstance(text, str) or not any(c.isalnum() for c in text) or len(text) > 4000:
        raise ValueError("逐词对齐需要 1 至 4000 字的原文")
    language = req.get("language", "Chinese" if re.search(r"[\u3400-\u9fff]", text) else "English")
    if language not in ("Chinese", "English"):
        raise ValueError("逐词对齐仅支持中英文")
    value = req.get("audio")
    path = Path(value) if isinstance(value, str) else None
    if (not path or path.name != "speech.wav" or path.parent.parent != JOBS
            or not re.fullmatch(r"align-[0-9A-Za-z_-]+", path.parent.name)
            or path.resolve() != path or path.is_symlink() or not path.is_file()
            or path.stat().st_size > 34 * 1024 ** 2):
        raise ValueError("逐词对齐需要当前任务目录中的 speech.wav")
    try:
        with wave.open(str(path), "rb") as source:
            count = source.getnframes()
            rate = source.getframerate()
            channels = source.getnchannels()
            if (channels not in (1, 2) or not 8000 <= rate <= 96000 or source.getsampwidth() != 2
                    or source.getcomptype() != "NONE" or not 0 < count <= 120 * rate):
                raise ValueError("逐词对齐限 120 秒内单声道或双声道 16 位 PCM WAV")
            samples = source.readframes(count)
    except (wave.Error, EOFError):
        raise ValueError("对齐音频不是有效的 WAV") from None
    if len(samples) != 2 * channels * count or not any(samples):
        raise ValueError("对齐音频不完整或为静音")
    return dict(text=text.strip(), language=language, samples=samples, rate=rate, channels=channels)


def word_times(items, duration):
    # The SDK already returns seconds. Preserve real pauses; reject invalid
    # output as a whole so the caller can retain the original line timings.
    words = []
    previous = 0
    for item in items:
        start, end = item.start_time, item.end_time
        if not item.text.strip() or not previous <= start < end <= duration + 0.05 or start >= duration:
            raise ValueError("逐词对齐结果超出音频或时间重叠")
        previous = min(end, duration)
        words.append(dict(text=item.text, start=start, end=previous))
    if not 1 <= len(words) <= 4000:
        raise ValueError("逐词对齐未得到有效的词语")
    return words


def align_words(text, language, samples, rate, channels):
    os.environ.update(
        CUDA_VISIBLE_DEVICES="", HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
        HF_HUB_DISABLE_TELEMETRY="1", HF_HOME=str(ALIGN_HOME / "hf"),
        TORCH_HOME=str(ALIGN_HOME / "torch"), NUMBA_CACHE_DIR=str(ALIGN_HOME / "numba"),
        DO_NOT_TRACK="1",
    )
    import numpy as np
    import torch
    from qwen_asr import Qwen3ForcedAligner

    waveform = np.frombuffer(samples, dtype="<i2").astype(np.float32).reshape(-1, channels).mean(axis=1)
    waveform /= 32768.0
    if not waveform.any():
        raise ValueError("对齐音频混合后为静音")
    model = Qwen3ForcedAligner.from_pretrained(
        str(ALIGN_MODEL), dtype=torch.float32, device_map="cpu", local_files_only=True,
    )
    result = model.align(audio=(waveform, rate), text=text, language=language)
    return word_times(result[0], waveform.size / rate)


def emit(**values):
    print(json.dumps(values, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    actions = parser.add_subparsers(dest="action", required=True)
    setup = actions.add_parser("setup")
    setup.add_argument("--part", choices=("runtime", "model", "clone", "instructed", "design", "align", "all"), default="all")
    actions.add_parser("status")
    actions.add_parser("run")
    actions.add_parser("align")
    args = parser.parse_args()
    if args.action == "status":
        ready, detail = status()
        clone_ready, clone_detail = status(clone=True)
        instructed, instruction_detail = status(instructed=True)
        design, design_detail = status(design=True)
        align, align_detail = status(align=True)
        emit(ready=ready, detail=detail, clone={"ready": clone_ready, "detail": clone_detail},
             instructed={"ready": instructed, "detail": instruction_detail},
             design={"ready": design, "detail": design_detail},
             align={"ready": align, "detail": align_detail})
        return
    if args.action == "setup":
        try:
            if args.part in ("runtime", "all") or (args.part in ("clone", "instructed", "design") and not runtime_ready()):
                install_runtime()
            if args.part in ("model", "all"):
                install_model(MODEL, REVISION, MODEL_FILES)
            if args.part == "clone":
                install_model(BASE, BASE_REVISION, BASE_FILES)
            if args.part in ("instructed", "all"):
                install_model(INSTRUCTED, INSTRUCTED_REVISION, INSTRUCTED_FILES)
            if args.part == "design":
                install_model(DESIGN, DESIGN_REVISION, DESIGN_FILES)
            if args.part == "align":
                install_runtime(align=True)
                install_model(ALIGN_MODEL, ALIGN_REVISION, ALIGN_FILES)
        except (OSError, ValueError, subprocess.CalledProcessError) as exc:
            print(f"安装未完成，可重新运行 setup --part {args.part} 继续。{exc}", file=sys.stderr)
            return 1
        print("安装与校验完成")
        return
    aligning = args.action == "align"
    python, venv = (ALIGN_PYTHON, ALIGN_VENV) if aligning else (PYTHON, VENV)
    if python.is_file() and Path(sys.prefix) != venv:
        return subprocess.call(
            [python, "-I", "-B", __file__, args.action],
            stdin=sys.stdin, stdout=sys.stdout, stderr=sys.stderr,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    try:
        request = read_alignment() if aligning else read_request()
        ready, detail = status(clone="reference" in request, instructed=bool(request.get("instruct")),
                               align=aligning, design=bool(request.get("design")))
        if not ready:
            raise ValueError(detail)
    except (OSError, ValueError) as exc:
        emit(ok=False, detail=str(exc))
        return 1
    try:
        with redirect_stdout(sys.stderr):
            if aligning:
                words = align_words(**request)
            else:
                duration = synthesize(**request)
    except Exception as exc:
        if sys.flags.dev_mode:
            raise
        if aligning:
            reason = f"逐词对齐失败（{type(exc).__name__}），请核对音频与原文并检查本机对齐组件"
        elif "out of memory" in str(exc).lower():
            reason = "显存不足，请先结束同时运行的图片或视频生成任务"
        elif isinstance(exc, RuntimeError) and str(exc).startswith(("未检测到", "模型未输出")):
            reason = str(exc)
        else:
            reason = f"本机语音合成失败（{type(exc).__name__}），请检查模型与 CUDA 依赖"
        emit(ok=False, detail=reason)
        return 1
    if aligning:
        emit(ok=True, words=words)
    else:
        emit(ok=True, detail="本机语音已生成", seconds=duration)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
