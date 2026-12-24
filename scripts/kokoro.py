"""Kokoro v1.0 Chinese/English, Windows x64. CPU inference, no Qwen environment."""
import argparse
from array import array
import hashlib
from importlib.metadata import distributions
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import wave

LOCAL = Path(__file__).resolve().parent.parent / ".local"
JOBS = LOCAL / "jobs"
HOME = LOCAL / "kokoro"
VENV = HOME / "venv"
PYTHON = VENV / "Scripts/python.exe"
UV = LOCAL / "tools/bin/uv.exe"
MODEL = HOME / "kokoro-multi-lang-v1_0"
VERSION = "2.0.4"
WHEELS = (
    ("https://files.pythonhosted.org/packages/56/58/fec046a5446aa34c358ee0046a26b5abe8759d714d3fa43446037c31924b/sherpa_onnx-2.0.4-cp311-cp311-win_amd64.whl",
     2832331, "1c2299520ce51c73f6e3a3911837645dd43fd66cb2e13dbb2d4e4f90248861f4"),
    ("https://files.pythonhosted.org/packages/17/1c/c257f40d17c228c627961f7d65fbb2aa4397c7393cb6779b99eeb32f9947/sherpa_onnx_core-2.0.4-py3-none-win_amd64.whl",
     18346926, "c4ae7a06bedc35b52f1278c2dbddd5d33758ae0573a11357bcf87577c8502574"),
)
ARCHIVE = ("https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2",
           349886476, "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4")
SPEAKERS = {*range(28), *range(45, 53)}
FILES = {
    "model.onnx": (325560556, "b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11"),
    "voices.bin": (28200960, "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29"),
    "tokens.txt": (687, "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425"),
    "lexicon-zh.txt": (2365182, "902bc2d20ac7c449c5ecbbbb23c89d12119c03ed5b8ed27f114f0260c9e35229"),
    "lexicon-us-en.txt": (5956885, "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14"),
    "date-zh.fst": (59154, "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718"),
    "number-zh.fst": (64482, "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd"),
    "phone-zh.fst": (88630, "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7"),
}


def download(url, size, digest):
    target = HOME / url.split("/")[-1]
    part = target.with_suffix(target.suffix + ".part")
    if not target.exists() and (not part.exists() or part.stat().st_size != size):
        print(f"下载并校验 {target.name}", flush=True)
        subprocess.run([
            Path(os.environ["SystemRoot"]) / "System32/curl.exe",
            "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
            "--connect-timeout", "45", "--retry", "5", "--retry-all-errors",
            "--speed-time", "180", "--speed-limit", "1024", "--max-filesize", str(size),
            "--continue-at", "-", "--output", part, url,
        ], check=True)
    file = target if target.exists() else part
    with file.open("rb") as f:
        if file.stat().st_size != size or hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError(f"{file.name} 未通过校验，请移走后重试。")
    if file == part:
        part.rename(target)
    return target


def install():
    HOME.mkdir(parents=True, exist_ok=True)
    uv = [UV, "--no-config", "--offline", "--cache-dir", HOME / "uv-cache"]
    if not PYTHON.is_file():
        subprocess.run([*uv, "venv", "--python", sys.executable, VENV], check=True)
    wheels = [download(*item) for item in WHEELS]
    subprocess.run([*uv, "pip", "install", "--python", PYTHON, "--no-index", *wheels], check=True)
    archive = download(*ARCHIVE)
    if not MODEL.exists():
        print("解压 Kokoro v1.0", flush=True)
        with tempfile.TemporaryDirectory(dir=HOME) as stage:
            with tarfile.open(archive, "r|bz2") as files:
                for member in files:
                    if not (member.isreg() or member.isdir()) or Path(member.name).parts[0] != MODEL.name:
                        raise ValueError("Kokoro 安装包目录不正确。")
                    files.extract(member, stage, filter="data")
            (Path(stage) / MODEL.name).rename(MODEL)


def status(verify=False):
    names = {"sherpa-onnx", "sherpa-onnx-core"}
    found = {d.name.lower().replace("_", "-") for d in distributions(path=[str(VENV / "Lib/site-packages")])
             if d.name and d.version == VERSION}
    if not PYTHON.is_file() or not names.issubset(found):
        return False, "请运行 npm run local:kokoro 安装 Kokoro 本机 CPU 依赖。"
    for name, (size, digest) in FILES.items():
        path = MODEL / name
        if not path.is_file() or path.stat().st_size != size:
            return False, "Kokoro 组件不完整，请移走不完整的模型目录并重新运行 npm run local:kokoro。"
        if verify:
            with path.open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                    return False, f"Kokoro 文件 {name} 校验失败，请检查安装。"
    return True, "Kokoro v1.0 中英文音色已就绪，使用本机 CPU。"


