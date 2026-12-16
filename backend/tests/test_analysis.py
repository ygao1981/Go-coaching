import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from app.analysis import (EngineUnavailable, _KataGoClient, _Settings, _kata_rules,
                          _local_teaching, _normalize_result, _query_payload,
                          analyze_position, engine_status)
from app.core import append_move


def new_game(**updates):
    return {"size": 9, "komi": 7.5, "rules": "chinese", "initial_stones": [], "initial_player": "B", "moves": [], "mode": "teaching", "status": "active", **updates}


def stone(color, x, y):
    return {"color": color, "x": x, "y": y}


def raw_result(color="B"):
    return {"id": "example", "turnNumber": 0, "isDuringSearch": False,
            "rootInfo": {"currentPlayer": color, "scoreLead": 2.5, "winrate": 0.63, "visits": 100},
            "moveInfos": [
                {"move": "F5", "order": 1, "scoreLead": 20.0, "winrate": 0.99, "visits": 1, "pv": ["F5", "C3"]},
                {"move": "C3", "order": 0, "scoreLead": 2.5, "winrate": 0.63, "visits": 99, "pv": ["C3", "F5"]},
            ]}


FAKE_ENGINE = r'''
import json, sys, time
mode = sys.argv[1]
for line in sys.stdin:
    query = json.loads(line)
    if mode == 'timeout':
        time.sleep(5)
        continue
    if mode == 'error':
        print(json.dumps({'id':query['id'],'error':'model error /private/server/path'}), flush=True)
        continue
    if mode == 'warning':
        print(json.dumps({'id':query['id'],'warning':'rules were changed','field':'rules'}), flush=True)
        continue
    if mode == 'malformed':
        print('not json', flush=True)
        continue
    color = query['initialPlayer'] if not query['moves'] else ('W' if query['moves'][-1][0] == 'B' else 'B')
    assert query['overrideSettings']['reportAnalysisWinratesAs'] == 'BLACK'
    response = {'id':query['id'],'turnNumber':query['analyzeTurns'][0],'isDuringSearch':False,
                'rootInfo':{'currentPlayer':color,'scoreLead':2.5,'winrate':0.63,'visits':100},
                'moveInfos':[{'move':'C3','order':0,'scoreLead':2.5,'winrate':0.63,'visits':99,'pv':['C3','F5']}]}
    if mode == 'invalid_number':
        response['rootInfo']['winrate'] = 1.8
    if mode == 'mixed':
        print(json.dumps({**response,'id':'unrelated-request'}), flush=True)
        print(json.dumps({**response,'turnNumber':query['analyzeTurns'][0]+1}), flush=True)
        print(json.dumps({**response,'isDuringSearch':True,'rootInfo':{'scoreLead':999}}), flush=True)
    if mode == 'slow':
        time.sleep(0.1)
    print(json.dumps(response), flush=True)
'''


class _TestClient(_KataGoClient):
    def __init__(self, settings, script, mode):
        super().__init__(settings)
        self.script, self.mode = script, mode

    def _command(self):
        return [sys.executable, "-u", str(self.script), self.mode]


