"""Run a real small-position analysis. A fallback is a failed engine check."""
from pathlib import Path
import json
import os
import sys
import time

from run import load_environment

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
load_environment()
sys.path.insert(0, str(ROOT / "backend"))
from app.analysis import analyze_position, close_engine, engine_status

game = {"size": 9, "komi": 7.5, "rules": "chinese", "mode": "teaching", "status": "active",
        "initial_stones": [], "initial_player": "B", "moves": [{"color": "B", "x": 2, "y": 2}, {"color": "W", "x": 6, "y": 6}]}
started = time.monotonic()
try:
    result = analyze_position(game, 2, "3k", True)
    output = {"elapsed_seconds": round(time.monotonic() - started, 2), "status": engine_status(),
              "verified": result["verified"], "root": result.get("root"),
              "candidates": [x["coordinate"] for x in result["candidates"]], "warnings": result["warnings"]}
    print(json.dumps(output, ensure_ascii=False, indent=2))
    raise SystemExit(0 if result["verified"] and result["candidates"] else 1)
finally:
    close_engine()
