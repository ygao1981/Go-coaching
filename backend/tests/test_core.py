import copy
import unittest

from app.core import IllegalMove, append_move, from_gtp, group_at, replay, to_gtp


def stone(color, x, y):
    return {"color": color, "x": x, "y": y}


def game(size=9, **kwargs):
    return {"size": size, "komi": 7.5, "rules": "chinese", "initial_stones": [], "initial_player": "B", "moves": [], **kwargs}


class GoRulesTests(unittest.TestCase):
    def test_capture_corner(self):
        original = game(initial_stones=[stone("W", 0, 0), stone("B", 0, 1)])
        updated = append_move(original, stone("B", 1, 0))
        self.assertIsNone(updated["state"]["board"][0][0])
        self.assertEqual(updated["state"]["captures"], {"B": 1, "W": 0})
        self.assertEqual(original["moves"], [])

    def test_capture_connected_group_once(self):
        initial = [stone("W", 0, 0), stone("W", 1, 0), stone("B", 0, 1), stone("B", 2, 0)]
        result = append_move(game(initial_stones=initial), stone("B", 1, 1))
        self.assertEqual(result["state"]["captures"]["B"], 2)
        self.assertIsNone(result["state"]["board"][0][1])

    def test_suicide_does_not_mutate_input(self):
        original = game(initial_stones=[stone("W", 1, 0), stone("W", 0, 1)])
        snapshot = copy.deepcopy(original)
        with self.assertRaisesRegex(IllegalMove, "自杀"):
            append_move(original, stone("B", 0, 0))
        self.assertEqual(original, snapshot)

    def test_capture_can_supply_liberty(self):
        initial = [stone("W", 1, 0), stone("W", 0, 1), stone("B", 2, 0), stone("B", 1, 1)]
        result = append_move(game(initial_stones=initial), stone("B", 0, 0))
        self.assertEqual(result["state"]["captures"]["B"], 1)

    def test_occupied_and_out_of_bounds(self):
        first = append_move(game(), stone("B", 4, 4))
        with self.assertRaisesRegex(IllegalMove, "已有棋子"):
            append_move(first, stone("W", 4, 4))
        for x, y in ((9, 0), (0, -1), (True, 0), (1, None)):
            with self.assertRaises(ValueError):
                append_move(game(), stone("B", x, y))

    def test_alternation(self):
        with self.assertRaisesRegex(IllegalMove, "黑棋"):
            append_move(game(), stone("W", 2, 2))

    def test_two_passes_do_not_change_stones(self):
        start = append_move(game(), stone("B", 3, 3))
        after = append_move(append_move(start, stone("W", None, None)), stone("B", None, None))
        self.assertEqual(after["state"]["consecutive_passes"], 2)
        self.assertEqual(after["state"]["board"], start["state"]["board"])
        self.assertEqual(after["state"]["next_player"], "W")

    def ko_game(self, rules):
        initial = [stone("B", 0, 1), stone("B", 1, 0), stone("B", 2, 1),
                   stone("W", 1, 1), stone("W", 0, 2), stone("W", 2, 2), stone("W", 1, 3)]
        return append_move(game(size=5, initial_stones=initial, rules=rules), stone("B", 1, 2))

    def test_immediate_ko_for_all_rules(self):
        for rules in ("chinese", "aga", "japanese"):
            with self.subTest(rules=rules), self.assertRaises(ValueError):
                append_move(self.ko_game(rules), stone("W", 1, 1))

    def test_simple_ko_and_superko_differ_after_passes(self):
        for rules in ("chinese", "aga", "japanese"):
            position = self.ko_game(rules)
            position = append_move(append_move(position, stone("W", None, None)), stone("B", None, None))
            if rules == "japanese":
                self.assertEqual(append_move(position, stone("W", 1, 1))["state"]["captures"]["W"], 1)
            else:
                with self.assertRaises(ValueError):
                    append_move(position, stone("W", 1, 1))

    def test_snapback_is_not_ko(self):
        initial = [stone("B", 1, 2), stone("B", 2, 1), stone("B", 3, 2), stone("B", 2, 4),
                   stone("W", 2, 2), stone("W", 1, 3), stone("W", 3, 3), stone("W", 1, 4), stone("W", 3, 4)]
        first = append_move(game(size=5, initial_stones=initial), stone("B", 2, 3))
        self.assertEqual(first["state"]["captures"]["B"], 1)
        second = append_move(first, stone("W", 2, 2))
        self.assertEqual(second["state"]["captures"]["W"], 2)

    def test_replay_prefix_has_no_future_information(self):
        position = append_move(append_move(game(), stone("B", 0, 0)), stone("W", 8, 8))
        state = replay(position, 1)
        self.assertIsNone(state["board"][8][8])
        self.assertEqual(state["next_player"], "W")
        self.assertEqual(state["move_number"], 1)
        with self.assertRaises(ValueError):
            replay(position, 3)

    def test_setup_stones_do_not_count_as_moves(self):
        state = replay(game(initial_stones=[stone("B", 2, 2), stone("B", 6, 6)], initial_player="W"))
        self.assertEqual(state["move_number"], 0)
        self.assertEqual(state["next_player"], "W")
        self.assertEqual(state["captures"], {"B": 0, "W": 0})

    def test_duplicate_setup_and_zero_liberty_setup_rejected(self):
        for initial in ([stone("B", 0, 0), stone("W", 0, 0)],
                        [stone("B", 0, 0), stone("W", 1, 0), stone("W", 0, 1)]):
            with self.assertRaises(ValueError):
                replay(game(initial_stones=initial))

    def test_unique_group_liberties(self):
        board = replay(game(initial_stones=[stone("B", 1, 1), stone("B", 2, 1), stone("B", 1, 2)]))["board"]
        stones, liberties = group_at(board, 1, 1)
        self.assertEqual(len(stones), 3)
        self.assertEqual(len(liberties), 7)

    def test_gtp_coordinates_skip_i_and_reverse_y(self):
        for size in (9, 13, 19):
            for x in range(size):
                for y in range(size):
                    self.assertEqual(from_gtp(to_gtp(x, y, size), size), stone("B", x, y))
        self.assertEqual(to_gtp(8, 0, 19), "J19")
        self.assertEqual(from_gtp("pass", 19, "W"), stone("W", None, None))
        with self.assertRaises(ValueError):
            from_gtp("I5", 19)

    def test_komi_rules_and_limits(self):
        for komi in (3.75, float("nan"), float("inf"), True):
            with self.assertRaises(ValueError):
                replay(game(komi=komi))
        with self.assertRaises(ValueError):
            replay(game(rules="new-zealand"))
        with self.assertRaises(ValueError):
            replay(game(moves=[stone("B", None, None)] * 1001))
        for malformed in (None, game(size="19"), game(moves=None)):
            with self.assertRaises(ValueError):
                append_move(malformed, stone("B", 0, 0))


if __name__ == "__main__":
    unittest.main()
