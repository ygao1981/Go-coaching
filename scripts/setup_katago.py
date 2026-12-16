"""Configure a real local KataGo engine using only Python's standard library.

The optional Windows CPU download is pinned to a verified upstream release and
requires an explicit confirmation. Neural-network models are never downloaded.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CPU_ASSET = {
    "url": "https://github.com/lightvector/KataGo/releases/download/v1.18.1/katago-v1.18.1-eigenavx2-windows-x64.zip",
    "size": 5899607,
    "sha256": "0d62ffa41ee04dd89dd1b80fe45e306c837231cb1e2dccb4f5780d0ca7c313db",
    "directory": "cpu-v1.18.1-eigenavx2",
}
MODEL_SITE = "https://katagotraining.org/networks/"
MODEL_NAME = "kata1-b18c384nbt-s9996604416-d4316597426.bin.gz"
MANAGED_KEYS = ("KATAGO_BIN", "KATAGO_MODEL", "KATAGO_CONFIG", "KATAGO_VISITS", "KATAGO_TIMEOUT")
MAX_UNPACKED = 200 * 1024 * 1024
MAX_ZIP_FILES = 2000


class SetupError(RuntimeError):
    """An actionable setup failure, safe to display without environment dumps."""


def local_path(value: str, root: Path = ROOT) -> Path:
    value = value.strip()
    if len(value) > 1 and value[0] == value[-1] and value[0] in ("\"", "'"):
        value = value[1:-1]
    if not value or any(c in value for c in ("\n", "\r", "\0")):
        raise SetupError("文件路径不能为空，也不能包含换行。")
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = root / path
    return path.resolve()


def read_katago_values(path: Path) -> dict[str, str]:
    values = {}
    if not path.is_file():
        return values
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match = re.match(r"^\s*(KATAGO_[A-Z0-9_]+)\s*=(.*)$", line)
        if match:
            value = match[2].strip()
            if len(value) > 1 and value[0] == value[-1] and value[0] in ("\"", "'"):
                value = value[1:-1]
            values.setdefault(match[1], value)
    return values


def discover_files(root: Path, model: bool = False) -> list[Path]:
    """Only inspect the project's engine directory, never the whole PC."""
    base = root / "tools" / "katago"
    if not base.is_dir():
        return []
    candidates = []
    for index, path in enumerate(base.rglob("*")):
        if index >= 10000:
            break
        name = path.name.lower()
        matches = name.endswith(".bin.gz") if model else name in ("katago.exe", "katago")
        if not matches or not path.is_file() or path.is_symlink():
            continue
        resolved = path.resolve()
        if resolved.is_relative_to(base.resolve()):
            candidates.append(resolved)
    return sorted(set(candidates), key=lambda p: str(p).lower())[:20]


def safe_extract(archive: Path, destination: Path, maximum: int = MAX_UNPACKED) -> None:
    """Reject traversal, symlinks, case collisions, and oversized ZIP entries."""
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if len(entries) > MAX_ZIP_FILES or sum(item.file_size for item in entries) > maximum:
            raise SetupError("安装包展开后过大，已停止解压。")
        checked, seen = [], set()
        for item in entries:
            name = item.filename.replace("\\", "/")
            parts = PurePosixPath(name).parts
            mode = item.external_attr >> 16
            # Win32 normalizes trailing dots/spaces and treats device names as
            # special even with extensions. Reject those before touching disk.
            unsafe_windows_name = any(
                part.endswith((".", " ")) or any(c in part for c in '<>:"|?*\0') or
                re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])", part.split(".", 1)[0], re.IGNORECASE)
                for part in parts
            )
            if (not parts or name.startswith("/") or ".." in parts or
                    unsafe_windows_name or item.flag_bits & 1 or
                    stat.S_ISLNK(mode) or (stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR))):
                raise SetupError("安装包包含不安全路径或文件类型，已停止解压。")
            key = "/".join(parts).casefold()
            if key in seen:
                raise SetupError("安装包包含重复文件路径，已停止解压。")
            seen.add(key)
            checked.append((item, destination.joinpath(*parts)))
        destination.mkdir(parents=True, exist_ok=True)
        for item, target in checked:
            if not target.resolve().is_relative_to(destination.resolve()):
                raise SetupError("安装包试图写入目标文件夹以外，已停止。")
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(item) as source, target.open("xb") as output:
                    shutil.copyfileobj(source, output, length=65536)


