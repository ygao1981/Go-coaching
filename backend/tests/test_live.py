"""Behaviour tests for fixed-colour, factual, progressive live teaching."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

from app.core import append_move, replay
from app.live import coach_position, position_key


def fixture(stones=(), player="B", first="B", moves=()):
    return {"id": "live-test", "size": 9, "komi": 7.5, "rules": "chinese",
            "player_color": player, "initial_player": first,
            "initial_stones": [{"color": c, "x": x, "y": y} for c, x, y in stones],
            "moves": [{"color": c, "x": x, "y": y} for c, x, y in moves]}


class LiveTeachingTests(unittest.TestCase):
    def test_black_child_pass_does_not_propose_white_capture_as_own_move(self):
        game = fixture([("B",4,4),("W",3,4),("W",4,3),("W",5,4)], moves=[("B",None,None)])
        with patch("app.live.analyze_position") as engine:
            result = coach_position(game, stage="options", deep=True)
        self.assertEqual(result["event"], "child_move")
        self.assertEqual(result["child_color"], "B")
        self.assertEqual(result["next_player"], "W")
        self.assertEqual(result["candidates"], [])
        self.assertIn("你的 E5", result["question"])
        self.assertIn("等对手", result["summary"])
        engine.assert_not_called()

    def test_white_child_receives_white_response_after_black_attack(self):
        game = fixture([("W",4,4),("B",3,4),("B",4,3)], player="W", first="B", moves=[("B",5,4)])
        result = coach_position(game, stage="options")
        self.assertEqual(result["event"], "opponent_move")
        self.assertEqual(result["child_color"], "W")
        self.assertTrue(result["candidates"])
        self.assertTrue(all(c["move"]["color"] == "W" for c in result["candidates"]))
        self.assertIn("只剩 1 口气", result["summary"])
        self.assertTrue(any("从 2 气减到 1 气" in x for x in result["intent"]["evidence"]))
        for c in result["candidates"]:
            append_move(game, c["move"])

    def test_question_stage_hides_options_and_never_waits_for_engine(self):
        game = fixture(moves=[("B",2,2)], player="W")
        with patch("app.live.analyze_position") as engine:
            result = coach_position(game)
        engine.assert_not_called()
        self.assertEqual(result["candidates"], [])
        self.assertFalse(result["verified"])
        self.assertIsNone(result["root"])
        self.assertIn("可能", result["intent"]["text"])
        self.assertTrue(result["speech_text"])

    def test_local_options_do_not_pad_with_unanswered_atari(self):
        game = fixture([("B",4,4),("W",3,4),("W",4,3)], first="W", moves=[("W",5,4)])
        question = coach_position(game)
        self.assertIn("叫吃", question["speech_text"])
        options = coach_position(game, stage="options")
        self.assertEqual([c["coordinate"] for c in options["candidates"]], ["E4"])
        self.assertIn("先看这个办法", options["speech_text"])

    def test_opponent_capture_is_reported_as_child_stones_lost(self):
        game = fixture([("B",4,4),("W",3,4),("W",4,3),("W",5,4)], first="W", moves=[("W",4,5)])
        result = coach_position(game)
        self.assertTrue(any("提走了 1 颗你的棋子" in f["text"] for f in result["facts"]))
        self.assertFalse(any("你这手提走" in f["text"] for f in result["facts"]))

    def test_child_connection_is_grounded_and_does_not_claim_safety(self):
        game = fixture([("B",2,2),("B",4,2)], moves=[("B",3,2)])
        result = coach_position(game)
        self.assertTrue(any(f["kind"] == "connect" and "2 块棋" in f["text"] for f in result["facts"]))
        self.assertNotIn("已经安全", result["speech_text"])
        self.assertEqual(result["candidates"], [])

    def test_diagonal_stones_already_connected_are_not_called_a_cut(self):
        game = fixture([("B",2,2),("B",3,2),("B",3,3)], player="W", moves=[("B",2,3)])
        result = coach_position(game)
        self.assertNotIn("斜邻还没有直接连成", result["intent"]["text"])
        self.assertIn("延伸原有棋块", result["intent"]["text"])
        self.assertTrue(any("4 颗子" in f["text"] for f in result["facts"]))

    def test_local_candidate_source_stays_explicit_when_engine_has_no_moves(self):
        game = fixture(moves=[("B",2,2)], player="W")
        fake = {"engine":"katago","engine_label":"KataGo","verified":True,"root":None,"warnings":[],"candidates":[]}
        with patch("app.live.analyze_position", return_value=fake):
            result = coach_position(game, stage="options", deep=True)
        self.assertEqual(result["candidate_source"], "local")
        self.assertIn("局部示例", result["engine_label"])
        local = coach_position(game, stage="options")
        self.assertEqual(local["candidate_source"], "local")

    def test_real_liberty_sets_are_returned_without_declaring_race_winner(self):
        game = fixture([("B",3,3),("W",4,3)], player="B", first="B")
        result = coach_position(game)
        race = result["race"]
        self.assertIsNotNone(race)
        self.assertEqual(race["child"]["liberty_count"], 3)
        self.assertEqual(race["opponent"]["liberty_count"], 3)
        self.assertEqual(race["shared_count"], 0)
        self.assertNotIn("winner", race)
        self.assertIn("不等于完整对杀结果", race["notice"])

    def test_hint_voice_gives_one_step_of_reasoning(self):
        game = fixture([("B",4,4),("W",3,4),("W",4,3)], first="W", moves=[("W",5,4)])
        result = coach_position(game, stage="hint")
        self.assertIn("E4", result["speech_text"])
        self.assertIn("不一定能安全", result["speech_text"])
        self.assertEqual(result["candidates"], [])

    def test_engine_candidates_are_validated_and_use_child_colour(self):
        game = fixture(moves=[("B",2,2)], player="W")
        fake = {"engine": "katago", "engine_label": "KataGo", "verified": True,
                "root": {"score_lead_black": 1.5, "winrate_black": .6, "visits": 80}, "warnings": [],
                "candidates": [{"move":{"color":"W","x":6,"y":6},"coordinate":"G3","reason":"", "pv":["G3","D6"]},
                               {"move":{"color":"B","x":4,"y":4},"coordinate":"E5","reason":"", "pv":[]},
                               {"move":{"color":"W","x":2,"y":2},"coordinate":"C7","reason":"", "pv":[]}]}
        with patch("app.live.analyze_position", return_value=fake):
            result = coach_position(game, stage="options", deep=True)
        self.assertEqual(len(result["candidates"]), 1)
        self.assertEqual(result["candidates"][0]["coordinate"], "G3")
        self.assertEqual(result["root"], fake["root"])
        self.assertNotIn("胜率", result["speech_text"])
        self.assertNotIn("C7", result["speech_text"])

    def test_deep_question_keeps_coordinates_hidden(self):
        game = fixture(moves=[("B",0,0)], player="W")
        fake = {"engine":"katago","engine_label":"KataGo","verified":True,"root":None,"warnings":[],
                "candidates":[{"move":{"color":"W","x":7,"y":7},"coordinate":"H2","pv":[],"reason":""}]}
        with patch("app.live.analyze_position", return_value=fake):
            result = coach_position(game, deep=True)
        self.assertEqual(result["candidates"], [])
        self.assertIn("不跟着应", result["question"])
        self.assertNotIn("H2", result["speech_text"])

    def test_position_identity_detects_same_length_changes(self):
        a = fixture(moves=[("B",2,2)])
        b = fixture(moves=[("B",3,3)])
        self.assertNotEqual(position_key(a,1), position_key(b,1))
        b["moves"] = deepcopy(a["moves"])
        b["player_color"] = "W"
        self.assertNotEqual(position_key(a,1), position_key(b,1))
        b["player_color"] = "B"
        b["title"] = "unrelated metadata"
        self.assertEqual(position_key(a,1), position_key(b,1))

    def test_no_input_mutation_and_json_is_serializable(self):
        game = fixture([("B",4,4),("W",3,4),("W",4,3)], first="W", moves=[("W",5,4)])
        original = deepcopy(game)
        result = coach_position(game, stage="options")
        self.assertEqual(game, original)
        json.dumps(result, allow_nan=False)

    def test_historical_turn_uses_that_turn_and_not_latest(self):
        game = fixture(moves=[("B",2,2),("W",6,6)])
        result = coach_position(game, 1, stage="options")
        self.assertEqual(result["event"], "child_move")
        self.assertEqual(result["candidates"], [])
        self.assertEqual(result["turn"], 1)


if __name__ == "__main__":
    unittest.main()
