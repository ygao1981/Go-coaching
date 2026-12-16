"""Original, parameterised local Go challenges with bounded proof search.

These are not textbook reproductions. A complete small board is the local arena:
ordinary capture/suicide/simple-ko rules apply, and the objective concerns two
marked groups. Unknown search results and ko are never reported as a win.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from functools import lru_cache
import hashlib
import json
import random
import threading
from typing import Any

from .core import append_move, group_at, opposite, replay

TOPICS = {
    "semeai": ("局部对杀", "先认清两块目标棋，争取先提走对方，并保住自己的标记棋块。"),
    "shared_liberties": ("公气与独有气", "区分两块棋共用的气与各自独有的气，再逐手检查变化。"),
    "move_order": ("紧气次序", "至少有一种可验证的好次序，也有会失败的选择。先想对方的应手。"),
    "capture_rescue": ("提子解围", "自己的标记棋块已被叫吃。找到提走目标棋块并保护自己的办法。"),
}
LEVELS = {1: "基础观察", 2: "多步计算", 3: "更复杂的局部"}
WIN, LOSS, UNKNOWN = 1, -1, 0
MAX_GENERATION_TRIES = 128
SEARCH_NODES = {1: 6000, 2: 14000, 3: 24000}
_statistics_lock = threading.Lock()
_statistics: dict[str, Any] = {"generated": 0, "canonical_seen": set(), "by_topic": {key: set() for key in TOPICS}}
VALIDATED_SAMPLE = {
    "date": "2026-12-16", "generator_version": 1,
    "seed_range": "0..199", "seed_count": 200,
    "difficulty_schedule": "1 + (seed // 4) % 2",
    "successful_complete_replays": 200,
    "distinct_canonical_problems": 200,
    "distinct_by_topic": {key: 50 for key in TOPICS},
    "minimum_solution_plies": 1, "maximum_solution_plies": 15,
    "failures": 0,
    "meaning": "实测样本数量，不是题库总量；已去除旋转、镜像、整体翻色和主题标签差异。",
}


@dataclass(frozen=True)
class Result:
    outcome: int
    distance: int = 0
    move: int | None = None
    reason: str = ""


@lru_cache(maxsize=8)
def _neighbors(size: int) -> tuple[tuple[int, ...], ...]:
    return tuple(tuple(q for q in (p - 1 if p % size else -1,
                                   p + 1 if p % size + 1 < size else -1,
                                   p - size if p >= size else -1,
                                   p + size if p + size < size * size else -1) if q >= 0)
                 for p in range(size * size))


def _group(board: tuple[str, ...], size: int, start: int) -> tuple[set[int], set[int]]:
    color = board[start]
    if color == ".":
        return set(), set()
    stones, liberties, pending = set(), set(), [start]
    neighbors = _neighbors(size)
    while pending:
        p = pending.pop()
        if p in stones:
            continue
        stones.add(p)
        for q in neighbors[p]:
            if board[q] == ".":
                liberties.add(q)
            elif board[q] == color and q not in stones:
                pending.append(q)
    return stones, liberties


def _flatten(state: dict) -> tuple[str, ...]:
    return tuple(stone or "." for row in state["board"] for stone in row)


def _play(board: tuple[str, ...], size: int, color: str, point: int | None,
          forbidden: tuple[str, ...] | None) -> tuple[str, ...] | None:
    """Fast search transition; real attempts are also checked by core.append_move."""
    if point is None:
        return board
    if not 0 <= point < len(board) or board[point] != ".":
        return None
    placed = list(board)
    placed[point] = color
    enemy = opposite(color)
    inspected: set[int] = set()
    for q in _neighbors(size)[point]:
        if placed[q] != enemy or q in inspected:
            continue
        stones, liberties = _group(tuple(placed), size, q)
        inspected.update(stones)
        if not liberties:
            for captured in stones:
                placed[captured] = "."
    result = tuple(placed)
    if not _group(result, size, point)[1] or result == forbidden:
        return None
    return result


def _point(point: int | None, size: int, color: str) -> dict:
    return {"color": color, "x": None if point is None else point % size,
            "y": None if point is None else point // size}


def _index(mark: dict, size: int) -> int:
    return mark["y"] * size + mark["x"]


def _liberty_summary(board: tuple[str, ...], size: int, protected: int, target: int) -> dict:
    mine = _group(board, size, protected)[1] if board[protected] != "." else set()
    theirs = _group(board, size, target)[1] if board[target] != "." else set()
    common = mine & theirs
    return {"own": len(mine), "opponent": len(theirs), "common": len(common),
            "own_exclusive": len(mine - common), "opponent_exclusive": len(theirs - common)}


class Solver:
    """Three-valued minimax: WIN/LOSS have finite proof; everything else unknown.

    Pass is considered for both players. Two passes, a repeated search state,
    a ko capture, and exhausted budgets cannot become a success assertion.
    """
    def __init__(self, size: int, child: str, protected: int, target: int,
                 max_nodes: int = 14000, max_depth: int = 18):
        self.size, self.child, self.protected, self.target = size, child, protected, target
        self.max_nodes, self.max_depth = max_nodes, max_depth
        self.nodes = 0
        self.memo: dict[tuple, Result] = {}

    def terminal(self, board: tuple[str, ...], previous: tuple[str, ...] | None = None) -> Result | None:
        placed, removed = [], []
        if previous is not None:
            placed = [p for p, stone in enumerate(board) if stone != "." and previous[p] == "."]
            removed = [p for p, stone in enumerate(previous) if stone != "." and board[p] == "."]
            if len(placed) == 1 and len(removed) == 1:
                capturing_stones, capturing_liberties = _group(board, self.size, placed[0])
                if len(capturing_stones) == 1 and capturing_liberties == {removed[0]}:
                    return Result(UNKNOWN, reason="ko_position")
        captured_protected = board[self.protected] != self.child
        captured_target = board[self.target] != opposite(self.child)
        if captured_protected or captured_target:
            # The capturing group may be an auxiliary group, not the marked
            # group. Inspect the actual last stone before declaring success.
            if len(placed) != 1 or len(_group(board, self.size, placed[0])[1]) < 2:
                return Result(UNKNOWN, reason="capture_needs_recapture_or_ko_analysis")
        if board[self.protected] != self.child:
            if board[self.target] != opposite(self.child):
                return Result(UNKNOWN, reason="protected_capture_needs_recapture_or_ko_analysis")
            return Result(LOSS, reason="protected_captured")
        if board[self.target] != opposite(self.child):
            # A one-liberty capturing group can be a ko or snapback. This module
            # deliberately does not turn that provisional capture into success.
            own_liberties = _group(board, self.size, self.protected)[1]
            if len(own_liberties) >= 2:
                return Result(WIN, reason="target_captured_and_safe_for_goal")
            return Result(UNKNOWN, reason="capture_needs_recapture_or_ko_analysis")
        return None

    def children(self, board: tuple[str, ...], to_play: str,
                 forbidden: tuple[str, ...] | None) -> list[tuple[int | None, tuple[str, ...]]]:
        choices = []
        for p, stone in enumerate(board):
            if stone != ".":
                continue
            after = _play(board, self.size, to_play, p, forbidden)
            if after is not None:
                choices.append((p, after))

        def priority(entry: tuple[int | None, tuple[str, ...]]) -> tuple:
            p, after = entry
            terminal = self.terminal(after, board)
            if terminal is not None:
                score = terminal.outcome * (1 if to_play == self.child else -1)
                return (score * 100, 0, -(p or 0))
            counts = _liberty_summary(after, self.size, self.protected, self.target)
            advantage = counts["own"] - counts["opponent"]
            return (0, advantage if to_play == self.child else -advantage, -(p or 0))

        choices.sort(key=priority, reverse=True)
        choices.append((None, board))
        return choices

    def solve(self, board: tuple[str, ...], to_play: str, forbidden: tuple[str, ...] | None = None,
              passes: int = 0, remaining: int | None = None) -> Result:
        terminal = self.terminal(board, forbidden)
        if terminal is not None:
            return terminal
        if passes >= 2:
            return Result(UNKNOWN, reason="two_passes_unresolved")
        if remaining is None:
            remaining = self.max_depth
        if remaining <= 0:
            return Result(UNKNOWN, reason="depth_limit")
        key = (board, to_play, forbidden, passes, remaining)
        if key in self.memo:
            return self.memo[key]
        if self.nodes >= self.max_nodes:
            return Result(UNKNOWN, reason="node_limit")
        self.nodes += 1
        desired = WIN if to_play == self.child else LOSS
        best = None
        for point, after in self.children(board, to_play, forbidden):
            result = self.solve(after, opposite(to_play), board,
                                passes + 1 if point is None else 0, remaining - 1)
            candidate = Result(result.outcome, result.distance + 1, point, result.reason)
            # A proved winning action is enough for the player at this node.
            # The opponent's all-losing node is proved only after all replies.
            if candidate.outcome == desired:
                self.memo[key] = candidate
                return candidate
            if best is None or candidate.outcome * desired > best.outcome * desired:
                best = candidate
            elif candidate.outcome == best.outcome and candidate.distance > best.distance:
                best = candidate
        assert best is not None  # pass is always available
        self.memo[key] = best
        return best


def _seed_value(topic: str, level: int, seed: int | str) -> int:
    return int.from_bytes(hashlib.sha256(f"training-v1|{topic}|{level}|{seed}".encode()).digest()[:8], "big")


def _candidate(rng: random.Random, level: int, topic: str = "semeai") -> tuple[int, tuple[str, ...], int, int]:
    size = 5 if level < 3 or rng.randrange(4) else 7
    if topic in {"move_order", "capture_rescue"}:
        # Independently connected surrounding groups matter in a real semeai.
        # Crossing two boundaries supplies these groups without pretending that
        # an outside wall is invulnerable; the solver may capture any group.
        crossing = rng.randrange(1, size - 1)
        board = []
        for y in range(size):
            cut = rng.randrange(1, size)
            left = "B" if y < crossing else "W"
            board.extend([left] * cut + [opposite(left)] * (size - cut))
        candidates = [p for p in range(size * size) if p not in {0, size - 1}
                      and any(board[q] != board[p] for q in _neighbors(size)[p])]
        rng.shuffle(candidates)
        holes = rng.randint(*({1: (3, 5), 2: (4, 6), 3: (5, 7)}[level]))
        for p in candidates[:holes]:
            board[p] = "."
        return size, tuple(board), 0, size - 1
    else:
        holes = rng.randint(*{1: (3, 5), 2: (5, 7), 3: (6, 8)}[level])
    widths = [0] * size
    while sum(widths) < holes:
        row = rng.randrange(size)
        if widths[row] < min(3, size - 2):
            widths[row] += 1
    board = []
    for width in widths:
        cut = rng.randint(1, size - width - 1)
        board.extend(["B"] * cut + ["."] * width + ["W"] * (size - cut - width))
    # The edge columns connect every initial stone of each color into one group.
    middle = size // 2
    protected = middle * size + max(i for i in range(size) if board[middle * size + i] == "B")
    target = middle * size + min(i for i in range(size) if board[middle * size + i] == "W")
    return size, tuple(board), protected, target


def _game(board: tuple[str, ...], size: int, child: str) -> dict:
    return {"size": size, "komi": 0, "rules": "japanese", "initial_player": child,
            "initial_stones": [_point(p, size, stone) for p, stone in enumerate(board) if stone != "."], "moves": []}


def _transform_xy(x: int, y: int, size: int, transform: int) -> tuple[int, int]:
    if transform >= 4:
        x = size - 1 - x
    for _ in range(transform % 4):
        x, y = size - 1 - y, x
    return x, y


def _transform(board: tuple[str, ...], size: int, protected: int, target: int,
               transform: int, flip: bool) -> tuple[tuple[str, ...], int, int]:
    result = ["."] * len(board)
    for p, stone in enumerate(board):
        x, y = _transform_xy(p % size, p // size, size, transform)
        result[y * size + x] = opposite(stone) if flip and stone != "." else stone
    px, py = _transform_xy(protected % size, protected // size, size, transform)
    tx, ty = _transform_xy(target % size, target // size, size, transform)
    return tuple(result), py * size + px, ty * size + tx


def canonical_problem_key(exercise: dict) -> str:
    """Ignore seed, topic labels, rotations/reflections and a simultaneous color flip."""
    game = exercise["initial_game"]
    size = game["size"]
    board = _flatten(replay(game, 0))
    child = exercise["child_color"]
    protected = _index(exercise["protected"], size)
    target = _index(exercise["target"], size)
    own_stones = _group(board, size, protected)[0]
    enemy_stones = _group(board, size, target)[0]
    candidates = []
    for transform in range(8):
        transformed = [""] * (size * size)
        for p, stone in enumerate(board):
            x, y = _transform_xy(p % size, p // size, size, transform)
            normalized = opposite(stone) if child == "W" and stone != "." else stone
            role = "p" if p in own_stones else "t" if p in enemy_stones else "_"
            transformed[y * size + x] = normalized + role
        candidates.append("|".join(transformed))
    payload = f"v1|{size}|capture-target-protect-own-at-least-two-liberties|" + min(candidates)
    return hashlib.sha256(payload.encode()).hexdigest()[:24]


def _find_order_witness(solver: Solver, board: tuple[str, ...], child: str) -> dict | None:
    good, bad = [], []
    relevant = _group(board, solver.size, solver.protected)[1] | _group(board, solver.size, solver.target)[1]
    for point, after in solver.children(board, child, None):
        if point is None or point not in relevant:
            continue
        result = solver.solve(after, opposite(child), board, 0, solver.max_depth - 1)
        if result.outcome == WIN:
            good.append(point)
        elif result.outcome == LOSS:
            bad.append(point)
        if good and bad:
            return {"verified_good_example": good[0], "verified_bad_example": bad[0]}
    return None


def _make_exercise(topic: str, level: int, seed: int | str, board: tuple[str, ...], size: int,
                   child: str, protected: int, target: int, result: Result, nodes: int,
                   structure_attempt: int, witness: dict | None) -> dict:
    game = _game(board, size, child)
    replay(game)  # Authoritative legality validation, independent of search state.
    own_word, enemy_word = ("黑", "白") if child == "B" else ("白", "黑")
    exercise = {
        "version": 1, "topic": topic, "level": level, "seed": str(seed),
        "title": TOPICS[topic][0] + " · 原创局部练习",
        "prompt": f"{own_word}先。先提走标记的{enemy_word}棋整块，并让标记的{own_word}棋保留至少两口气。",
        "restriction": f"这是独立的 {size} 路局部挑战，边界就是本题边界。按实际提子、自杀禁着和简单劫规则逐手验证；不据此推断 19 路全局。出现劫、复杂回提或搜索不足时不判胜负。",
        "child_color": child, "protected": _point(protected, size, child),
        "target": _point(target, size, opposite(child)), "initial_game": deepcopy(game), "game": game,
        "status": "active", "feedback": None,
        "_proof": {"outcome": "verified_win", "distance": result.distance, "nodes": nodes,
                   "search_depth": min(22, board.count(".") * 2 + 4),
                   "structure_attempt": structure_attempt, "first_move": _point(result.move, size, child),
                   "order_witness": witness, "method": "bounded-three-valued-minimax"},
    }
    exercise["problem_key"] = canonical_problem_key(exercise)
    return exercise


def _certify_runtime_line(exercise: dict) -> dict | None:
    """Check the transformed problem with the exact public turn-by-turn path.

    Symmetry preserves Go truth but can change a bounded search's move ordering.
    A position is not published merely because its untransformed source solved.
    """
    current = deepcopy(exercise)
    first_move = None
    while current["status"] == "active" and len(current["game"]["moves"]) <= exercise["_proof"]["search_depth"]:
        solution = solve_exercise(current)
        if solution["outcome"] != "win":
            return None
        if first_move is None:
            first_move = solution["move"]
        current, _ = attempt_exercise(current, solution["move"]["x"], solution["move"]["y"])
    if current["status"] != "success":
        return None
    return {"first_move": first_move, "verified_runtime_plies": len(current["game"]["moves"])}


def generate_exercise(topic: str, level: int = 1, seed: int | str = 0) -> dict:
    """Generate a structurally varied, solved original exercise.

    A failed search raises ValueError rather than silently substituting an
    unsolved problem. Seeds are reproducible for this generator version.
    """
    if topic not in TOPICS:
        raise ValueError("不支持这个训练主题。")
    if type(level) is not int or level not in LEVELS:
        raise ValueError("训练难度应为 1、2 或 3。")
    if isinstance(seed, bool) or not isinstance(seed, (str, int)) or len(str(seed)) > 128:
        raise ValueError("题目种子应是短整数或不超过 128 字符的文本。")
    rng = random.Random(_seed_value(topic, level, seed))
    for attempt in range(MAX_GENERATION_TRIES):
        size, board, protected, target = _candidate(rng, level, topic)
        checked = set()
        valid = True
        for p, stone in enumerate(board):
            if stone == "." or p in checked:
                continue
            stones, liberties = _group(board, size, p)
            checked.update(stones)
            if not liberties:
                valid = False
                break
        if not valid:
            continue
        child = "B"
        if rng.randrange(2):
            child, protected, target = "W", target, protected
        initial_counts = _liberty_summary(board, size, protected, target)
        if initial_counts["own"] == 0 or initial_counts["opponent"] == 0:
            continue
        if topic == "shared_liberties" and not (initial_counts["common"] and initial_counts["own_exclusive"] and initial_counts["opponent_exclusive"]):
            continue
        if topic == "capture_rescue" and initial_counts["own"] != 1:
            continue
        solver = Solver(size, child, protected, target, SEARCH_NODES[level], min(22, board.count(".") * 2 + 4))
        result = solver.solve(board, child)
        if result.outcome != WIN or result.move is None:
            continue
        if topic in {"semeai", "shared_liberties", "move_order"} and result.distance < 3:
            continue
        witness = _find_order_witness(solver, board, child) if topic == "move_order" else None
        if topic == "move_order" and witness is None:
            continue
        transform, flip = rng.randrange(8), bool(rng.randrange(2))
        original_move = result.move
        board, protected, target = _transform(board, size, protected, target, transform, flip)
        if flip:
            child = opposite(child)
        mx, my = _transform_xy(original_move % size, original_move // size, size, transform)
        result = Result(WIN, result.distance, my * size + mx, result.reason)
        if witness:
            witness = {k: (lambda xy: xy[1] * size + xy[0])(_transform_xy(v % size, v // size, size, transform)) for k, v in witness.items()}
        exercise = _make_exercise(topic, level, seed, board, size, child, protected, target, result, solver.nodes, attempt, witness)
        certificate = _certify_runtime_line(exercise)
        if certificate is None:
            continue
        exercise["_proof"].update(certificate)
        with _statistics_lock:
            _statistics["generated"] += 1
            _statistics["canonical_seen"].add(exercise["problem_key"])
            _statistics["by_topic"][topic].add(exercise["problem_key"])
        return exercise
    raise ValueError("这次没有在验证预算内生成合格题目，请换一个种子重试；未返回未经验证的题目。")


def public_exercise(exercise: dict) -> dict:
    """An explicit allow-list prevents private proofs/answers from leaking."""
    state = replay(exercise["game"])
    size = exercise["game"]["size"]
    result = {key: deepcopy(exercise[key]) for key in (
        "topic", "level", "seed", "title", "prompt", "restriction", "child_color", "target", "protected",
        "status", "feedback", "problem_key")}
    result.update(topic_label=TOPICS[exercise["topic"]][0], level_label=LEVELS[exercise["level"]],
                  size=size, initial_stones=deepcopy(exercise["initial_game"]["initial_stones"]),
                  to_play=state["next_player"], board=state["board"], state=state,
                  moves=deepcopy(exercise["game"]["moves"]),
                  allowed_points=[{"x": x, "y": y} for y, row in enumerate(state["board"]) for x, stone in enumerate(row) if stone is None])
    return result


def _solver_for(exercise: dict, multiplier: int = 2) -> Solver:
    size = exercise["game"]["size"]
    holes = _flatten(replay(exercise["initial_game"])).count(".")
    # The proof horizon must decrease after every real move. Restarting the full
    # horizon at each turn can repeatedly pick a delaying but theoretically
    # winning move and never finish an exercise (receding-horizon cycling).
    proof_depth = exercise.get("_proof", {}).get("search_depth", min(22, holes * 2 + 4))
    remaining = max(0, proof_depth - len(exercise["game"]["moves"]))
    return Solver(size, exercise["child_color"], _index(exercise["protected"], size),
                  _index(exercise["target"], size), SEARCH_NODES[exercise["level"]] * multiplier,
                  remaining)


def _position(exercise: dict) -> tuple[tuple[str, ...], str, tuple[str, ...] | None, int]:
    game = exercise["game"]
    state = replay(game)
    previous = _flatten(replay(game, len(game["moves"]) - 1)) if game["moves"] else None
    return _flatten(state), state["next_player"], previous, state["consecutive_passes"]


def solve_exercise(exercise: dict) -> dict:
    """Private maintenance/test helper. Do not return this from a public API."""
    solver = _solver_for(exercise)
    board, to_play, previous, passes = _position(exercise)
    result = solver.solve(board, to_play, previous, passes)
    return {"outcome": {WIN: "win", LOSS: "loss", UNKNOWN: "unknown"}[result.outcome],
            "move": _point(result.move, solver.size, to_play), "distance": result.distance,
            "nodes": solver.nodes, "reason": result.reason}


def _status(solver: Solver, board: tuple[str, ...], previous: tuple[str, ...] | None) -> str:
    terminal = solver.terminal(board, previous)
    if terminal is None:
        return "active"
    return {WIN: "success", LOSS: "failed", UNKNOWN: "unresolved"}[terminal.outcome]


def _feedback(exercise: dict, solver: Solver, correct: bool | None, opponent_move: dict | None,
              reason: str = "") -> dict:
    state = replay(exercise["game"])
    board = _flatten(state)
    status = exercise["status"]
    if status == "success":
        message = "完成了本题目标：指定的对方棋块被提走，自己的标记棋块仍在，并且至少有两口气。"
    elif status == "failed":
        message = "自己的标记棋块被提走了。可以重来，先数自己的气，再比较两个落点。"
    elif status == "unresolved":
        message = "这一分支暂时不能验证胜负。可能涉及回提、劫或超出搜索范围，可重来或换一题。"
    elif correct:
        message = "这一步保留了本题可验证的解法。看看对方刚才怎么应，再想下一步。"
    elif correct is False:
        message = "这一步以后，对方有可验证的反击办法。先看它的应手，也可以重来比较次序。"
    else:
        message = "先观察双方棋块的变化，再继续思考。"
    counts = _liberty_summary(board, solver.size, solver.protected, solver.target)
    explanation = (f"当前标记己方棋块 {counts['own']} 口气，对方目标块 {counts['opponent']} 口气，"
                   f"共同的气有 {counts['common']} 处。气数只是当前事实；本题结果由逐步合法应手验证。")
    return {"status": status, "correct": correct, "message": message, "explanation": explanation,
            "opponent_move": opponent_move, "verification": reason or "bounded-search", "liberties": counts}


def attempt_exercise(exercise: dict, x: int | None, y: int | None) -> tuple[dict, dict]:
    """Apply the child's legal move, then a searched opposing reply, immutably."""
    if exercise.get("status") != "active":
        raise ValueError("这题已经结束或暂停判定，请重来或换一题。")
    state = replay(exercise["game"])
    if state["next_player"] != exercise["child_color"]:
        raise ValueError("当前不是孩子落子，请重新载入题目。")
    updated = deepcopy(exercise)
    move = {"color": exercise["child_color"], "x": x, "y": y}
    updated["game"] = append_move(updated["game"], move)
    solver = _solver_for(updated)
    board, to_play, previous, passes = _position(updated)
    terminal_status = _status(solver, board, previous)
    if terminal_status != "active":
        updated["status"] = terminal_status
        result = _feedback(updated, solver, True if terminal_status == "success" else False if terminal_status == "failed" else None, None)
        updated["feedback"] = result
        return updated, result
    searched = solver.solve(board, to_play, previous, passes)
    if searched.outcome == UNKNOWN:
        updated["status"] = "unresolved"
        result = _feedback(updated, solver, None, None, searched.reason)
        updated["feedback"] = result
        return updated, result
    correct = searched.outcome == WIN
    opponent_move = _point(searched.move, solver.size, to_play)
    updated["game"] = append_move(updated["game"], opponent_move)
    final_board, _, final_previous, _ = _position(updated)
    updated["status"] = _status(solver, final_board, final_previous)
    result = _feedback(updated, solver, correct, opponent_move, searched.reason)
    updated["feedback"] = result
    return updated, result


