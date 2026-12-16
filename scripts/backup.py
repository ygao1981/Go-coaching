"""Consistent SQLite backup using the online backup API, including WAL data."""
import argparse
from datetime import datetime
import os
from pathlib import Path
import sqlite3

from run import load_environment

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
load_environment()
parser = argparse.ArgumentParser(description="备份家庭数据（不上传网络）")
parser.add_argument("--output", help="新备份文件，已存在时拒绝覆盖")
args = parser.parse_args()
source = Path(os.getenv("GOCOACH_DB", "data/go-coach.sqlite3")).resolve()
target = Path(args.output or f"backups/go-coach-{datetime.now().strftime('%Y%m%d-%H%M%S')}.sqlite3").resolve()
if not source.is_file():
    raise SystemExit("数据库尚不存在，请先运行服务。")
if target.exists():
    raise SystemExit("目标文件已存在，备份不会覆盖它。")
target.parent.mkdir(parents=True, exist_ok=True)
with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as src, sqlite3.connect(target) as dst:
    src.backup(dst)
    if dst.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
        raise SystemExit("备份完整性检查失败，请保留源数据库。")
print(f"备份完成：{target}")
