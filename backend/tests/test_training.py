"""Semantic tests for original training generation and bounded Go solving."""
import copy
import json
import unittest

from app.core import append_move, group_at, replay
from app.training import (
    LOSS, UNKNOWN, WIN, TOPICS, Solver, _flatten, _game, _group, _index,
    _liberty_summary, _play, _point, _position, _solver_for, _transform,
    attempt_exercise, canonical_problem_key, catalog, generate_exercise,
    public_exercise, reset_exercise, solve_exercise,
)


def stone(color, x, y):
    return {"color": color, "x": x, "y": y}


def position(stones, size=5):
    return {"size": size, "komi": 0, "rules": "japanese", "initial_player": "B", "initial_stones": stones, "moves": []}


class TrainingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.examples = {topic: generate_exercise(topic, 1, 0) for topic in TOPICS}

    def test_all_four_topics_have_legal_solved_examples(self):
        for topic, original in self.examples.items():
            with self.subTest(topic=topic):
                exercise = copy.deepcopy(original)
                replay(exercise["initial_game"])
                while exercise["status"] == "active":
                    solution = solve_exercise(exercise)
                    self.assertEqual(solution["outcome"], "win")
                    self.assertLessEqual(len(exercise["game"]["moves"]), exercise["_proof"]["search_depth"])
                    before = copy.deepcopy(exercise)
                    exercise, feedback = attempt_exercise(exercise, solution["move"]["x"], solution["move"]["y"])
                    self.assertEqual(before["status"], "active")
                    self.assertTrue(feedback["correct"])
                    state = replay(exercise["game"])
                    self.assertEqual(public_exercise(exercise)["board"], state["board"])
                    if exercise["status"] == "active":
                        self.assertEqual(state["next_player"], exercise["child_color"])
                        self.assertEqual(feedback["opponent_move"]["color"], "W" if exercise["child_color"] == "B" else "B")
                self.assertEqual(exercise["status"], "success")
                state = replay(exercise["game"])
                own, target = exercise["protected"], exercise["target"]
                self.assertEqual(state["board"][own["y"]][own["x"]], exercise["child_color"])
                self.assertNotEqual(state["board"][target["y"]][target["x"]], target["color"])
                self.assertGreaterEqual(len(group_at(state["board"], own["x"], own["y"])[1]), 2)

    def test_generation_reproducible_and_json_persistable(self):
        original = self.examples["semeai"]
        self.assertEqual(generate_exercise("semeai", 1, 0), original)
        self.assertEqual(json.loads(json.dumps(original, ensure_ascii=False)), original)

    def test_public_payload_has_no_solution_or_proof(self):
        public = public_exercise(self.examples["move_order"])
        self.assertIn("board", public)
        self.assertIn("allowed_points", public)
        self.assertIn("child_color", public)
        forbidden = {"_proof", "first_move", "order_witness", "verified_good_example", "verified_bad_example", "initial_game"}

        def walk(item):
            if isinstance(item, dict):
                self.assertFalse(forbidden & set(item))
                for value in item.values():
                    walk(value)
            elif isinstance(item, list):
                for value in item:
                    walk(value)
        walk(public)
        public["board"][0][0] = "changed"
        self.assertNotEqual(replay(self.examples["move_order"]["game"])["board"][0][0], "changed")

    def test_rotations_reflections_and_color_flip_are_not_new_problems(self):
        original = self.examples["shared_liberties"]
        board = _flatten(replay(original["initial_game"]))
        size = original["game"]["size"]
        protected = _index(original["protected"], size)
        target = _index(original["target"], size)
        keys = set()
        for transform in range(8):
            for flip in (False, True):
                transformed, own, enemy = _transform(board, size, protected, target, transform, flip)
                child = ("W" if original["child_color"] == "B" else "B") if flip else original["child_color"]
                exercise = copy.deepcopy(original)
                exercise.update(child_color=child, protected=_point(own, size, child), target=_point(enemy, size, "W" if child == "B" else "B"), initial_game=_game(transformed, size, child))
                keys.add(canonical_problem_key(exercise))
        self.assertEqual(keys, {original["problem_key"]})
        relabelled = copy.deepcopy(original)
        relabelled.update(topic="semeai", seed="different-label")
        self.assertEqual(canonical_problem_key(relabelled), original["problem_key"])

    def test_structural_variants_change_canonical_problem(self):
        keys = {generate_exercise("semeai", 1, seed)["problem_key"] for seed in range(12)}
        self.assertGreaterEqual(len(keys), 10)

    def test_fast_search_transition_agrees_with_authoritative_go_rules(self):
        checked = 0
        for original in self.examples.values():
            exercise = copy.deepcopy(original)
            for _ in range(3):
                board, color, previous, _ = _position(exercise)
                size = exercise["game"]["size"]
                for point in [None, *range(size * size)]:
                    fast = _play(board, size, color, point, previous)
                    try:
                        after = append_move(exercise["game"], _point(point, size, color))
                    except ValueError:
                        self.assertIsNone(fast)
                    else:
                        self.assertEqual(fast, _flatten(replay(after)))
                    checked += 1
                solution = solve_exercise(exercise)
                exercise, _ = attempt_exercise(exercise, solution["move"]["x"], solution["move"]["y"])
                if exercise["status"] != "active":
                    break
        self.assertGreater(checked, 150)

    def test_shared_liberties_topic_has_actual_shared_and_exclusive_liberties(self):
        exercise = self.examples["shared_liberties"]
        board, _, _, _ = _position(exercise)
        size = exercise["game"]["size"]
        counts = _liberty_summary(board, size, _index(exercise["protected"], size), _index(exercise["target"], size))
        self.assertGreater(counts["common"], 0)
        self.assertGreater(counts["own_exclusive"], 0)
        self.assertGreater(counts["opponent_exclusive"], 0)

    def test_rescue_starts_with_marked_own_group_in_atari(self):
        exercise = self.examples["capture_rescue"]
        state = replay(exercise["game"])
        own = exercise["protected"]
        self.assertEqual(len(group_at(state["board"], own["x"], own["y"])[1]), 1)

    def test_order_exercise_has_a_proved_bad_relevant_choice(self):
        exercise = self.examples["move_order"]
        bad = exercise["_proof"]["order_witness"]["verified_bad_example"]
        size = exercise["game"]["size"]
        updated, feedback = attempt_exercise(exercise, bad % size, bad // size)
        self.assertFalse(feedback["correct"])
        self.assertIn(updated["status"], {"active", "failed"})

    def test_illegal_move_does_not_modify_exercise(self):
        exercise = copy.deepcopy(self.examples["semeai"])
        before = copy.deepcopy(exercise)
        occupied = exercise["initial_game"]["initial_stones"][0]
        for x, y in ((occupied["x"], occupied["y"]), (-1, 0), (99, 0), (True, 0), (None, 0)):
            with self.assertRaises(ValueError):
                attempt_exercise(exercise, x, y)
            self.assertEqual(exercise, before)

    def test_reset_preserves_exact_problem_and_clears_progress(self):
        original = self.examples["semeai"]
        solution = solve_exercise(original)
        progressed, _ = attempt_exercise(original, solution["move"]["x"], solution["move"]["y"])
        reset = reset_exercise(progressed)
        self.assertEqual(reset["game"], original["initial_game"])
        self.assertEqual(reset["problem_key"], original["problem_key"])
        self.assertEqual(reset["status"], "active")
        self.assertIsNone(reset["feedback"])
        self.assertNotEqual(progressed["game"]["moves"], [])

    def test_ko_is_unknown_for_both_colors_not_success_or_failure(self):
        initial = [stone("B", 0, 1), stone("B", 1, 0), stone("B", 2, 1),
                   stone("W", 1, 1), stone("W", 0, 2), stone("W", 2, 2), stone("W", 1, 3)]
        before = position(initial)
        after = append_move(before, stone("B", 1, 2))
        old, new = _flatten(replay(before)), _flatten(replay(after))
        for color, own, target in (("B", 5, 6), ("W", 6, 5)):
            result = Solver(5, color, own, target).terminal(new, old)
            self.assertEqual(result.outcome, UNKNOWN)
            self.assertEqual(result.reason, "ko_position")

    def test_snapback_capture_by_auxiliary_group_is_not_reported_as_success(self):
        initial = [stone("B", 1, 2), stone("B", 2, 1), stone("B", 3, 2), stone("B", 2, 4),
                   stone("W", 2, 2), stone("W", 1, 3), stone("W", 3, 3), stone("W", 1, 4), stone("W", 3, 4)]
        before = position(initial)
        after = append_move(before, stone("B", 2, 3))
        # Mark a safe black group different from the atari capturing group.
        solver = Solver(5, "B", 11, 12)
        self.assertGreaterEqual(len(group_at(replay(after)["board"], 1, 2)[1]), 2)
        result = solver.terminal(_flatten(replay(after)), _flatten(replay(before)))
        self.assertEqual(result.outcome, UNKNOWN)
        recapture = append_move(after, stone("W", 2, 2))
        self.assertEqual(replay(recapture)["captures"]["W"], 2)

    def test_capturing_an_unmarked_group_is_not_the_goal(self):
        initial = [stone("B", 0, 0), stone("W", 4, 4), stone("W", 2, 2),
                   stone("B", 1, 2), stone("B", 2, 1), stone("B", 3, 2)]
        before = position(initial)
        after = append_move(before, stone("B", 2, 3))
        solver = Solver(5, "B", 0, 24)
        self.assertIsNone(solver.terminal(_flatten(replay(after)), _flatten(replay(before))))

    def test_search_budget_exhaustion_is_unknown(self):
        exercise = self.examples["semeai"]
        board, color, previous, passes = _position(exercise)
        size = exercise["game"]["size"]
        result = Solver(size, color, _index(exercise["protected"], size), _index(exercise["target"], size), max_nodes=0).solve(board, color, previous, passes)
        self.assertEqual(result.outcome, UNKNOWN)
        self.assertEqual(result.reason, "node_limit")

    def test_proof_horizon_decreases_and_regression_does_not_loop(self):
        exercise = generate_exercise("capture_rescue", 2, 15)
        initial_budget = _solver_for(exercise).max_depth
        while exercise["status"] == "active":
            prior = _solver_for(exercise).max_depth
            move = solve_exercise(exercise)["move"]
            exercise, _ = attempt_exercise(exercise, move["x"], move["y"])
            self.assertLess(_solver_for(exercise).max_depth, prior)
        self.assertEqual(exercise["status"], "success")
        self.assertLessEqual(len(exercise["game"]["moves"]), initial_budget)

    def test_invalid_topic_level_and_seed_rejected_before_generation(self):
        for arguments in (("copied-textbook", 1, 0), ("semeai", 0, 0), ("semeai", True, 0), ("semeai", 1, True), ("semeai", 1, "x" * 129)):
            with self.assertRaises(ValueError):
                generate_exercise(*arguments)

    def test_catalog_reports_observed_metrics_without_infinite_claim(self):
        result = catalog()
        self.assertEqual({item["id"] for item in result["topics"]}, set(TOPICS))
        self.assertLessEqual(result["metrics"]["distinct_canonical_in_this_process"], result["metrics"]["generated_in_this_process"])
        self.assertIn("不是南京棋院教材原题", result["provenance"])
        self.assertIn("不宣称无限题库", result["limits"])


if __name__ == "__main__":
    unittest.main()