def reset_exercise(exercise: dict) -> dict:
    updated = deepcopy(exercise)
    updated["game"] = deepcopy(updated["initial_game"])
    updated["status"] = "active"
    updated["feedback"] = None
    return updated


def catalog() -> dict:
    with _statistics_lock:
        metrics = {"generated_in_this_process": _statistics["generated"],
                   "distinct_canonical_in_this_process": len(_statistics["canonical_seen"]),
                   "distinct_by_topic_in_this_process": {key: len(value) for key, value in _statistics["by_topic"].items()},
                   "validated_sample": deepcopy(VALIDATED_SAMPLE)}
    return {"version": 1, "topics": [{"id": key, "label": value[0], "description": value[1]} for key, value in TOPICS.items()],
            "levels": [{"value": key, "label": value} for key, value in LEVELS.items()], "metrics": metrics,
            "provenance": "原创参数化局部挑战，不是南京棋院教材原题或官方配套题。",
            "limits": "有限棋盘、有限搜索预算；不宣称无限题库。镜像、旋转、整体翻色不计作新结构。"}


def validate_batch(count: int = 200) -> dict:
    """Reproducible structural audit, including a full solved legal replay."""
    if type(count) is not int or not 1 <= count <= 2000:
        raise ValueError("批量核查数量须为 1 至 2000。")
    unique, by_topic, failures, successful, plies = set(), {key: set() for key in TOPICS}, [], 0, []
    for seed in range(count):
        topic = tuple(TOPICS)[seed % len(TOPICS)]
        level = 1 + (seed // len(TOPICS)) % 2
        try:
            exercise = generate_exercise(topic, level, seed)
            steps = 0
            while exercise["status"] == "active" and steps < 30:
                solution = solve_exercise(exercise)
                if solution["outcome"] != "win":
                    raise AssertionError("Published exercise no longer has a verified winning line")
                move = solution["move"]
                exercise, _ = attempt_exercise(exercise, move["x"], move["y"])
                replay(exercise["game"])
                steps += 1
            if exercise["status"] != "success":
                raise AssertionError("Verified line did not reach the stated target")
            unique.add(exercise["problem_key"])
            by_topic[topic].add(exercise["problem_key"])
            successful += 1
            plies.append(len(exercise["game"]["moves"]))
        except (ValueError, AssertionError) as exc:
            failures.append({"seed": seed, "topic": topic, "level": level, "error": str(exc)})
    return {"seed_count": count, "successful_complete_replays": successful, "distinct_canonical_problems": len(unique),
            "distinct_by_topic": {key: len(value) for key, value in by_topic.items()},
            "minimum_solution_plies": min(plies) if plies else None, "maximum_solution_plies": max(plies) if plies else None,
            "failures": failures, "deduplication": "D4 rotations/reflections + simultaneous color flip; seed/topic labels excluded"}


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="验证原创局部训练题的生成、去重与完整合法解题")
    parser.add_argument("--validate", type=int, default=200)
    arguments = parser.parse_args()
    print(json.dumps(validate_batch(arguments.validate), ensure_ascii=False, indent=2))
