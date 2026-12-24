"""Install the pinned inference-only KEEP and YuNet runtime into an isolated site."""
import argparse
import ast
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import BadZipFile, ZipFile

HOME = Path(__file__).resolve().parents[1] / ".local" / "keep"
CACHE = HOME / "cache"
SITE = HOME / "site"
WEIGHTS = HOME / "models" / "KEEP-b76feb75.pth"
YUNET = HOME / "models" / "face_detection_yunet_2023mar.onnx"
KEEP_REV = "f382730e329d5924fcaf5344b392a6036ba59a4d"
GMFLOW_REV = "b5123431164d01ec14526a1c3d22218aecb62024"

# URLs may redirect to a CDN. Never load or unpack a file before matching both fields.
ASSETS = {
    CACHE / "keep-pinned.zip": (
        10360008, "b713a97237465bfcd8992457ddb8b9761b6ad3fdea6f5471189d7bc8e88d6703",
        "https://codeload.github.com/jnjaby/KEEP/zip/" + KEEP_REV),
    CACHE / "gmflow.zip": (
        4168431, "8985d6af619e7e178094aedef5299a3f4e057adc7b7a71cefa0c9255ee605436",
        "https://codeload.github.com/haofeixu/gmflow/zip/" + GMFLOW_REV),
    CACHE / "diffusers.whl": (
        524887, "87cf258e9dc48ae0d2be4ccbe91f601c0d514ad42f2e4c489227866e88de7232",
        "https://files.pythonhosted.org/packages/d3/4c/092c89dc46d99eb4e62457f628b98d7e6f8ea76b15a491486c2957c04a8c/"
        "diffusers-0.11.0-py3-none-any.whl"),
    CACHE / "opencv.whl": (
        38923559, "86b413bdd6c6bf497832e346cd5371995de148e579b9774f8eba686dee3f5528",
        "https://files.pythonhosted.org/packages/f2/35/0858e9e71b36948eafbc5e835874b63e515179dc3b742cbe3d76bc683439/"
        "opencv_python_headless-4.12.0.88-cp37-abi3-win_amd64.whl"),
    YUNET: (
        232589, "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/"
        "models/face_detection_yunet/face_detection_yunet_2023mar.onnx"),
    WEIGHTS: (
        634093768, "b76feb75f3ed782f4e91eda85c03018241827bba8693532dc10351bab5052c1a",
        "https://github.com/jnjaby/KEEP/releases/download/v1.0.0/KEEP-b76feb75.pth"),
}


def checked(path):
    if not path.is_relative_to(HOME) or path.resolve() != path or path.is_symlink():
        raise ValueError("KEEP 目录不能指向外部路径或链接。")
    return path