def download_cpu(root: Path, *, opener=None, asset: dict | None = None) -> Path:
    """Caller must obtain consent first. Never overwrite an installed engine."""
    asset = asset or CPU_ASSET
    opener = opener or urllib.request.urlopen
    base = root / "tools" / "katago"
    base.mkdir(parents=True, exist_ok=True)
    target = base / asset["directory"]
    if target.exists():
        raise SetupError(f"安装目录已存在，请直接选择其中的 katago.exe：{target}")
    with tempfile.TemporaryDirectory(prefix=".download-", dir=base) as temporary:
        staging = Path(temporary)
        archive = staging / "engine.zip"
        digest, received = hashlib.sha256(), 0
        started = time.monotonic()
        request = urllib.request.Request(asset["url"], headers={"User-Agent": "Go-Coaching-Setup/1.0"})
        try:
            with opener(request, timeout=30) as response, archive.open("wb") as output:
                while True:
                    chunk = response.read(65536)
                    if not chunk:
                        break
                    received += len(chunk)
                    if received > asset["size"] or time.monotonic() - started > 180:
                        raise SetupError("下载超过预期大小或时间，已停止。可从官方发布页手动下载。")
                    digest.update(chunk)
                    output.write(chunk)
        except (OSError, TimeoutError) as exc:
            raise SetupError("官方安装包下载失败。请检查网络，或在浏览器中手动下载同一官方文件。") from exc
        if received != asset["size"] or digest.hexdigest() != asset["sha256"]:
            raise SetupError("安装包大小或 SHA-256 不一致，已删除临时下载；没有运行或安装该文件。")
        unpacked = staging / "unpacked"
        try:
            safe_extract(archive, unpacked)
        except (OSError, zipfile.BadZipFile) as exc:
            raise SetupError("安装包无法安全解压，请重新从官方发布页下载。") from exc
        binaries = [p for p in unpacked.rglob("*") if p.is_file() and p.name.lower() == "katago.exe"]
        if len(binaries) != 1:
            raise SetupError("安装包没有唯一的 katago.exe，未安装。")
        relative = binaries[0].relative_to(unpacked)
        if target.exists():
            raise SetupError("安装目录在下载期间已出现；为保留已有文件，未覆盖。")
        unpacked.rename(target)
    return target / relative


def _backup(path: Path) -> Path:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    backup = path.with_name(path.name + ".backup-" + stamp)
    suffix = 1
    while backup.exists():
        backup = path.with_name(path.name + f".backup-{stamp}-{suffix}")
        suffix += 1
    shutil.copy2(path, backup)
    try:
        backup.chmod(0o600)
    except OSError:
        pass
    return backup


def atomic_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".setup-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as output:
            output.write(text)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def update_environment(path: Path, updates: dict[str, str], template: Path | None = None) -> Path | None:
    if set(updates) - set(MANAGED_KEYS):
        raise SetupError("配置向导只允许修改受管理的 KATAGO 配置项。")
    if any(any(c in str(value) for c in ("\n", "\r", "\0")) for value in updates.values()):
        raise SetupError("配置值包含无效换行，未写入。")
    source = path if path.is_file() else template
    if source and source.is_file():
        # Read without newline translation so unrelated settings stay intact.
        with source.open("r", encoding="utf-8-sig", newline="") as handle:
            old = handle.read()
    else:
        old = ""
    newline = "\r\n" if "\r\n" in old else "\n"
    remaining, lines = set(updates), []
    for line in old.splitlines(keepends=True):
        match = re.match(r"^\s*(KATAGO_[A-Z0-9_]+)\s*=", line)
        if match and match[1] in updates:
            key = match[1]
            lines.append(f"{key}={updates[key]}{newline}")
            remaining.discard(key)
        else:
            lines.append(line)
    if remaining and lines and not lines[-1].endswith(("\n", "\r")):
        lines.append(newline)
    for key in MANAGED_KEYS:
        if key in remaining:
            lines.append(f"{key}={updates[key]}{newline}")
    backup = _backup(path) if path.is_file() else None
    atomic_text(path, "".join(lines))
    return backup


