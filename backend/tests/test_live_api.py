"""HTTP integration tests for live tutoring and persistent generated practice."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import test_api as helpers
from app.settings import Settings
from app.training import solve_exercise

main = helpers.main


class LiveApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="go-coach-live-api-")
        self.addCleanup(self.directory.cleanup)
        self.settings = Settings(str(Path(self.directory.name) / "family.sqlite3"), "", False, ())
        self.app = main.create_app(self.settings)
        self.client = self.enterContext(TestClient(self.app))
        self.client.put("/api/v1/profile", json={"guardian_consent": True})

    def game(self, color="B"):
        result = self.client.post("/api/v1/games", json={"size": 9, "player_color": color})
        self.assertEqual(result.status_code, 201)
        return result.json()

    def play(self, game, x, y):
        result = self.client.post(f"/api/v1/games/{game['id']}/moves", json={
            "color": game["state"]["next_player"], "x": x, "y": y,
            "expected_moves": len(game["moves"]), "expected_position_key": game["position_key"]})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_real_time_turns_keep_fixed_white_child_colour(self):
        game = self.play(self.game("W"), 2, 2)
        response = self.client.post(f"/api/v1/games/{game['id']}/coach", json={
            "turn": 1, "stage": "question", "expected_position_key": game["position_key"]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["event"], "opponent_move")
        self.assertEqual(response.json()["position_key"], game["position_key"])
        game = self.play(game, 6, 6)
        response = self.client.post(f"/api/v1/games/{game['id']}/coach", json={"turn":2,"stage":"options"})
        self.assertEqual(response.json()["event"], "child_move")
        self.assertEqual(response.json()["child_color"], "W")
        self.assertEqual(response.json()["candidates"], [])

    def test_position_key_rejects_same_length_replaced_move(self):
        game = self.play(self.game(), 2, 2)
        old_key = game["position_key"]
        undone = self.client.post(f"/api/v1/games/{game['id']}/undo", json={
            "expected_moves": 1, "expected_position_key": old_key}).json()
        current = self.play(undone, 3, 3)
        self.assertNotEqual(old_key, current["position_key"])
        for endpoint, payload in [
            ("coach", {"turn":1,"expected_position_key":old_key}),
            ("moves", {"color":"W","x":6,"y":6,"expected_moves":1,"expected_position_key":old_key}),
            ("undo", {"expected_moves":1,"expected_position_key":old_key})]:
            response = self.client.post(f"/api/v1/games/{game['id']}/{endpoint}", json=payload)
            self.assertEqual(response.status_code, 409, (endpoint, response.text))

    def test_late_coach_result_cannot_be_returned_for_replaced_board(self):
        game = self.play(self.game("W"), 2, 2)
        entered, release = threading.Event(), threading.Event()
        actual = main.coach_position

        def delayed(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return actual(*args, **kwargs)

        with patch.object(main, "coach_position", side_effect=delayed), ThreadPoolExecutor(max_workers=1) as caller:
            future = caller.submit(self.client.post, f"/api/v1/games/{game['id']}/coach", json={"turn":1})
            try:
                self.assertTrue(entered.wait(2))
                undone = self.client.post(f"/api/v1/games/{game['id']}/undo", json={"expected_moves":1}).json()
                self.play(undone, 4, 4)
            finally:
                release.set()
            self.assertEqual(future.result(timeout=3).status_code, 409)

    def test_reading_old_turn_returns_matching_position_identity(self):
        game = self.play(self.game(), 2, 2)
        first_key = game["position_key"]
        game = self.play(game, 6, 6)
        old = self.client.get(f"/api/v1/games/{game['id']}?turn=1").json()
        self.assertEqual(old["position_key"], first_key)
        response = self.client.post(f"/api/v1/games/{game['id']}/coach", json={"turn":1,"expected_position_key":first_key})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["event"], "child_move")

    def test_microphone_is_only_same_origin_and_does_not_require_api_permission(self):
        policy = self.client.get("/").headers["Permissions-Policy"]
        self.assertIn("microphone=(self)", policy)
        self.assertIn("camera=()", policy)
        game = self.game()
        self.assertEqual(self.client.post(f"/api/v1/games/{game['id']}/coach", json={"turn":0}).status_code, 200)

    def create_training(self):
        response = self.client.post("/api/v1/training/sessions", json={"topic":"semeai","level":1,"seed":6})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_training_is_persistent_hidden_and_in_family_export(self):
        session = self.create_training()
        self.assertIn("restriction", session)
        self.assertTrue(session["allowed_points"])
        for field in ("solutions", "solution_tree", "proof", "winning_moves", "_solver"):
            self.assertNotIn(field, session)
        read = self.client.get(f"/api/v1/training/sessions/{session['id']}").json()
        self.assertEqual(read, session)
        with TestClient(main.create_app(self.settings)) as second:
            self.assertEqual(second.get(f"/api/v1/training/sessions/{session['id']}").json()["problem_key"], session["problem_key"])
        exported = self.client.get("/api/v1/export").json()
        self.assertEqual(exported["version"], 2)
        self.assertEqual(exported["training"][0]["id"], session["id"])

    def test_training_attempt_and_reset_reject_stale_revision(self):
        session = self.create_training()
        first = None
        for point in session["allowed_points"]:
            first = self.client.post(f"/api/v1/training/sessions/{session['id']}/attempt", json={**point,"expected_revision":0})
            if first.status_code == 200:
                break
            self.assertEqual(first.status_code, 400, first.text)
        self.assertEqual(first.status_code, 200, first.text)
        updated = first.json()
        self.assertEqual(updated["revision"], 1)
        self.assertEqual(updated["progress"]["attempts"], 1)
        self.assertIn(updated["status"], ("active","success","failed","unresolved"))
        self.assertIn("message", updated["feedback"])
        stale = self.client.post(f"/api/v1/training/sessions/{session['id']}/reset", json={"expected_revision":0})
        self.assertEqual(stale.status_code, 409)
        reset = self.client.post(f"/api/v1/training/sessions/{session['id']}/reset", json={"expected_revision":1})
        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertEqual(reset.json()["problem_key"], session["problem_key"])
        self.assertEqual(reset.json()["board"], session["board"])
        self.assertEqual(reset.json()["progress"]["attempts"], 1)
        self.assertEqual(reset.json()["progress"]["resets"], 1)

    def test_training_repeat_completion_counts_attempts_but_not_new_structure(self):
        session = self.create_training()
        initial_board, problem_key = session["board"], session["problem_key"]
        endpoint = f"/api/v1/training/sessions/{session['id']}"

        for completion_count in (1, 2):
            for _ in range(30):
                if session["status"] != "active":
                    break
                # The test may inspect the private solver state. The browser
                # receives only the public session and submits actual moves.
                with self.app.state.store.connect() as con:
                    stored = con.execute("SELECT data FROM training_sessions WHERE id=?", (session["id"],)).fetchone()
                recommendation = solve_exercise(json.loads(stored["data"]))
                self.assertEqual(recommendation["outcome"], "win")
                move = recommendation["move"]
                revision = session["revision"]
                response = self.client.post(endpoint + "/attempt", json={
                    "x": move["x"], "y": move["y"], "expected_revision": revision})
                self.assertEqual(response.status_code, 200, response.text)
                session = response.json()
                self.assertEqual(session["revision"], revision + 1)
                for private_field in ("_proof", "game", "initial_game", "solution_tree", "winning_moves"):
                    self.assertNotIn(private_field, session)

            self.assertEqual(session["status"], "success")
            self.assertEqual(session["progress"]["completions"], completion_count)
            self.assertEqual(session["problem_key"], problem_key)
            stats = self.client.get("/api/v1/dashboard").json()["training"]
            self.assertEqual(stats["completed"], completion_count)
            self.assertEqual(stats["completed_sessions"], 1)
            self.assertEqual(stats["unique_completed"], 1)
            self.assertEqual(stats["by_topic"], {"semeai": completion_count})
            self.assertEqual(stats["attempts"], session["progress"]["attempts"])

            if completion_count == 1:
                attempts = session["progress"]["attempts"]
                response = self.client.post(endpoint + "/reset", json={"expected_revision": session["revision"]})
                self.assertEqual(response.status_code, 200, response.text)
                session = response.json()
                self.assertEqual(session["status"], "active")
                self.assertEqual(session["problem_key"], problem_key)
                self.assertEqual(session["board"], initial_board)
                self.assertEqual(session["moves"], [])
                self.assertIsNone(session["feedback"])
                self.assertEqual(session["progress"], {"attempts": attempts, "resets": 1, "completions": 1})
                reset_stats = self.client.get("/api/v1/dashboard").json()["training"]
                self.assertEqual(reset_stats["completed"], 1)
                self.assertEqual(reset_stats["unique_completed"], 1)

    def test_training_consent_and_delete_all_cover_new_records(self):
        session = self.create_training()
        self.client.put("/api/v1/profile", json={"guardian_consent":False})
        self.assertEqual(self.client.post("/api/v1/training/sessions", json={}).status_code, 403)
        self.assertEqual(self.client.post(f"/api/v1/training/sessions/{session['id']}/reset", json={"expected_revision":0}).status_code, 403)
        deleted = self.client.request("DELETE", "/api/v1/data", json={"confirm":"DELETE"})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get("/api/v1/training/sessions").json()["items"], [])
        self.assertEqual(self.client.get(f"/api/v1/training/sessions/{session['id']}").status_code, 404)

    def test_training_validates_topic_level_and_coordinates(self):
        for body in ({"topic":"imaginary"},{"level":0},{"level":True},{"level":4},{"seed":-1}):
            self.assertEqual(self.client.post("/api/v1/training/sessions", json=body).status_code, 422)
        session = self.create_training()
        response = self.client.post(f"/api/v1/training/sessions/{session['id']}/attempt", json={"x":19,"y":0,"expected_revision":0})
        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