def load_model(extra_lexicon):
    import sherpa_onnx as so

    def files(*names):
        return ",".join(str(MODEL / name) for name in names)

    model = so.OfflineTtsKokoroModelConfig(
        model=files("model.onnx"), voices=files("voices.bin"), tokens=files("tokens.txt"),
        lexicon=files("lexicon-zh.txt", "lexicon-us-en.txt", extra_lexicon),
    )
    config = so.OfflineTtsConfig(
        model=so.OfflineTtsModelConfig(kokoro=model, num_threads=4, provider="cpu"),
        rule_fsts=files("phone-zh.fst", "date-zh.fst", "number-zh.fst"),
        max_num_sentences=1,
    )
    if not config.validate():
        raise ValueError("Kokoro 组件不完整。")
    return so.OfflineTts(config)


def fragments(text):
    # Stay below Kokoro's 510 phoneme limit even for dialogue without punctuation.
    while len(text) > 90:
        breaks = list(re.finditer(r"[，。？！、,;!?\s]", text[35:90]))
        n = 35 + breaks[-1].end() if breaks else 90
        part, text = text[:n].strip(), text[n:].strip()
        if any(c.isalnum() for c in part):
            yield part
    if any(c.isalnum() for c in text):
        yield text


def synthesize(tts, text, sid, output_path):
    if sid not in SPEAKERS or output_path.exists():
        raise ValueError("请选择有效音色和新文件。")
    pcm = array("h")
    # Embedded dashes can turn two English words into one unknown token.
    spoken = re.sub(r"(?<=[a-zA-Z])[—–]+", ", ", text)
    for part in fragments(spoken):
        audio = tts.generate(text=part, sid=sid, speed=1.0)
        samples = audio.samples
        if audio.sample_rate != 24000 or not len(samples) or not any(samples):
            raise ValueError("Kokoro 未生成有效音频。")
        if pcm:
            pcm.extend([0] * 2400)
        pcm.extend(max(-32768, min(32767, round(v * 32767))) for v in samples)
    if not pcm:
        raise ValueError("请输入有效的台词。")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("xb") as dest, wave.open(dest, "wb") as stream:
        stream.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
        stream.writeframes(pcm.tobytes())
    return round(len(pcm) / 24000, 3)


def request():
    raw = sys.stdin.buffer.read(16385)
    if len(raw) > 16384:
        raise ValueError("语音请求过大。")
    data = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(data, dict) or any(not isinstance(data.get(k), str) for k in ("text", "voice", "output")):
        raise ValueError("语音参数无效。")
    text = data["text"].strip()
    if not text or len(text) > 600 or not any(c.isalnum() for c in text):
        raise ValueError("请输入 1 至 600 字的台词。")
    voice = data["voice"]
    if voice not in {f"kokoro:{i}" for i in SPEAKERS}:
        raise ValueError("请使用 Kokoro v1.0 中英文音色。")
    output = Path(data["output"])
    if (not output.is_absolute() or output.parent.parent != JOBS or not output.parent.name.startswith("speech-")
            or output.name != "output.wav" or output.resolve() != output or output.exists()
            or output.is_symlink() or ":" in output.parent.name):
        raise ValueError("输出路径需为本机语音任务目录下的新文件。")
    return text, int(voice.split(":")[1]), output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("setup", "status", "run"))
    mode = parser.parse_args().mode
    if mode == "setup":
        install()
    # The bootstrap process delegates inference to the venv. Hash the weights
    # once, in the process that will load them.
    ready, detail = status(verify=mode == "setup" or (mode == "run" and Path(sys.prefix) == VENV))
    if mode != "run":
        print(json.dumps(dict(ready=ready, detail=detail), ensure_ascii=False))
        return int(not ready and mode == "setup")
    if not ready:
        raise ValueError(detail)
    if Path(sys.prefix) != VENV:
        return subprocess.call(
            [PYTHON, "-I", "-B", __file__, "run"], stdin=sys.stdin, stdout=sys.stdout, stderr=sys.stderr,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    args = request()
    # The bundled bilingual lexicon silently skips these common names and
    # interjections. Keep additions separate from the verified model files.
    with tempfile.TemporaryDirectory(dir=args[2].parent) as tmp:
        extra = Path(tmp) / "supplement.txt"
        extra.write_text(
            "santa s ˈ æ n t ə\nclaus k l ˈ ɔ z\n"
            "hehe h i h ˈ i\nhee h ˈ i\nwoah w ˈ O\n"
            "awoo ɑ w ˈ u\naah ˈ ɑ ɑ\naaaah ˈ ɑ ɑ ɑ\n",
            encoding="utf-8",
        )
        duration = synthesize(load_model(extra), *args)
    print(json.dumps(dict(ok=True, seconds=duration)))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except Exception as exc:
        if "setup" in sys.argv:
            print(f"Kokoro 安装未完成，请重新运行 npm run local:kokoro。{exc}", file=sys.stderr)
        print(json.dumps(dict(ok=False, ready=False, detail="Kokoro 处理失败，请检查台词和本机安装。"), ensure_ascii=False))
        sys.exit(1)