def analysis_config(threads: int, visits: int, backend: str = "auto") -> str:
    if not 1 <= threads <= 64 or not 1 <= visits <= 10000:
        raise SetupError("搜索线程须为 1—64，搜索次数须为 1—10000。")
    lines = [
        "# Generated by Go-Coaching. One persistent, serial analysis process.",
        "logDir = analysis_logs", "logAllRequests = false", "logAllResponses = false",
        "reportAnalysisWinratesAs = BLACK", "numAnalysisThreads = 1",
        f"numSearchThreadsPerAnalysisThread = {threads}",
        f"nnMaxBatchSize = {max(8, threads)}", "nnCacheSizePowerOfTwo = 18",
        "nnMutexPoolSizePowerOfTwo = 14", f"maxVisits = {visits}", "wideRootNoise = 0.0",
    ]
    if backend == "directml":
        lines.append("onnxProvider = directml")
    elif backend == "openvino":
        lines.extend(("onnxProvider = openvino", "onnxOpenVINODeviceType = GPU",
                      "onnxOpenVINOCacheDir = analysis_logs/openvino_cache"))
    elif backend not in ("auto", "eigen", "opencl", "cuda"):
        raise SetupError("请选择支持的引擎后端。")
    return "\n".join(lines) + "\n"


def run_command(command: list[str], *, cwd: Path, timeout: float, env: dict | None = None) -> tuple[int, str]:
    try:
        done = subprocess.run(command, cwd=cwd, env=env, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout, shell=False)
    except subprocess.TimeoutExpired as exc:
        raise SetupError(f"这一步超过 {timeout:g} 秒，已停止。首次显卡调优可能较慢；可先在终端单独运行 benchmark。") from exc
    except OSError as exc:
        raise SetupError("程序无法启动。请核对 exe 路径、Windows x64/CPU 指令集及同目录 DLL；不要只复制一个 exe。") from exc
    return done.returncode, (done.stdout + "\n" + done.stderr).strip()[-6000:]


def pick_file(kind: str, known: str | None, root: Path, *, input_fn=input) -> Path:
    model = kind == "model"
    title = "模型 .bin.gz" if model else "已解压的 katago.exe"
    candidates = []
    if known:
        saved = local_path(known, root)
        if saved.is_file():
            candidates.append(saved)
    candidates.extend(p for p in discover_files(root, model=model) if p not in candidates)
    print(f"\n请选择{title}。可以将文件拖入窗口，或粘贴完整路径。")
    for number, path in enumerate(candidates, 1):
        print(f"  {number}. {path}")
    if model:
        print(f"模型官网：{MODEL_SITE}\n选择 Network File（不是 Raw Checkpoint），保留 .bin.gz 格式。")
        print(f"通用模型可查找：{MODEL_NAME}（不是当前最新模型）。")
    else:
        print("也可输入 D：下载官方 Windows x64 CPU Eigen AVX2 版本（约 5.9 MB）。")
    while True:
        answer = input_fn("输入路径/编号" + ("，回车使用第 1 项" if candidates else "") + "，Q 退出：").strip()
        if answer.lower() == "q":
            raise SetupError("已取消配置，没有修改家庭设置。")
        if not model and answer.lower() == "d":
            return confirm_download(root, input_fn=input_fn)
        if not answer and candidates:
            return candidates[0]
        if answer.isdigit() and 1 <= int(answer) <= len(candidates):
            return candidates[int(answer) - 1]
        try:
            path = local_path(answer, root)
        except SetupError as exc:
            print(exc)
            continue
        if path.is_file() and (not model or path.name.lower().endswith(".bin.gz")):
            return path
        print("找不到符合要求的文件，请重新选择。")


def confirm_download(root: Path, *, input_fn=input) -> Path:
    print("只下载已固定版本的官方引擎；不下载模型，不更改已有引擎。")
    print(CPU_ASSET["url"])
    print("SHA-256：" + CPU_ASSET["sha256"])
    if input_fn("确认下载 Windows x64 CPU AVX2 版？输入“下载”或 yes，其余取消：").strip().lower() not in ("下载", "yes"):
        raise SetupError("已取消下载。可以改为选择本机已有的引擎。")
    print("正在下载并核验安装包…")
    return download_cpu(root)