class AnalysisTests(unittest.TestCase):
    def test_unconfigured_is_honest(self):
        with patch.dict(os.environ, {"KATAGO_BIN": "", "KATAGO_MODEL": "", "KATAGO_CONFIG": ""}):
            result = analyze_position(new_game(), 0, reveal=True)
            self.assertEqual(result["engine"], "heuristic")
            self.assertFalse(result["verified"])
            self.assertIsNone(result["root"])
            self.assertFalse(engine_status()["available"])
            self.assertTrue(result["warnings"])

    def test_record_mode_has_no_position_specific_assistance(self):
        position = new_game(mode="record", initial_stones=[stone("W", 0, 0), stone("B", 0, 1)])
        result = analyze_position(position, 0, reveal=True)
        self.assertEqual(result["engine"], "record_only")
        self.assertEqual(result["candidates"], [])
        self.assertEqual(result["observations"], [])

    def test_local_capture_hint_has_no_fake_statistics(self):
        position = new_game(initial_stones=[stone("W", 0, 0), stone("B", 0, 1)])
        result = _local_teaching(position, 0, "3k", True)
        candidate = next(c for c in result["candidates"] if c["move"] == stone("B", 1, 0))
        self.assertIn("提走 1 子", candidate["reason"])
        self.assertIsNone(candidate["visits"])
        self.assertIsNone(candidate["winrate_black"])
        self.assertIsNone(candidate["score_lead_black"])
        self.assertEqual(_local_teaching(position, 0, "3k", False)["candidates"], [])

    def test_intent_is_possible_and_has_board_evidence(self):
        position = append_move(new_game(initial_stones=[stone("W", 0, 0)]), stone("B", 0, 1))
        result = _local_teaching(position, 1, "3k", False)
        self.assertIn("可能", result["intent"]["text"])
        self.assertTrue(result["intent"]["evidence"])
        self.assertIn("只剩 1 气", " ".join(result["observations"]))

    def test_rank_changes_questions_not_engine_strength_claim(self):
        beginner = _local_teaching(new_game(), 0, "3k", False)
        stronger = _local_teaching(new_game(), 0, "5d", False)
        self.assertNotEqual(beginner["questions"], stronger["questions"])
        self.assertFalse(stronger["verified"])

    def test_fixed_black_perspective_is_not_inverted_for_white(self):
        for color in ("B", "W"):
            position = new_game(initial_player=color)
            result = _normalize_result(raw_result(color), position, 0, _local_teaching(position, 0, "3k", True), True)
            self.assertEqual(result["root"]["score_lead_black"], 2.5)
            self.assertEqual(result["root"]["winrate_black"], 0.63)
            self.assertEqual(result["next_player"], color)

    def test_engine_order_not_largest_score_controls_candidates(self):
        position = new_game()
        result = _normalize_result(raw_result(), position, 0, _local_teaching(position, 0, "3k", True), True)
        self.assertEqual(result["candidates"][0]["coordinate"], "C3")
        self.assertEqual(result["candidates"][1]["coordinate"], "F5")
        self.assertTrue(result["verified"])

    def test_hidden_candidates_and_pv_are_not_returned(self):
        position = new_game()
        result = _normalize_result(raw_result(), position, 0, _local_teaching(position, 0, "3k", False), False)
        self.assertEqual(result["candidates"], [])
        self.assertNotIn("pv", result)

    def test_invalid_result_rejected_and_invalid_pv_truncated(self):
        position = new_game()
        teaching = _local_teaching(position, 0, "3k", False)
        for invalid in (float("nan"), float("inf"), "0.6", 1.5):
            raw = raw_result()
            raw["rootInfo"]["winrate"] = invalid
            with self.assertRaises(EngineUnavailable):
                _normalize_result(raw, position, 0, teaching, True)
        raw = raw_result()
        raw["moveInfos"][1]["pv"] = ["C3", "C3"]
        result = _normalize_result(raw, position, 0, teaching, True)
        self.assertEqual(result["candidates"][0]["pv"], ["C3"])
        self.assertTrue(any("截断" in warning for warning in result["warnings"]))

    def test_rule_mapping_matches_core(self):
        self.assertEqual(_kata_rules("chinese")["ko"], "POSITIONAL")
        self.assertEqual(_kata_rules("aga")["ko"], "SITUATIONAL")
        self.assertEqual(_kata_rules("japanese")["ko"], "SIMPLE")

    def test_query_keeps_real_history_and_setup_separate(self):
        settings = _Settings("bin", "model", "config", 200, 5)
        position = new_game(initial_stones=[stone("B", 2, 2), stone("B", 6, 6)], initial_player="W", moves=[stone("W", 0, 0), stone("B", 8, 8)])
        payload = _query_payload(position, 1, settings)
        self.assertEqual(payload["initialStones"], [["B", "C7"], ["B", "G3"]])
        self.assertEqual(payload["moves"], [["W", "A9"]])
        self.assertEqual(payload["initialPlayer"], "W")
        self.assertEqual(payload["analyzeTurns"], [1])
        self.assertEqual(payload["overrideSettings"]["reportAnalysisWinratesAs"], "BLACK")

    def test_health_never_reveals_paths(self):
        with patch.dict(os.environ, {"KATAGO_BIN": "/private/sensitive/bin", "KATAGO_MODEL": "/private/sensitive/model", "KATAGO_CONFIG": "/private/sensitive/config"}):
            status = engine_status()
            self.assertNotIn("/private", json.dumps(status))
            self.assertFalse(status["available"])


class EngineProtocolTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.script = Path(self.temp.name) / "fake_engine.py"
        self.script.write_text(FAKE_ENGINE, encoding="utf-8")
        self.clients = []

    def tearDown(self):
        for client in self.clients:
            client.close()
        self.temp.cleanup()

    def client(self, mode, timeout=1):
        client = _TestClient(_Settings(sys.executable, "model", "config", 100, timeout), self.script, mode)
        self.clients.append(client)
        return client

    def test_ignores_wrong_id_wrong_turn_and_partial_output(self):
        client = self.client("mixed")
        result = client.query(new_game(), 0)
        self.assertEqual(result["rootInfo"]["scoreLead"], 2.5)
        self.assertEqual(result["turnNumber"], 0)
        self.assertFalse(result["isDuringSearch"])
        self.assertTrue(client.last_success)

    def test_persistent_process_and_cache_do_not_share_mutable_results(self):
        client = self.client("normal")
        first = client.query(new_game(), 0)
        pid = client.process.pid
        first["rootInfo"]["scoreLead"] = 999
        cached = client.query(new_game(), 0)
        self.assertEqual(cached["rootInfo"]["scoreLead"], 2.5)
        second = client.query(append_move(new_game(), stone("B", 4, 4)), 1)
        self.assertEqual(client.process.pid, pid)
        self.assertEqual(second["rootInfo"]["currentPlayer"], "W")

    def test_timeout_stops_process_and_returns_honest_fallback(self):
        client = self.client("timeout", timeout=0.15)
        with patch("app.analysis._settings", return_value=(client.settings, True, "")), patch("app.analysis._client_for", return_value=client):
            started = time.monotonic()
            result = analyze_position(new_game(), 0, reveal=True)
            self.assertLess(time.monotonic() - started, 3)
            self.assertEqual(result["engine"], "heuristic")
            self.assertFalse(result["verified"])
            self.assertIsNone(result["root"])
            self.assertTrue(any("超时" in warning for warning in result["warnings"]))
        self.assertIsNone(client.process)

    def test_errors_warnings_and_malformed_stdout_fail_closed(self):
        for mode in ("error", "warning", "malformed", "invalid_number"):
            client = self.client(mode)
            with self.subTest(mode=mode), self.assertRaises(EngineUnavailable) as caught:
                client.query(new_game(), 0)
            self.assertNotIn("/private", str(caught.exception))
            self.assertIsNone(client.process)
            self.assertFalse(client.last_success)

    def test_concurrent_queries_are_serialized_and_match_turn(self):
        client = self.client("slow", timeout=2)
        position = append_move(new_game(), stone("B", 4, 4))
        outputs, errors = [], []
        def run(turn):
            try:
                outputs.append(client.query(position, turn))
            except Exception as exc:
                errors.append(exc)
        threads = [threading.Thread(target=run, args=(turn,)) for turn in (0, 1)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=4)
        self.assertFalse(errors)
        self.assertEqual(sorted(result["turnNumber"] for result in outputs), [0, 1])
        self.assertEqual({result["rootInfo"]["currentPlayer"] for result in outputs}, {"B", "W"})


if __name__ == "__main__":
    unittest.main()
