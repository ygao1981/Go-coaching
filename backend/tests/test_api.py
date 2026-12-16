"""API behavior tests using isolated databases and deterministic analysis doubles.

These exercise application behavior; they do not claim to run a real KataGo
binary or a WeChat client. Run with: python -m unittest discover -s tests -v
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import importlib
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

# app.main exposes a default ASGI application. Isolate its import-time database
# as well as every per-test application; never touch a developer's family data.
_bootstrap = tempfile.TemporaryDirectory(prefix="go-coaching-api-import-")
with patch.dict(os.environ, {"GOCOACH_DB": str(Path(_bootstrap.name) / "bootstrap.sqlite3"),
                            "GOCOACH_ENV": "development", "GOCOACH_TOKEN": ""}):
    main = importlib.import_module("app.main")

from app.core import append_move, group_at, replay
from app.puzzles import PUZZLES
from app.settings import Settings
from app.sgf import parse_sgf


def basic_analysis(game, turn, level="3k", reveal=False):
    state = replay(game, turn)
    return {"engine": "heuristic", "engine_label": "基础规则教学", "verified": False,
            "summary": "先看自己的棋是否安全。", "intent": {"text": "需要进一步观察。", "evidence": [], "uncertainty": True},
            "questions": ["这块棋有几口气？"], "observations": ["请检查气数。"],
            "candidates": [], "root": None, "warnings": ["未使用 KataGo。"],
            "turn": turn, "next_player": state["next_player"]}


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="go-coaching-api-")
        self.addCleanup(self.directory.cleanup)
        self.settings = Settings(db_path=str(Path(self.directory.name) / "family.sqlite3"),
                                 token="test-family-token-0123456789abcdef", production=False, cors_origins=())
        self.app = main.create_app(self.settings)
        self.client = self.enterContext(TestClient(self.app))
        self.client.headers["Authorization"] = "Bearer " + self.settings.token
        self.enterContext(patch.object(main, "engine_status", return_value={"configured": False, "available": False,
                                                                         "name": "基础教学", "message": "未配置 KataGo。"}))
        self.enterContext(patch.object(main, "analyze_position", side_effect=basic_analysis))
        response = self.client.put("/api/v1/profile", json={"guardian_consent": True})
        self.assertEqual(response.status_code, 200, response.text)
        # Register last so a queued worker finishes before mocks and temp files
        # disappear. Every blocking analysis double is released in a finally.
        self.addCleanup(self.drain_reviews)

    def drain_reviews(self):
        try:
            self.app.state.review_executor.submit(lambda: None).result(timeout=5)
        except RuntimeError:
            pass  # TestClient's lifespan may already have closed the executor.

    def create_game(self, mode="teaching", **fields):
        response = self.client.post("/api/v1/games", json={"size": 9, "mode": mode, **fields})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def play(self, game, x, y):
        response = self.client.post(f"/api/v1/games/{game['id']}/moves", json={
            "color": game["state"]["next_player"], "x": x, "y": y, "expected_moves": len(game["moves"])})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def sample_game(self, mode="teaching", **fields):
        game = self.create_game(mode, **fields)
        for point in ((3, 3), (5, 5), (3, 4), (5, 4), (2, 3), (6, 5)):
            game = self.play(game, *point)
        return game

    def start_review(self, game, max_positions=12, scope="quick"):
        response = self.client.post(f"/api/v1/games/{game['id']}/review", json={"max_positions": max_positions, "scope": scope})
        self.assertEqual(response.status_code, 202, response.text)
        return response.json()

    def wait_job(self, job_id):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            response = self.client.get(f"/api/v1/jobs/{job_id}")
            self.assertEqual(response.status_code, 200, response.text)
            job = response.json()
            if job["status"] in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.01)
        self.fail("background review did not finish within five seconds")

    def test_authentication_protects_saved_data(self):
        self.create_game()
        for endpoint in ("profile", "games", "dashboard", "practice", "puzzles", "export"):
            response = self.client.get("/api/v1/" + endpoint, headers={"Authorization": "Bearer wrong"})
            self.assertEqual(response.status_code, 401, endpoint)
        health = self.client.get("/api/v1/health", headers={"Authorization": ""})
        self.assertEqual(health.status_code, 200)
        self.assertTrue(health.json()["auth_required"])
        self.assertNotIn(self.settings.token, health.text)
        self.assertEqual(self.client.get("/api/v1/games").headers["Cache-Control"], "no-store")

    def test_swagger_policy_exception_is_limited_to_development_documentation(self):
        docs = self.client.get("/docs")
        self.assertEqual(docs.status_code, 200)
        self.assertIn("https://cdn.jsdelivr.net", docs.headers["Content-Security-Policy"])
        self.assertIn("script-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'", docs.headers["Content-Security-Policy"])
        for endpoint in ("/", "/api/v1/health"):
            policy = self.client.get(endpoint).headers["Content-Security-Policy"]
            self.assertIn("script-src 'self';", policy)
            self.assertNotIn("https://cdn.jsdelivr.net", policy)

    def test_atari_observation_is_counted_as_liberty_practice(self):
        response = self.client.post("/api/v1/games/import", json={
            "sgf": "(;GM[1]FF[4]SZ[9]KM[7.5]RU[Chinese]AB[ee]AW[de][ed][fe]PL[B];B[])",
            "mode": "teaching", "player_color": "B"})
        self.assertEqual(response.status_code, 201, response.text)
        job = self.wait_job(self.start_review(response.json())["id"])
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["report"]["tags"], [{"name": "数气与安全", "count": 1}])
        self.assertIn("你的 E5", job["report"]["items"][0]["detail"])

    def test_parent_consent_is_required_for_every_new_record(self):
        game = self.play(self.create_game(), 3, 3)
        self.client.put("/api/v1/profile", json={"guardian_consent": False})
        requests = [
            ("/games", {}),
            (f"/games/{game['id']}/moves", {"color": "W", "x": 5, "y": 5, "expected_moves": 1}),
            (f"/games/{game['id']}/undo", {"expected_moves": 1}),
            (f"/games/{game['id']}/finish", {}),
            (f"/games/{game['id']}/ai-move", {"expected_moves": 1}),
            (f"/games/{game['id']}/fork", {"turn": 1}),
            (f"/games/{game['id']}/review", {}),
            ("/practice", {"game_id": game["id"], "turn": 1}),
            ("/puzzles/capture-one/attempt", {"x": 4, "y": 5}),
        ]
        for endpoint, body in requests:
            response = self.client.post("/api/v1" + endpoint, json=body)
            self.assertEqual(response.status_code, 403, (endpoint, response.text))
        # Withdrawal does not prevent the owner from exporting or deleting.
        self.assertEqual(self.client.get("/api/v1/export").status_code, 200)
        self.assertEqual(self.client.delete(f"/api/v1/games/{game['id']}").status_code, 200)

    def test_active_record_mode_never_calls_analysis_or_reveals_candidates(self):
        game = self.sample_game("record")
        with patch.object(main, "analyze_position", side_effect=AssertionError("engine must not run")) as analyzer:
            response = self.client.post(f"/api/v1/games/{game['id']}/analysis", json={"turn": 3, "reveal": True})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["engine"], "record_only")
            self.assertEqual(response.json()["candidates"], [])
            self.assertIsNone(response.json()["root"])
            self.assertIsNone(response.json()["intent"])
            for endpoint, body in (("review", {}), ("fork", {"turn": 3}),
                                   ("variation", {"turn": 3, "coordinates": ["A1"]}),
                                   ("ai-move", {"expected_moves": 6})):
                response = self.client.post(f"/api/v1/games/{game['id']}/{endpoint}", json=body)
                self.assertEqual(response.status_code, 409, (endpoint, response.text))
            response = self.client.post("/api/v1/practice", json={"game_id": game["id"], "turn": 3})
            self.assertEqual(response.status_code, 409)
            analyzer.assert_not_called()
        self.client.post(f"/api/v1/games/{game['id']}/finish", json={"result": "W+R"})
        response = self.client.post(f"/api/v1/games/{game['id']}/analysis", json={"turn": 3})
        self.assertEqual(response.json()["engine"], "heuristic")

    def test_original_sgf_is_kept_verbatim_and_mainline_export_is_valid(self):
        original = " \n(;GM[1]FF[4]CA[UTF-8]SZ[9]RU[Chinese]KM[7.5]C[家长注释\\]];B[dd](;W[ff])(;W[gg]))\n\t"
        response = self.client.post("/api/v1/games/import", json={"sgf": original})
        self.assertEqual(response.status_code, 201, response.text)
        game = response.json()
        self.assertEqual(len(game["moves"]), 2)
        self.assertNotIn("original_sgf", game)
        self.assertTrue(game["has_original_sgf"])
        exported_original = self.client.get(f"/api/v1/games/{game['id']}/sgf?original=true")
        self.assertEqual(exported_original.text, original)
        generated = self.client.get(f"/api/v1/games/{game['id']}/sgf").text
        self.assertEqual(parse_sgf(generated)["moves"], game["moves"])
        self.assertEqual(self.client.get("/api/v1/export").json()["games"][0]["original_sgf"], original)

    def test_invalid_moves_do_not_mutate_and_stale_revision_is_rejected(self):
        game = self.play(self.create_game(), 3, 3)
        path = f"/api/v1/games/{game['id']}/moves"
        duplicate = self.client.post(path, json={"color": "W", "x": 3, "y": 3, "expected_moves": 1})
        self.assertEqual(duplicate.status_code, 400)
        stale = self.client.post(path, json={"color": "W", "x": 5, "y": 5, "expected_moves": 0})
        self.assertEqual(stale.status_code, 409)
        boolean_coordinate = self.client.post(path, json={"color": "W", "x": True, "y": 5, "expected_moves": 1})
        self.assertEqual(boolean_coordinate.status_code, 422)
        self.assertEqual(len(self.client.get(f"/api/v1/games/{game['id']}").json()["moves"]), 1)
        self.client.post(f"/api/v1/games/{game['id']}/finish", json={"result": "B+3.5"})
        closed = self.client.post(path, json={"color": "W", "x": 5, "y": 5, "expected_moves": 1})
        self.assertEqual(closed.status_code, 409)

    def test_variation_does_not_change_saved_moves(self):
        game = self.play(self.create_game(), 3, 3)
        response = self.client.post(f"/api/v1/games/{game['id']}/variation", json={"turn": 1, "coordinates": ["D5", "E5"]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(len(response.json()["states"]), 3)
        self.assertEqual(self.client.get(f"/api/v1/games/{game['id']}").json()["moves"], game["moves"])

    def test_fork_preserves_handicap_and_starts_an_independent_teaching_game(self):
        original = "(;GM[1]FF[4]SZ[9]RU[Chinese]KM[0.5]HA[2]AB[cc][gg]PL[W];W[ee];B[dd])"
        game = self.client.post("/api/v1/games/import", json={"sgf": original}).json()
        response = self.client.post(f"/api/v1/games/{game['id']}/fork", json={"turn": 1})
        self.assertEqual(response.status_code, 201, response.text)
        branch = response.json()
        self.assertEqual(branch["handicap"], 2)
        self.assertEqual(branch["mode"], "teaching")
        self.assertEqual(branch["status"], "active")
        self.assertEqual(branch["state"]["next_player"], "B")
        self.assertEqual(parse_sgf(self.client.get(f"/api/v1/games/{branch['id']}/sgf").text)["handicap"], 2)

    def test_heuristic_review_has_explicit_coverage_and_no_fake_score(self):
        game = self.sample_game()
        job = self.wait_job(self.start_review(game, max_positions=2)["id"])
        self.assertEqual(job["status"], "done", job)
        report = job["report"]
        self.assertEqual(report["engine"], "heuristic")
        self.assertEqual(report["coverage"]["analyzed"], 2)
        self.assertEqual(report["coverage"]["total_player_moves"], 3)
        self.assertFalse(report["coverage"]["complete"])
        for item in report["items"]:
            self.assertIsNone(item["loss"])
            self.assertIsNone(item["raw_score_change"])
            self.assertIsNone(item["analysis"]["root"])
        stored = self.client.get(f"/api/v1/games/{game['id']}").json()
        self.assertEqual(stored["review"], report)

    def test_review_score_loss_uses_player_color_and_finite_roots(self):
        game = self.sample_game(player_color="W")

        def numeric(game, turn, level="3k", reveal=False):
            result = basic_analysis(game, turn, level, reveal)
            # Black lead increases by 2 when White plays: White loses 2 points.
            result.update(engine="katago", verified=True, root={"score_lead_black": float(turn * 2), "winrate_black": 0.5, "visits": 100})
            return result

        with patch.object(main, "analyze_position", side_effect=numeric):
            job = self.wait_job(self.start_review(game)["id"])
        self.assertEqual(job["report"]["engine"], "katago")
        self.assertTrue(all(item["loss"] == 2.0 for item in job["report"]["items"]))

    def test_full_review_covers_all_own_moves_beyond_quick_limit(self):
        sgf = "(;GM[1]FF[4]SZ[9]RU[Chinese]KM[7.5]" + ";B[];W[]" * 32 + ")"
        response = self.client.post("/api/v1/games/import", json={"sgf": sgf})
        self.assertEqual(response.status_code, 201, response.text)
        game = response.json()
        with patch.object(main, "analyze_position", side_effect=basic_analysis) as analyzer:
            job = self.wait_job(self.start_review(game, max_positions=1, scope="full")["id"])
        self.assertEqual(job["status"], "done", job)
        self.assertEqual(job["scope"], "full")
        self.assertEqual(job["progress"], 32)
        self.assertEqual(job["total"], 32)
        self.assertEqual(job["report"]["coverage"], {"scope": "full", "analyzed": 32,
                         "total_player_moves": 32, "complete": True,
                         "description": "分析己方 32/32 手。已覆盖全部己方着法。"})
        self.assertEqual({item["turn"] for item in job["report"]["items"]}, set(range(1, 64, 2)))
        self.assertEqual(analyzer.call_count, 32)

    def test_cancel_running_review_stops_before_next_position_and_can_restart(self):
        game = self.sample_game()
        entered, release = threading.Event(), threading.Event()

        def blocked(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            result = basic_analysis(*args, **kwargs)
            result.update(engine="katago", verified=True, root={"score_lead_black": 0.0})
            return result

        with patch.object(main, "analyze_position", side_effect=blocked) as analyzer:
            job = self.start_review(game, scope="full")
            try:
                self.assertTrue(entered.wait(2))
                response = self.client.post(f"/api/v1/jobs/{job['id']}/cancel")
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["status"], "cancelled")
                repeated = self.client.post(f"/api/v1/jobs/{job['id']}/cancel", json={})
                self.assertEqual(repeated.status_code, 200)
                self.assertEqual(repeated.json()["status"], "cancelled")
            finally:
                release.set()
            self.drain_reviews()
        self.assertEqual(analyzer.call_count, 1)
        self.assertEqual(self.wait_job(job["id"])["status"], "cancelled")
        self.assertIsNone(self.client.get(f"/api/v1/games/{game['id']}").json()["review"])
        restarted = self.start_review(game)
        self.assertNotEqual(restarted["id"], job["id"])
        self.assertEqual(self.wait_job(restarted["id"])["status"], "done")
        self.assertEqual(self.client.post(f"/api/v1/jobs/{restarted['id']}/cancel").status_code, 409)

    def test_cancel_queued_review_never_submits_any_position(self):
        first, queued = self.sample_game(), self.sample_game()
        entered, release = threading.Event(), threading.Event()
        analyzed_games = []

        def blocked(game, *args, **kwargs):
            analyzed_games.append(game["id"])
            entered.set()
            self.assertTrue(release.wait(5))
            return basic_analysis(game, *args, **kwargs)

        with patch.object(main, "analyze_position", side_effect=blocked):
            first_job = self.start_review(first)
            try:
                self.assertTrue(entered.wait(2))
                queued_job = self.start_review(queued)
                response = self.client.post(f"/api/v1/jobs/{queued_job['id']}/cancel")
                self.assertEqual(response.status_code, 200, response.text)
            finally:
                release.set()
            self.drain_reviews()
        self.assertEqual(self.wait_job(first_job["id"])["status"], "done")
        self.assertEqual(self.wait_job(queued_job["id"])["status"], "cancelled")
        self.assertEqual(set(analyzed_games), {first["id"]})
        self.assertIsNone(self.client.get(f"/api/v1/games/{queued['id']}").json()["review"])

    def test_missing_engine_cannot_make_ai_move(self):
        game = self.create_game()
        response = self.client.post(f"/api/v1/games/{game['id']}/ai-move", json={"expected_moves": 0})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.client.get(f"/api/v1/games/{game['id']}").json()["moves"], [])

    def test_delete_game_while_review_is_running_never_restores_it(self):
        game = self.sample_game()
        self.client.post("/api/v1/practice", json={"game_id": game["id"], "turn": 3})
        entered, release = threading.Event(), threading.Event()

        def blocked(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return basic_analysis(*args, **kwargs)

        with patch.object(main, "analyze_position", side_effect=blocked):
            job = self.start_review(game)
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(self.client.delete(f"/api/v1/games/{game['id']}").status_code, 200)
            finally:
                release.set()
            self.drain_reviews()
        self.assertEqual(self.client.get(f"/api/v1/games/{game['id']}").status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/jobs/{job['id']}").status_code, 404)
        self.assertEqual(self.client.get("/api/v1/practice").json()["items"], [])
        with self.app.state.store.connect() as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 0)

    def test_delete_all_while_review_is_running_leaves_no_private_records(self):
        game = self.sample_game()
        entered, release = threading.Event(), threading.Event()

        def blocked(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return basic_analysis(*args, **kwargs)

        with patch.object(main, "analyze_position", side_effect=blocked):
            job = self.start_review(game)
            try:
                self.assertTrue(entered.wait(2))
                response = self.client.request("DELETE", "/api/v1/data", json={"confirm": "DELETE"})
                self.assertEqual(response.status_code, 200)
            finally:
                release.set()
            self.drain_reviews()
        self.assertEqual(self.client.get(f"/api/v1/jobs/{job['id']}").status_code, 404)
        self.assertEqual(self.client.get("/api/v1/games").json()["items"], [])
        self.assertFalse(self.client.get("/api/v1/profile").json()["guardian_consent"])

    def test_same_timestamp_edit_invalidates_background_review(self):
        stamp = "2026-12-16T00:00:00.000+00:00"
        entered, release = threading.Event(), threading.Event()

        def blocked(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return basic_analysis(*args, **kwargs)

        with patch.object(main, "now", return_value=stamp):
            game = self.sample_game()
            with patch.object(main, "analyze_position", side_effect=blocked):
                job = self.start_review(game)
                try:
                    self.assertTrue(entered.wait(2))
                    self.play(game, 1, 1)
                finally:
                    release.set()
                completed = self.wait_job(job["id"])
        self.assertEqual(completed["status"], "failed", completed)
        self.assertIsNone(self.client.get(f"/api/v1/games/{game['id']}").json()["review"])

    def test_same_length_undo_replay_invalidates_analyzed_ai_move(self):
        game = self.play(self.create_game(), 3, 3)
        entered, release = threading.Event(), threading.Event()

        def blocked(position, turn, level="3k", reveal=False):
            entered.set()
            self.assertTrue(release.wait(5))
            result = basic_analysis(position, turn, level, reveal)
            result.update(engine="katago", verified=True,
                          candidates=[{"move": {"color": "W", "x": 5, "y": 5}}])
            return result

        with patch.object(main, "analyze_position", side_effect=blocked), ThreadPoolExecutor(max_workers=1) as callers:
            pending = callers.submit(self.client.post, f"/api/v1/games/{game['id']}/ai-move", json={"expected_moves": 1})
            try:
                self.assertTrue(entered.wait(2))
                undone = self.client.post(f"/api/v1/games/{game['id']}/undo", json={"expected_moves": 1}).json()
                self.play(undone, 2, 2)
            finally:
                release.set()
            response = pending.result(timeout=3)
        self.assertEqual(response.status_code, 409, response.text)
        current = self.client.get(f"/api/v1/games/{game['id']}").json()
        self.assertEqual(current["moves"], [{"color": "B", "x": 2, "y": 2}])

    def test_consent_withdrawn_during_review_prevents_saving_report(self):
        game = self.sample_game()
        entered, release = threading.Event(), threading.Event()

        def blocked(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return basic_analysis(*args, **kwargs)

        with patch.object(main, "analyze_position", side_effect=blocked):
            job = self.start_review(game, max_positions=1)
            try:
                self.assertTrue(entered.wait(2))
                self.client.put("/api/v1/profile", json={"guardian_consent": False})
            finally:
                release.set()
            completed = self.wait_job(job["id"])
        self.assertEqual(completed["status"], "failed", completed)
        self.assertIsNone(self.client.get(f"/api/v1/games/{game['id']}").json()["review"])

    def test_puzzle_answers_are_hidden_until_a_real_attempt(self):
        listing = self.client.get("/api/v1/puzzles").json()["items"]
        for item in listing:
            self.assertNotIn("solutions", item)
            self.assertNotIn("hint", item)
            self.assertNotIn("explanation", item)
        response = self.client.post("/api/v1/puzzles/capture-one/attempt", json={"x": 0, "y": 0})
        self.assertFalse(response.json()["correct"])
        self.assertIsNone(response.json()["solution"])
        response = self.client.post("/api/v1/puzzles/capture-one/attempt", json={"x": 4, "y": 5})
        self.assertTrue(response.json()["correct"])
        self.assertEqual(response.json()["solution"], [[4, 5]])

    def test_practice_is_idempotent_and_removed_with_its_game(self):
        game = self.sample_game()
        payload = {"game_id": game["id"], "turn": 3}
        first = self.client.post("/api/v1/practice", json=payload).json()
        second = self.client.post("/api/v1/practice", json=payload).json()
        self.assertEqual(first["id"], second["id"])
        self.client.delete(f"/api/v1/games/{game['id']}")
        self.assertEqual(self.client.get("/api/v1/practice").json()["items"], [])
        self.assertEqual(self.client.post("/api/v1/practice", json=payload).status_code, 404)

    def test_production_settings_require_a_real_access_key(self):
        for token in ("", "short", " " * 40):
            with self.assertRaises(RuntimeError):
                Settings(self.settings.db_path, token, True, ())
        with self.assertRaises(RuntimeError):
            Settings(self.settings.db_path, self.settings.token, True, ("*",))

    def test_streamed_body_limit_is_enforced(self):
        config = Settings(str(Path(self.directory.name) / "tiny.sqlite3"), "", False, (), max_body_bytes=128)
        with TestClient(main.create_app(config)) as client:
            response = client.post("/api/v1/games/import", content=(b"x" * 70 for _ in range(3)), headers={"content-type": "application/json"})
            self.assertEqual(response.status_code, 413, response.text)


class PuzzleCorrectnessTests(unittest.TestCase):
    def test_all_original_exercises_satisfy_their_stated_local_goal(self):
        for item in PUZZLES:
            with self.subTest(puzzle=item["id"]):
                game = {"size": item["size"], "rules": "chinese", "komi": 7.5,
                        "initial_stones": deepcopy(item["initial_stones"]), "initial_player": item["to_play"], "moves": []}
                before = replay(game)
                x, y = item["solutions"][0]
                after = replay(append_move(game, {"color": item["to_play"], "x": x, "y": y}))
                if "capture" in item["id"]:
                    expected = 2 if item["id"] == "capture-chain" else 1
                    self.assertEqual(after["captures"][item["to_play"]], expected)
                elif item["id"] == "escape-atari":
                    self.assertEqual(len(group_at(before["board"], 4, 4)[1]), 1)
                    self.assertEqual(len(group_at(after["board"], 4, 4)[1]), 3)
                elif item["id"] == "connect-groups":
                    self.assertEqual(len(group_at(after["board"], 3, 4)[0]), 3)
                    self.assertIn((5, 4), group_at(after["board"], 3, 4)[0])
                elif item["id"] == "connect-to-safety":
                    group, liberties = group_at(after["board"], 4, 4)
                    self.assertIn((4, 6), group)
                    self.assertIn((5, 6), group)
                    self.assertGreater(len(liberties), 1)


if __name__ == "__main__":
    unittest.main()
