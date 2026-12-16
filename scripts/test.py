"""Run backend tests from any working directory without third-party test runners."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="go-coach-tests-") as temp:
    env = {**os.environ, "PYTHONPATH": str(ROOT / "backend"),
           "GOCOACH_DB": str(Path(temp) / "bootstrap.sqlite3"), "GOCOACH_ENV": "development", "GOCOACH_TOKEN": ""}
    for name in list(env):
        if name.startswith("KATAGO_"):
            del env[name]
    result = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", str(ROOT / "backend/tests"), "-v"], cwd=ROOT, env=env)
    raise SystemExit(result.returncode)