def main(argv=None, *, root: Path = ROOT, input_fn=input) -> int:
    parser = argparse.ArgumentParser(description="连接本机真实 KataGo；模型由你选择，不自动下载。")
    parser.add_argument("--binary", help="已解压的 katago.exe 完整路径")
    parser.add_argument("--model", help="本机模型 .bin.gz 完整路径")
    parser.add_argument("--download-cpu", action="store_true", help="询问确认后下载已固定及校验的官方 CPU 版")
    parser.add_argument("--backend", choices=("auto", "eigen", "opencl", "cuda", "directml", "openvino"), default="auto")
    parser.add_argument("--visits", type=int, default=100, help="初始搜索次数，默认100；速度须在本机实测")
    parser.add_argument("--timeout", type=float, default=60, help="每次分析的时间上限，0.1—120秒，默认60")
    parser.add_argument("--threads", type=int, default=min(4, os.cpu_count() or 1))
    parser.add_argument("--warmup", action="store_true", help="验证前先运行 benchmark 预热，最多300秒")
    parser.add_argument("--skip-check", action="store_true", help="只检查版本并保存路径，不进行真实局面验证")
    args = parser.parse_args(argv)
    if sys.version_info < (3, 12):
        print("请先安装 Python 3.12 或更新版本。")
        return 2
    try:
        if not 0.1 <= args.timeout <= 120:
            raise SetupError("分析超时须为 0.1—120 秒。")
        analysis_config(args.threads, args.visits, args.backend)  # Validate before doing work.
        saved = read_katago_values(root / ".env")
        print("弈伴 · 本机 KataGo 配置\n请先关闭正在运行的弈伴服务。家庭访问密钥和棋谱不会被修改。")
        if args.binary and args.download_cpu:
            raise SetupError("--binary 与 --download-cpu 请选择其一。")
        binary = (local_path(args.binary, root) if args.binary else confirm_download(root, input_fn=input_fn)
                  if args.download_cpu else pick_file("binary", saved.get("KATAGO_BIN"), root, input_fn=input_fn))
        model = local_path(args.model, root) if args.model else pick_file("model", saved.get("KATAGO_MODEL"), root, input_fn=input_fn)
        if not binary.is_file() or not model.is_file() or not model.name.lower().endswith(".bin.gz"):
            raise SetupError("引擎或 .bin.gz 模型文件不存在；配置尚未保存。")
        print("\n1/3 检查引擎程序…")
        code, output = run_command([str(binary), "version"], cwd=binary.parent, timeout=20)
        if code != 0 or "katago" not in output.lower():
            print(output)
            raise SetupError("未能确认 KataGo 正常启动。检查 CPU AVX2 支持、显卡运行库和完整解压目录。")
        print(output)
        backend = args.backend
        if backend == "auto":
            location = str(binary).lower()
            backend = "directml" if "directml" in location else "openvino" if "openvino" in location else "auto"
        config = root / "tools" / "katago" / "go-coach-analysis.cfg"
        if config.exists():
            _backup(config)
        atomic_text(config, analysis_config(args.threads, args.visits, backend))
        updates = {"KATAGO_BIN": binary.as_posix(), "KATAGO_MODEL": model.as_posix(),
                   "KATAGO_CONFIG": config.resolve().as_posix(), "KATAGO_VISITS": str(args.visits),
                   "KATAGO_TIMEOUT": str(args.timeout)}
        backup = update_environment(root / ".env", updates, root / ".env.example")
        print("2/3 路径与分析配置已保存。")
        if backup:
            print(f"旧 .env 已备份到 {backup.name}；备份含原家庭密钥，请留在本机。")
        conflicts = [key for key, value in updates.items() if key in os.environ and os.environ[key] != value]
        if conflicts:
            print("注意：系统中已有同名变量会覆盖 .env。请更新或移除：" + ", ".join(conflicts))
        environment = {**os.environ, **updates, "PYTHONUTF8": "1"}
        if args.warmup:
            print("正在运行 benchmark 预热。首次显卡调优可能较久，最多等待300秒…")
            code, output = run_command([str(binary), "benchmark", "-model", str(model), "-config", str(config)],
                                       cwd=root, timeout=300, env=environment)
            print(output)
            if code != 0:
                raise SetupError("benchmark 未通过。路径已保存，请先解决运行库/模型问题，再运行 scripts/check_engine.py。")
        if args.skip_check:
            print("3/3 已按要求跳过真实局面验证。现在只能确认配置已保存，尚不能称引擎已接通。")
            print("验证命令：python scripts/check_engine.py")
            return 0
        print("3/3 用真实局面检查模型、候选和响应。初次启动可能比后续慢…")
        code, output = run_command([sys.executable, str(root / "scripts" / "check_engine.py")],
                                   cwd=root, timeout=max(90, args.timeout + 30), env=environment)
        print(output)
        if code != 0:
            raise SetupError("真实局面验证未通过；不能标记为已接通。配置已保留，可预热后重新运行 scripts/check_engine.py。")
        print("真实引擎验证通过。重启弈伴服务后，在教学棋盘打开引擎辅助讲解。")
        print("搜索速度取决于本机硬件与模型；本结果不代表段位或固定响应速度。")
        return 0
    except (SetupError, OSError, UnicodeError, EOFError, KeyboardInterrupt) as exc:
        print("\n配置未完成：" + (str(exc) or "操作已取消。"))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
