"""Native Windows/Linux launcher. Never requires WSL or Docker."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]


def load_environment(path: Path | None = None):
    source = path or ROOT / ".env"
    if not source.is_file():
        return
    for number, raw in enumerate(source.read_text(encoding="utf-8-sig").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            raise ValueError(f".env 第 {number} 行缺少等号。")
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if not key.startswith(("GOCOACH_", "KATAGO_")):
            raise ValueError(f".env 第 {number} 行不是本项目支持的配置项。")
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key, value)


def main():
    parser = argparse.ArgumentParser(description="启动弈伴家庭围棋服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args()
    if sys.version_info < (3, 12):
        raise SystemExit("请安装 Python 3.12 或更新版本。")
    os.chdir(ROOT)
    load_environment()
    if args.host not in ("127.0.0.1", "localhost", "::1") and len(os.getenv("GOCOACH_TOKEN", "").strip()) < 32:
        raise SystemExit("外部访问必须先配置至少 32 位 GOCOACH_TOKEN。仅本机试用请保持默认 127.0.0.1。")
    sys.path.insert(0, str(ROOT / "backend"))
    try:
        import uvicorn
    except ImportError as exc:
        raise SystemExit("缺少依赖。请运行：python -m pip install -r backend/requirements.txt") from exc
    print(f"弈伴已准备启动。浏览器打开 http://{args.host}:{args.port}")
    print("按 Ctrl+C 停止。首次使用请在“设置”中由家长确认。")
    uvicorn.run("app.main:app", host=args.host, port=args.port, workers=1,
                proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
