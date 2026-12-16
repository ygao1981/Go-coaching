"""Small, deterministic Go rules core. Coordinates are top-left based (x, y).

This module checks legal play; it does not score Japanese life-and-death or
adjudicate seki, repetitions requiring a referee, or platform-specific rules.
Chinese mode uses positional superko; AGA uses situational superko.
"""

from __future__ import annotations

from copy import deepcopy
import math
from typing import Any, Iterable

COLORS = ("B", "W")
GTP_COLUMNS = "ABCDEFGHJKLMNOPQRST"
MAX_MOVES = 1000
RULES = ("chinese", "japanese", "aga")


class IllegalMove(ValueError):
    """A position or move cannot be represented under the selected rules."""


def opposite(color: str) -> str:
    if color not in COLORS:
        raise ValueError("棋子颜色必须是 B 或 W。")
    return "W" if color == "B" else "B"


def neighbors(x: int, y: int, size: int) -> Iterable[tuple[int, int]]:
    if x > 0:
        yield x - 1, y
    if x + 1 < size:
        yield x + 1, y
    if y > 0:
        yield x, y - 1
    if y + 1 < size:
        yield x, y + 1


def group_at(board: list[list[str | None]], x: int, y: int) -> tuple[set, set]:
    """Return connected stones and unique liberties, without changing board."""
    size = len(board)
    if not (0 <= x < size and 0 <= y < size) or board[y][x] is None:
        return set(), set()
    color = board[y][x]
    stones, liberties, pending = set(), set(), [(x, y)]
    while pending:
        point = pending.pop()
        if point in stones:
            continue
        stones.add(point)
        for nx, ny in neighbors(*point, size):
            if board[ny][nx] is None:
                liberties.add((nx, ny))
            elif board[ny][nx] == color and (nx, ny) not in stones:
                pending.append((nx, ny))
    return stones, liberties


def groups(board: list[list[str | None]], color: str | None = None) -> list[dict]:
    seen, result = set(), []
    for y, row in enumerate(board):
        for x, stone in enumerate(row):
            if stone is None or (color is not None and stone != color) or (x, y) in seen:
                continue
            stones, liberties = group_at(board, x, y)
            seen.update(stones)
            result.append({"color": stone, "stones": stones, "liberties": liberties})
    return result


def to_gtp(x: int | None, y: int | None, size: int) -> str:
    if x is None and y is None:
        return "pass"
    if type(x) is not int or type(y) is not int or not (0 <= x < size and 0 <= y < size):
        raise ValueError("落点坐标超出棋盘。")
    return f"{GTP_COLUMNS[x]}{size - y}"


def from_gtp(value: str, size: int, color: str = "B") -> dict:
    if not isinstance(value, str):
        raise ValueError("引擎落点格式无效。")
    value = value.strip().upper()
    if value == "PASS":
        return {"color": color, "x": None, "y": None}
    if len(value) < 2 or value[0] not in GTP_COLUMNS or not value[1:].isdigit():
        raise ValueError("引擎落点格式无效。")
    x, y = GTP_COLUMNS.index(value[0]), size - int(value[1:])
    if not (0 <= x < size and 0 <= y < size):
        raise ValueError("引擎落点超出棋盘。")
    return {"color": color, "x": x, "y": y}


def _point(move: dict, size: int, allow_pass: bool = True) -> tuple[int | None, int | None]:
    if type(size) is not int or not 2 <= size <= 19:
        raise IllegalMove("棋盘边长必须是 2 至 19 的整数。")
    if not isinstance(move, dict) or move.get("color") not in COLORS:
        raise IllegalMove("棋子颜色必须是 B 或 W。")
    if "x" not in move or "y" not in move:
        raise IllegalMove("落子需要同时提供横坐标和纵坐标。")
    x, y = move["x"], move["y"]
    if x is None and y is None and allow_pass:
        return None, None
    if type(x) is not int or type(y) is not int or not (0 <= x < size and 0 <= y < size):
        raise IllegalMove("落点坐标超出棋盘；停一手须将两个坐标都留空。")
    return x, y


def _board_key(board: list[list[str | None]]) -> tuple:
    return tuple(tuple(row) for row in board)


