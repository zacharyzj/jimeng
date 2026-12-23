"""Install the pinned LatentSync 1.6 inference subset alongside MuseTalk on Windows."""

import argparse
from functools import cache
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import BadZipFile, ZipFile

SCRIPT = Path(__file__).resolve()
HOME = SCRIPT.parent.parent / ".local" / "latentsync"
REPO = HOME / "repo"
ARCHIVE = HOME / "source.zip"
MODEL = HOME / "latentsync_unet.pt"
REVISION = "a229c3948406bc2cf6eaf4873e662e70c6a04746"
SOURCE_URL = "https://codeload.github.com/bytedance/LatentSync/zip/" + REVISION
SOURCE_SPEC = (8562500, "3a1eddcd604eebc4d3b104f3f649101dbe58bb2e1c52e80cf0845c335aebcb69")
MODEL_URL = ("https://huggingface.co/ByteDance/LatentSync-1.6/resolve/"
             "c42c7e6c8e9c213626389fa7d9a3c444b8536353/latentsync_unet.pt")
MODEL_SPEC = (5072222488, "0a478e89eb660f82da4c35dbdde8a5adfb27f99d1b4e50edd03729e1e98316d3")

# Use this exact list for both writing and checking the files loaded by the worker.
# No path from a ZIP member is used to construct a destination.
SOURCES = {
    "LICENSE": (11356, "43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1"),
    "configs/scheduler_config.json": (275, "14561e18160bf30bbcf7c93259af07ae82bbf611defeb93e995883fce1461315"),
    "configs/unet/stage2_512.yaml": (2542, "652bbf469d3baf68f1b364fd47409901cd8d1bf8bb7754133aa69a28132312e6"),
    "latentsync/utils/mask.png": (1871, "aa233251b9ff5691a1565a4108f0910ab1e5e7ad79a7bb2b741ab4d92c81053c"),
    "latentsync/models/attention.py": (10568, "ae3458e7f53df41d705b532fcf2972c95c837c340138cef31bc4da37d8a1c41f"),
    "latentsync/models/motion_module.py": (11729, "cb26b5950a2accbda4558fb98bd12e043f4a85cf2cd1b041d1330898b20491be"),
    "latentsync/models/resnet.py": (8206, "b72df4e7ac6dd483f539f3f8cb5621ce9de4e52971c88d49d2766af8a4eaf8a2"),
    "latentsync/models/stable_syncnet.py": (8831, "34adfe7836e6178878582afe4f7841a3aa979d1167be20bed4a9648e6b373860"),
    "latentsync/models/unet.py": (22073, "9064845c34ebb9d4c854a56705b249130471822c101e84c0bf9df7ff2f604fe6"),
    "latentsync/models/unet_blocks.py": (28892, "eb52bd8d71c43a6676eb20639c916d334c020fc0f308caa3517a5f8d075a812e"),
    "latentsync/models/utils.py": (766, "36979877808733f6095feb0bc39057af736dee6941a4b67636affab444448cd2"),
    "latentsync/models/wav2lip_syncnet.py": (5279, "9045773255dc6337e67377c575e81f4fdd5dc70383e16aaf590391b94e9166d2"),
}


@cache
def musetalk():
    # -I omits the scripts directory. Do not change sys.path or import any model code.
    spec = importlib.util.spec_from_file_location("_shared_musetalk_setup", SCRIPT.with_name("musetalk.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.CACHE = HOME / "cache"
    return module


def checked_path(path):
    if not path.is_relative_to(HOME) or path.resolve() != path:
        raise ValueError("LatentSync 安装路径异常，请检查目录链接。")
    return path


def install_sources():
    shared = musetalk()
    shared.download(checked_path(ARCHIVE), SOURCE_URL, *SOURCE_SPEC)
    with ZipFile(ARCHIVE) as archive, tempfile.TemporaryDirectory(dir=HOME) as tmp:
        for name, (size, digest) in SOURCES.items():
            path = checked_path(REPO / name)
            if shared.matches(path, size, digest):
                continue
            if path.exists():
                raise ValueError(f"LatentSync 文件 {name} 校验失败，请移走后重试。")
            entry = archive.getinfo(f"LatentSync-{REVISION}/{name}")
            if entry.file_size != size:
                raise ValueError(f"LatentSync 源码包中 {name} 的长度异常。")
            data = archive.read(entry)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"LatentSync 源码包中 {name} 校验失败。")
            path.parent.mkdir(parents=True, exist_ok=True)
            staged = Path(tmp) / path.name
            staged.write_bytes(data)
            staged.rename(checked_path(path))


def check_sources():
    for name, spec in SOURCES.items():
        if not musetalk().matches(checked_path(REPO / name), *spec):
            raise ValueError(f"LatentSync 尚缺少 {name} 或文件校验失败，请运行安装。")
    # These are namespace packages at the pinned revision. A local __init__ or
    # an extra module can intercept imports before the verified modules run.
    package = REPO / "latentsync"
    if (package / "__init__.py").exists() or (REPO / "latentsync.py").exists() or (package / "models.py").exists():
        raise ValueError("LatentSync 目录存在额外的 Python 模块，请检查安装。")
    for item in (package / "models").iterdir():
        if item.name != "__pycache__" and item.relative_to(REPO).as_posix() not in SOURCES:
            raise ValueError("LatentSync 模型目录中存在未经校验的文件。")


def status():
    """Read-only startup probe. Never load torch, contact the network or read the 5 GB checkpoint."""
    try:
        ready, detail = musetalk().status()
        if not ready:
            return False, detail
        check_sources()
        if not checked_path(MODEL).is_file() or MODEL.stat().st_size != MODEL_SPEC[0]:
            return False, "LatentSync 1.6 权重缺失或下载不完整，请运行安装。"
        return True, "LatentSync 1.6 已就绪。"
    except ValueError as exc:
        return False, str(exc)
    except OSError:
        return False, "请检查 LatentSync 和 MuseTalk 的本机安装目录。"


def verified():
    """Perform full checks before importing model code and loading weights."""
    ready, detail = status()
    if not ready:
        raise ValueError(detail)
    shared = musetalk()
    if not shared.matches(MODEL, *MODEL_SPEC):
        raise ValueError("LatentSync 权重校验失败，请移走后重新安装。")
    for name, (_, size, digest) in shared.WEIGHTS.items():
        if name.startswith(("sd-vae/", "whisper/", "face_detection_")):
            if not shared.matches(shared.MODELS / name, size, digest):
                raise ValueError("共用模型校验失败，请重新安装 MuseTalk。")
    return True


def setup():
    shared = musetalk()
    ready, detail = shared.status()
    if not ready:
        raise ValueError(detail + " 请先运行 npm run local:sync。")
    checked_path(HOME / "cache")
    install_sources()
    check_sources()
    shared.download(checked_path(MODEL), MODEL_URL, *MODEL_SPEC)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("setup", "status"))
    args = parser.parse_args()
    if args.action == "setup":
        setup()
    ready, detail = status()
    musetalk().report(ready, detail)
    return 0 if ready or args.action == "status" else 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except ValueError as exc:
        musetalk().report(False, str(exc))
        sys.exit(1)
    except (OSError, BadZipFile, KeyError, subprocess.CalledProcessError):
        musetalk().report(False, "LatentSync 安装失败，请检查网络、磁盘空间和下载缓存后重试。")
        sys.exit(1)