def digest(path):
    with checked(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def matches(path, size, sha):
    return checked(path).is_file() and path.stat().st_size == size and digest(path) == sha


def fetch(path):
    size, sha, url = ASSETS[path]
    if matches(path, size, sha):
        return
    if path.exists():
        raise ValueError(f"{path.name} 校验失败，请移走该文件再安装。")
    path.parent.mkdir(parents=True, exist_ok=True)
    part = checked(CACHE / (path.name + ".part"))
    # A complete cached download may have been interrupted before publication.
    cached = CACHE / "yunet.onnx" if path == YUNET else part
    if matches(cached, size, sha):
        cached.rename(path)
        return
    if not matches(part, size, sha):
        print(f"下载 {path.name}，{size / 1024**2:.1f} MiB", flush=True)
        subprocess.run([
            Path(os.environ["SystemRoot"]) / "System32" / "curl.exe", "-q", "-fsSL",
            "--proto", "=https", "--proto-redir", "=https", "--retry", "3",
            "--connect-timeout", "30", "--max-time", "3600", "--max-filesize", str(size),
            "--output", part, url,
        ], check=True, creationflags=subprocess.CREATE_NO_WINDOW)
    if not matches(part, size, sha):
        raise ValueError(f"{path.name} 下载校验失败，未安装。")
    part.rename(path)


def selected(source, names):
    lines = source.splitlines()
    parts = {n.name: "\n".join(lines[n.lineno - 1:n.end_lineno]) for n in ast.parse(source).body
             if isinstance(n, (ast.ClassDef, ast.FunctionDef)) and n.name in names}
    return "\n\n".join(parts[name] for name in names) + "\n"


def site_files():
    """Select inference code only. No setup.py, .pth, entry points or training imports."""
    arch = "basicsr/archs/"
    files = {
        "basicsr/__init__.py": b"",
        arch + "__init__.py": b"",
        arch + "gmflow/__init__.py": b"",
        "basicsr/utils/__init__.py": b'import logging\ndef get_root_logger(): return logging.getLogger("keep")\n',
    }
    with ZipFile(CACHE / "keep-pinned.zip") as z:
        prefix = f"KEEP-{KEEP_REV}/"
        files["KEEP-LICENSE"] = z.read(prefix + "LICENSE")
        for name in ("basicsr/utils/registry.py", arch + "vqgan_arch.py", arch + "gmflow_arch.py",
                     arch + "spectral_norm_arch.py"):
            files[name] = z.read(prefix + name)
        # Remove the unused "re.T" alias, unavailable in the portable Python 3.13.
        keep = z.read(prefix + arch + "keep_arch.py").replace(b"from re import T\r\n", b"")
        files[arch + "keep_arch.py"] = (
            b"# Modified for Muxu Studio: import the isolated inference attention module.\n"
            + keep.replace(b"from diffusers.models.attention import ", b"from .keep_attention import "))
        flow = z.read(prefix + arch + "arch_util.py").decode()
        files[arch + "arch_util.py"] = (
            "# Modified for Muxu Studio: optical flow operations only.\n"
            "import torch\nimport torch.nn.functional as F\n\n"
            + selected(flow, ("flow_warp", "resize_flow"))).encode()
    with ZipFile(CACHE / "gmflow.zip") as z:
        prefix = f"gmflow-{GMFLOW_REV}/"
        files["GMFlow-LICENSE"] = z.read(prefix + "LICENSE")
        for name in ("__init__", "backbone", "geometry", "gmflow", "matching", "position",
                     "transformer", "trident_conv", "utils"):
            files[arch + f"gmflow/gmflow/{name}.py"] = z.read(prefix + f"gmflow/{name}.py")
    with ZipFile(CACHE / "diffusers.whl") as z:
        files["Diffusers-LICENSE"] = z.read("diffusers-0.11.0.dist-info/LICENSE")
        module = z.read("diffusers/models/attention.py").decode()
        files[arch + "keep_attention.py"] = (
            module.split("import math", 1)[0]
            + "# Modified for Muxu Studio: only modules used by KEEP, without the pipeline dependencies.\n"
            "import torch\nfrom torch import nn\nimport torch.nn.functional as F\nfrom typing import Optional\n\n"
            + selected(module, ("CrossAttention", "FeedForward", "GELU", "GEGLU", "ApproximateGELU",
                                "AdaLayerNorm"))).encode()
    with ZipFile(CACHE / "opencv.whl") as z:
        files["cv2.pyd"] = z.read("cv2/cv2.pyd")
        files["OpenCV-LICENSE.txt"] = z.read("cv2/LICENSE.txt")
        files["OpenCV-LICENSE-3RD-PARTY.txt"] = z.read("cv2/LICENSE-3RD-PARTY.txt")
    return files

# SHA-256 pins for the actual extracted or reduced modules, independent of download cache.
SITE_FILES = {
    "basicsr/__init__.py": (0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    "basicsr/archs/__init__.py": (0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    "basicsr/archs/gmflow/__init__.py": (0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    "basicsr/utils/__init__.py": (71, "a817bd563ce71e09802058a2e48c9b61f57676e65a85d584d1be18546ad6f38b"),
    "KEEP-LICENSE": (1718, "482b58d7fd010ae5d7a150a7367790e091732317244311ca9e65847987b3104d"),
    "basicsr/utils/registry.py": (2185, "21c23bd3bf727eb2decd99035120fc47316db92486d73116cca18e9fa8b6c854"),
    "basicsr/archs/vqgan_arch.py": (21235, "4d1ee2a62ca9b3a0a59bd810321bb084562dd4700e60ec6cf00ab54daf7dc22a"),
    "basicsr/archs/gmflow_arch.py": (2287, "8e9cfae6ea3edf946fc21a16d0259f52c86dedf54ddab8f4425625ab34340e94"),
    "basicsr/archs/spectral_norm_arch.py": (12358, "f94c800f3ecd5b54e791e251def514c8bc2b2d962cc0db709fcb8af286f46267"),
    "basicsr/archs/keep_arch.py": (35608, "e5d0b54e7f6790be4b8fa3f04dbedaf5f9582d510dfd898129949695cf148c0a"),
    "basicsr/archs/arch_util.py": (3063, "c11e89fd7831439bdb62b172bbaa334b1fc9be297a91a74d64707ab0143abd73"),
    "GMFlow-LICENSE": (11340, "6746d3bb707775716932ce5df0de252a03b00ff6d4206aee9a63f9f0f4042775"),
    "basicsr/archs/gmflow/gmflow/__init__.py": (0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    "basicsr/archs/gmflow/gmflow/backbone.py": (4447, "eb40bddfa236ce678e9d2257ee1e8860b1b2f3acb19273afd80d230823747703"),
    "basicsr/archs/gmflow/gmflow/geometry.py": (3135, "dd124c124cbc4314bc4079f098ae23aa67b9c9a8bb958ebb037c197697b64be0"),
    "basicsr/archs/gmflow/gmflow/gmflow.py": (7319, "55105bcb9d7dcb24d2f007ceda47e9326af48f5233c2c1bb6a58902d58b63590"),
    "basicsr/archs/gmflow/gmflow/matching.py": (3555, "c2baa9d6b388a17a63a45ac149878def7ad6de2f3df805c74120bc815a8459a6"),
    "basicsr/archs/gmflow/gmflow/position.py": (2027, "ff034a0161a4ab1b33574a88e340dbc8ba10062fceee4da59e8029cef349fc7a"),
    "basicsr/archs/gmflow/gmflow/transformer.py": (15915, "df68e3a18648b41035a2f11a0f82bdea0ba78753ae416ce2bacfc95497051ffe"),
    "basicsr/archs/gmflow/gmflow/trident_conv.py": (3332, "08189c1c8310953939ad10902a684f64abf5e7ba6dfaed4edb2fdd8964487180"),
    "basicsr/archs/gmflow/gmflow/utils.py": (3147, "e2f2efffc4dff50313afa542481f2a1ac448deb972dde593a432b53dbe1ef69b"),
    "Diffusers-LICENSE": (11357, "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"),
    "basicsr/archs/keep_attention.py": (14201, "e6a308c54d15e094d7540cefa4544b98a8c13e17634452dbf4d050a9f5d2a3c9"),
    "cv2.pyd": (70775296, "129e0ffa58a12fe971678b9fb820d3c2d45ce7529b386c37df9e10b51c06f93e"),
    "OpenCV-LICENSE.txt": (1090, "edef0fac1eb08d29d34563f724742e078da2513e196133a12c6ad9ff01e26107"),
    "OpenCV-LICENSE-3RD-PARTY.txt": (177945, "d8ec888320fcb9d99317a77af4a4a3a91208676067ec1fa9bc1967a522411730"),
}


def runtime_files():
    for name, spec in SITE_FILES.items():
        yield SITE / name, *spec
    for path in (WEIGHTS, YUNET):
        yield path, *ASSETS[path][:2]


def ready():
    """Probe the runtime without importing torch, cv2 or any third-party module."""
    try:
        return (all(Path(__file__).with_name(name).is_file() for name in ("keep_faces.py", "keep_tracking.py"))
                and all(importlib.util.find_spec(name) for name in ("av", "torch", "numpy", "einops", "scipy"))
                and all(checked(path).is_file() and path.stat().st_size == size
                        for path, size, _ in runtime_files()))
    except (OSError, ValueError):
        return False


def verify():
    for path, size, sha in runtime_files():
        if not matches(path, size, sha):
            raise ValueError(f"KEEP 文件缺失或校验失败：{path.name}")
    if not ready():
        raise ValueError("缺少 KEEP 处理脚本或便携 Python 依赖。")


def verify_detector():
    """Check the CPU detector independently of KEEP, the diffusion stack and its weights."""
    if not importlib.util.find_spec("numpy"):
        raise ValueError("YuNet 检测缺少 NumPy。")
    for path, spec in ((SITE / "cv2.pyd", SITE_FILES["cv2.pyd"]), (YUNET, ASSETS[YUNET][:2])):
        if not matches(path, *spec):
            raise ValueError(f"YuNet 检测文件缺失或校验失败：{path.name}")


def install():
    checked(CACHE).mkdir(parents=True, exist_ok=True)
    for path in (WEIGHTS, YUNET):
        fetch(path)
    if not all(matches(SITE / key, *spec) for key, spec in SITE_FILES.items()):
        for path in ASSETS:
            if path.parent == CACHE:
                fetch(path)
        files = site_files()
        for name, (size, sha) in SITE_FILES.items():
            data = files[name]
            if len(data) != size or hashlib.sha256(data).hexdigest() != sha:
                raise ValueError(f"KEEP 解压校验失败：{name}")
            dst = checked(SITE / name)
            if matches(dst, size, sha):
                continue
            if dst.exists():
                raise ValueError(f"{name} 内容异常，请先移走该文件。")
            dst.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=HOME) as tmp:
                part = Path(tmp) / "data"
                part.write_bytes(data)
                part.rename(dst)


def load_cpu():
    """Construct the verified checkpoint on CPU; callers run verify() before importing SITE."""
    if str(SITE) not in sys.path:
        sys.path.insert(0, str(SITE))
    import torch
    from basicsr.archs.keep_arch import KEEP
    model = KEEP(img_size=512, emb_dim=256, dim_embd=512, n_head=8, n_layers=9,
                 codebook_size=1024, cft_list=["16", "32", "64"], kalman_attn_head_dim=48,
                 num_uncertainty_layers=3, cfa_list=["16", "32"], cfa_nhead=4, cfa_dim=256, cond=1)
    state = torch.load(WEIGHTS, map_location="cpu", weights_only=True)
    model.load_state_dict(state["params_ema"], strict=True)
    return model.eval()


def check_cpu():
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    import torch
    torch.set_num_threads(2)
    model = load_cpu()
    import cv2
    import numpy as np
    detector = cv2.FaceDetectorYN.create(str(YUNET), "", (320, 320))
    detector.detect(np.zeros((320, 320, 3), dtype=np.uint8))
    print(f"KEEP 已在 CPU 严格加载 {len(model.state_dict())} 个参数及缓冲区，OpenCV {cv2.__version__} 已加载 YuNet。")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("setup", "status", "verify"), default="setup", nargs="?")
    args = parser.parse_args()
    if args.mode == "status":
        ok = ready()
        print(json.dumps({"ready": ok, "detail": "KEEP 已安装。" if ok else "请运行 npm run local:keep。"},
                         ensure_ascii=False))
        return
    if args.mode == "setup":
        print("KEEP 采用 S-Lab License 1.0，仅供非商业用途。")
        install()
    verify()
    check_cpu()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except ValueError as exc:
        sys.exit(str(exc))
    except (OSError, BadZipFile, subprocess.CalledProcessError) as exc:
        sys.exit(f"KEEP 安装失败，请检查网络、磁盘空间和下载缓存。{exc}")
    except (ImportError, RuntimeError, KeyError) as exc:
        sys.exit(f"KEEP 加载失败，请检查便携 Python 环境和模型。{exc}")