def _replay(game: dict, turn: int | None = None) -> tuple[dict, list[tuple], set, set]:
    if not isinstance(game, dict):
        raise ValueError("棋局数据格式无效。")
    size = game.get("size", 19)
    if type(size) is not int or not 2 <= size <= 19:
        raise ValueError("棋盘边长必须是 2 至 19 的整数。")
    rules = game.get("rules", "chinese")
    if rules not in RULES:
        raise ValueError("暂不支持这套围棋规则。")
    komi = game.get("komi", 7.5)
    if isinstance(komi, bool) or not isinstance(komi, (int, float)) or not math.isfinite(komi):
        raise ValueError("贴目须为有效数字。")
    if not -400 <= komi <= 400 or not float(komi * 2).is_integer():
        raise ValueError("贴目须为 -400 至 400 之间的整数或半整数，单位是目。")
    moves = game.get("moves", [])
    if not isinstance(moves, list) or len(moves) > MAX_MOVES:
        raise ValueError(f"每局最多支持 {MAX_MOVES} 手。")
    if turn is None:
        turn = len(moves)
    if type(turn) is not int or not 0 <= turn <= len(moves):
        raise ValueError("复盘手数超出范围。")
    initial = game.get("initial_stones", [])
    if not isinstance(initial, list) or len(initial) > size * size:
        raise ValueError("初始摆子格式无效。")
    board = [[None for _ in range(size)] for _ in range(size)]
    for stone in initial:
        x, y = _point(stone, size, allow_pass=False)
        if board[y][x] is not None:
            raise ValueError("初始摆子存在重复或冲突的落点。")
        board[y][x] = stone["color"]
    if any(not item["liberties"] for item in groups(board)):
        raise ValueError("初始摆子包含没有气的棋块，请核对棋谱或题目。")
    next_player = game.get("initial_player", "B")
    if next_player not in COLORS:
        raise ValueError("先行方必须是 B 或 W。")
    captures = {"B": 0, "W": 0}
    history = [_board_key(board)]
    positional = {history[0]}
    situational = {(history[0], next_player)}
    last_move, passes = None, 0
    for number, raw_move in enumerate(moves[:turn], start=1):
        try:
            x, y = _point(raw_move, size)
            color = raw_move["color"]
            if color != next_player:
                expected = "黑棋" if next_player == "B" else "白棋"
                raise IllegalMove(f"这一手应轮到{expected}。")
            if x is None:
                passes += 1
                captured_count = 0
            else:
                if board[y][x] is not None:
                    raise IllegalMove("这个交叉点已有棋子。")
                board[y][x] = color
                captured_count, inspected = 0, set()
                for nx, ny in neighbors(x, y, size):
                    if board[ny][nx] != opposite(color) or (nx, ny) in inspected:
                        continue
                    stones, liberties = group_at(board, nx, ny)
                    inspected.update(stones)
                    if not liberties:
                        for sx, sy in stones:
                            board[sy][sx] = None
                        captured_count += len(stones)
                _, own_liberties = group_at(board, x, y)
                if not own_liberties:
                    raise IllegalMove("这里是自杀禁着点：落子后本方棋块没有气。")
                key = _board_key(board)
                if rules == "japanese" and len(history) >= 2 and key == history[-2]:
                    raise IllegalMove("不能立即回提劫，请先在别处落子。")
                if rules == "chinese" and key in positional:
                    raise IllegalMove("这手会重复已经出现的棋盘局面，不符合所选位置重复限制。")
                if rules == "aga" and (key, opposite(color)) in situational:
                    raise IllegalMove("这手会重复相同棋盘及轮次，不符合 AGA 局面重复限制。")
                captures[color] += captured_count
                passes = 0
            next_player = opposite(color)
            key = _board_key(board)
            history.append(key)
            positional.add(key)
            situational.add((key, next_player))
            last_move = {"color": color, "x": x, "y": y, "captured": captured_count}
        except ValueError as exc:
            raise IllegalMove(f"第 {number} 手：{exc}") from exc
    return ({
        "board": board,
        "next_player": next_player,
        "captures": captures,
        "last_move": last_move,
        "move_number": turn,
        "consecutive_passes": passes,
    }, history, positional, situational)


def replay(game: dict, turn: int | None = None) -> dict:
    """Replay up to turn, rejecting invalid play. The input is never mutated."""
    return _replay(game, turn)[0]


def append_move(game: dict, move: dict) -> dict:
    """Return a new game containing one legal move. Preserve caller metadata."""
    if not isinstance(game, dict) or not isinstance(game.get("moves", []), list):
        raise ValueError("棋局数据格式无效。")
    if len(game.get("moves", [])) >= MAX_MOVES:
        raise ValueError(f"每局最多支持 {MAX_MOVES} 手。")
    x, y = _point(move, game.get("size", 19))
    clean = {"color": move["color"], "x": x, "y": y}
    if "comment" in move:
        if not isinstance(move["comment"], str):
            raise ValueError("棋谱注释必须是文本。")
        clean["comment"] = move["comment"][:8000]
    if "elapsed_seconds" in move:
        elapsed = move["elapsed_seconds"]
        if isinstance(elapsed, bool) or not isinstance(elapsed, (int, float)) or not math.isfinite(elapsed) or elapsed < 0:
            raise ValueError("用时须为不小于零的秒数。")
        clean["elapsed_seconds"] = elapsed
    updated = deepcopy(game)
    updated["moves"] = [*updated.get("moves", []), clean]
    updated["state"] = replay(updated)
    return updated
