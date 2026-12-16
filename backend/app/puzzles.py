"""Original small exercises. These are elementary practice, not a dan-level bank."""
from copy import deepcopy


def stone(color: str, x: int, y: int) -> dict:
    return {"color": color, "x": x, "y": y}


PUZZLES = [
    {
        "id": "capture-one", "title": "先数一数它的气", "category": "数气与提子", "level": "基础", "size": 9,
        "initial_stones": [stone("W", 4, 4), stone("B", 3, 4), stone("B", 4, 3), stone("B", 5, 4)],
        "to_play": "B", "prompt": "黑先。白棋只有一口气。在哪儿落子能提走它？",
        "solutions": [[4, 5]], "hint": "气是棋子上下左右相邻的空点。斜着不算。",
        "explanation": "落在 E4，填住白子的最后一口气。先提掉无气的白子，再检查黑棋的气。",
    },
    {
        "id": "capture-chain", "title": "连在一起，一起数气", "category": "数气与提子", "level": "基础", "size": 9,
        "initial_stones": [stone("W", 3, 4), stone("W", 4, 4), stone("B", 2, 4), stone("B", 3, 3), stone("B", 3, 5), stone("B", 4, 3), stone("B", 5, 4)],
        "to_play": "B", "prompt": "黑先。两颗连在一起的白棋共用气，找出最后一口气。",
        "solutions": [[4, 5]], "hint": "把两颗白棋看成一个整体，不要把它们之间的连接点算成气。",
        "explanation": "E4 是这整块白棋唯一的气。这一手会提走两颗白子。",
    },
    {
        "id": "escape-atari", "title": "先照顾自己的棋", "category": "己方安全", "level": "基础", "size": 9,
        "initial_stones": [stone("B", 4, 4), stone("W", 3, 4), stone("W", 4, 3), stone("W", 5, 4)],
        "to_play": "B", "prompt": "黑先。中间黑棋被叫吃。哪一步能让它直接长出更多气？",
        "solutions": [[4, 5]], "hint": "先找到这颗黑棋唯一的气，再看沿着这个方向长出后有没有空间。",
        "explanation": "E4 把黑棋向下长出，气从一口增加为三口。还要继续观察后续，不等于已经无条件做活。",
    },
    {
        "id": "edge-capture", "title": "边上少了一个方向", "category": "数气与提子", "level": "基础", "size": 9,
        "initial_stones": [stone("W", 0, 4), stone("B", 0, 3), stone("B", 1, 4)],
        "to_play": "B", "prompt": "黑先。白子在棋盘边上。哪一点是它最后一口气？",
        "solutions": [[0, 5]], "hint": "棋盘外不是气。边上的棋子最多只有三个相邻方向。",
        "explanation": "A4 是这颗白子的最后一口气。边角处更要认真数气。",
    },
    {
        "id": "corner-capture", "title": "角上的最后一口气", "category": "数气与提子", "level": "基础", "size": 9,
        "initial_stones": [stone("W", 0, 0), stone("B", 1, 0)],
        "to_play": "B", "prompt": "黑先。角上的白棋只剩一口气，找出它。",
        "solutions": [[0, 1]], "hint": "角上只有两个相邻方向。右边已经被黑棋占了。",
        "explanation": "A8 填住最后一口气，提掉角上的白棋。",
    },
    {
        "id": "connect-groups", "title": "先连起来，再想进攻", "category": "连接与断点", "level": "基础", "size": 9,
        "initial_stones": [stone("B", 3, 4), stone("B", 5, 4), stone("W", 4, 3), stone("W", 4, 5)],
        "to_play": "B", "prompt": "黑先。只下一手，怎样把左右两颗黑棋直接连成一块？",
        "solutions": [[4, 4]], "hint": "黑棋之间隔着一个空点。落子后要上下左右直接相连。",
        "explanation": "E5 直接连接左右两颗黑棋。连接以后仍要检查整块棋的气和外面的白棋。",
    },
    {
        "id": "white-capture", "title": "换个颜色也会数", "category": "数气与提子", "level": "基础", "size": 9,
        "initial_stones": [stone("B", 5, 5), stone("W", 4, 5), stone("W", 5, 4), stone("W", 6, 5)],
        "to_play": "W", "prompt": "白先。黑棋只剩一口气，找出能提子的落点。",
        "solutions": [[5, 6]], "hint": "从要被提走的黑棋出发，检查上下左右。",
        "explanation": "F3 填住黑棋最后一口气。这道题只检查提子，不比较全局大小。",
    },
    {
        "id": "connect-to-safety", "title": "把受攻的棋接回去", "category": "己方安全", "level": "基础", "size": 9,
        "initial_stones": [stone("B", 4, 4), stone("B", 4, 6), stone("B", 5, 6), stone("W", 3, 4), stone("W", 4, 3), stone("W", 5, 4)],
        "to_play": "B", "prompt": "黑先。上面的黑子被叫吃，哪一步能把它接到下面的黑棋？",
        "solutions": [[4, 5]], "hint": "这手既要占住上面黑子的唯一气，也要与下面的黑棋直接相连。",
        "explanation": "E4 把上下两块黑棋连接。连接后一起数整块棋的气。",
    },
]


def public_puzzle(puzzle: dict) -> dict:
    return {k: deepcopy(v) for k, v in puzzle.items() if k not in {"solutions", "explanation", "hint"}}


def find_puzzle(puzzle_id: str) -> dict | None:
    return next((p for p in PUZZLES if p["id"] == puzzle_id), None)
