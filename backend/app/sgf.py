"""Bounded SGF FF[3]/FF[4] reader/writer for a single Go main variation.

SGF can encode illegal games and arbitrary diagram edits. This importer only
accepts positions the application's Go core can replay. It never invents moves
to replace setup stones, converts komi units silently, or merges variations.
"""

from __future__ import annotations

import math
import re

from .core import MAX_MOVES, replay

MAX_SGF_BYTES = 262_144
MAX_NODES = 4096
MAX_DEPTH = 64
_PROPERTY_NAME = re.compile(r"[A-Z]+")


class SgfError(ValueError):
    pass


class _Reader:
    def __init__(self, source: str):
        self.source = source.lstrip("\ufeff")
        self.index = 0
        self.nodes = 0

    def space(self) -> None:
        while self.index < len(self.source) and self.source[self.index].isspace():
            self.index += 1

    def peek(self) -> str:
        self.space()
        return self.source[self.index:self.index + 1]

    def expect(self, value: str) -> None:
        if self.peek() != value:
            raise SgfError(f"SGF 结构不完整：第 {self.index + 1} 个字符附近应为 {value}。")
        self.index += 1

    def value(self) -> str:
        self.expect("[")
        output = []
        while self.index < len(self.source):
            char = self.source[self.index]
            self.index += 1
            if char == "]":
                return "".join(output).replace("\r\n", "\n").replace("\r", "\n")
            if char == "\\":
                if self.index >= len(self.source):
                    raise SgfError("SGF 转义字符后缺少内容。")
                char = self.source[self.index]
                self.index += 1
                if char in "\r\n":
                    if self.index < len(self.source) and self.source[self.index] in "\r\n" and self.source[self.index] != char:
                        self.index += 1
                    continue
            output.append(char)
        raise SgfError("SGF 属性缺少右方括号。")

    def node(self) -> dict[str, list[str]]:
        self.expect(";")
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise SgfError("SGF 节点过多，请只导出需要复盘的一局主分支。")
        properties = {}
        while self.peek() and self.peek() not in ";()":
            match = _PROPERTY_NAME.match(self.source, self.index)
            if not match:
                raise SgfError(f"SGF 属性名格式错误，位置 {self.index + 1}。")
            name = match.group(0)
            self.index += len(name)
            if name in properties:
                raise SgfError(f"同一 SGF 节点重复定义了 {name}。")
            values = []
            while self.peek() == "[":
                values.append(self.value())
            if not values:
                raise SgfError(f"SGF 属性 {name} 缺少方括号内容。")
            properties[name] = values
        return properties

    def tree(self, depth: int = 0) -> dict:
        if depth >= MAX_DEPTH:
            raise SgfError("SGF 变化图嵌套过深，请导出主分支。")
        self.expect("(")
        sequence = []
        while self.peek() == ";":
            sequence.append(self.node())
        if not sequence:
            raise SgfError("SGF 棋树中没有节点。")
        children = []
        while self.peek() == "(":
            children.append(self.tree(depth + 1))
        self.expect(")")
        return {"sequence": sequence, "children": children}


def _one(node: dict, name: str, default: str = "") -> str:
    values = node.get(name)
    if values is None:
        return default
    if len(values) != 1:
        raise SgfError(f"SGF 属性 {name} 应只有一个值。")
    return values[0]


def _simple(value: str) -> str:
    return " ".join(value.split())


def _coord(value: str, size: int, allow_pass: bool = False) -> tuple[int | None, int | None]:
    if allow_pass and value in ("", "tt") and size <= 19:
        return None, None
    if len(value) != 2 or not all("a" <= char <= "z" for char in value):
        raise SgfError(f"SGF 落点 {value!r} 格式无效。")
    x, y = ord(value[0]) - 97, ord(value[1]) - 97
    if not (x < size and y < size):
        raise SgfError(f"SGF 落点 {value!r} 超出 {size} 路棋盘。")
    return x, y


def _points(values: list[str], size: int) -> list[tuple[int, int]]:
    output, seen = [], set()
    for value in values:
        if ":" in value:
            parts = value.split(":")
            if len(parts) != 2:
                raise SgfError("SGF 压缩点列表格式无效。")
            x1, y1 = _coord(parts[0], size)
            x2, y2 = _coord(parts[1], size)
            if x2 < x1 or y2 < y1:
                raise SgfError("SGF 压缩点范围方向无效。")
            points = [(x, y) for y in range(y1, y2 + 1) for x in range(x1, x2 + 1)]
        else:
            points = [_coord(value, size)]
        for point in points:
            if point in seen:
                raise SgfError("SGF 初始摆子存在重复落点。")
            seen.add(point)
            output.append(point)
    return output


def _rules(value: str) -> str:
    key = re.sub(r"[\s_()]+", "", value).lower()
    known = {
        "chinese": "chinese", "chineserules": "chinese", "chinese2002": "chinese",
        "chinese:2002": "chinese", "chinese-kgs": "chinese", "chinese-ogs": "chinese",
        "中国": "chinese", "中国规则": "chinese", "chinarules": "chinese",
        "japanese": "japanese", "japaneserules": "japanese", "japanese1989": "japanese",
        "japanese:1989": "japanese", "日本": "japanese", "日本规则": "japanese",
        "aga": "aga", "agarules": "aga",
    }
    if key not in known:
        raise SgfError(f"暂不支持 SGF 规则 {value!r}，请确认规则后重新导出。")
    return known[key]


def parse_sgf(text: str) -> dict:
    if not isinstance(text, str) or not text.lstrip("\ufeff").strip():
        raise SgfError("请提供非空 SGF 棋谱文本。")
    if len(text.encode("utf-8")) > MAX_SGF_BYTES:
        raise SgfError("SGF 超过 256 KB，请导出单局主分支。")
    reader = _Reader(text)
    collection = []
    while reader.peek():
        collection.append(reader.tree())
    warnings = []
    if len(collection) > 1:
        warnings.append("文件包含多局棋谱，当前只导入第一局。请保留原始文件。")
    mainline, branch = [], collection[0]
    while branch:
        mainline.extend(branch["sequence"])
        if len(branch["children"]) == 1:
            # One subtree can merely continue a line; still preserve its nodes.
            branch = branch["children"][0]
        elif branch["children"]:
            warnings.append("棋谱含变化图，当前导入第一条主分支；其他变化仍在原始 SGF 中。")
            branch = branch["children"][0]
        else:
            branch = None
    root = mainline[0]
    if _one(root, "GM", "1") != "1":
        raise SgfError("这个 SGF 文件不是围棋棋谱。")
    if _one(root, "FF", "4") not in ("3", "4"):
        raise SgfError("暂只支持 SGF FF[3] 和 FF[4] 格式。")
    size_value = _one(root, "SZ", "19")
    if ":" in size_value:
        raise SgfError("暂不支持矩形棋盘。")
    try:
        size = int(size_value)
    except ValueError as exc:
        raise SgfError("SGF 棋盘大小格式无效。") from exc
    if not 2 <= size <= 19:
        raise SgfError("暂只支持 2 至 19 路棋盘。")
    if "SZ" not in root:
        warnings.append("棋谱未写棋盘大小，按 SGF 默认的 19 路导入。")
    rule_text = _one(root, "RU", "Chinese")
    rules = _rules(rule_text)
    if "RU" not in root:
        warnings.append("棋谱未注明规则，暂按中国规则（位置重复限制）导入，请核实。")
    elif rules == "chinese":
        warnings.append("本应用中国规则使用位置重复限制；平台特殊循环裁定可能不同。")
    komi_text = _one(root, "KM", "6.5" if rules == "japanese" else "7.5")
    try:
        komi = float(komi_text)
    except ValueError as exc:
        raise SgfError("SGF 贴目格式无效，单位必须是目。") from exc
    if not math.isfinite(komi) or not -400 <= komi <= 400:
        raise SgfError("SGF 贴目超出支持范围。")
    if not float(komi * 2).is_integer():
        raise SgfError(f"SGF 贴目 {komi_text} 不是整数或半整数。请核实来源使用“子”还是“目”；程序不会自动换算。")
    if "KM" not in root:
        warnings.append(f"棋谱未注明贴目，暂用 {komi:g} 目，请核实。")
    initial, occupied = [], set()
    for prop, color in (("AB", "B"), ("AW", "W"), ("AE", None)):
        for x, y in _points(root.get(prop, []), size):
            if (x, y) in occupied:
                raise SgfError("SGF 初始摆子的 AB、AW、AE 存在冲突。")
            occupied.add((x, y))
            if color:
                initial.append({"color": color, "x": x, "y": y})
    try:
        handicap = int(_one(root, "HA", "0"))
    except ValueError as exc:
        raise SgfError("SGF 让子数量格式无效。") from exc
    if handicap < 0 or handicap == 1 or handicap > size * size:
        raise SgfError("SGF 让子数量无效。")
    if handicap >= 2 and (len([stone for stone in initial if stone["color"] == "B"]) != handicap or any(stone["color"] == "W" for stone in initial)):
        raise SgfError("SGF 的 HA 让子数量与 AB 初始黑子不一致；不能猜测让子位置。")
    moves = []
    annotation_seen = False
    for index, node in enumerate(mainline):
        if index > 0 and any(prop in node for prop in ("AB", "AW", "AE", "PL")):
            raise SgfError("棋谱在中盘修改摆子或轮次，暂不支持直接导入。请导出连续对局主分支。")
        if index > 0 and any(prop in node for prop in ("SZ", "GM", "RU", "KM", "HA")):
            raise SgfError("棋谱在中盘修改了棋盘或规则设置。")
        colors = [color for color in ("B", "W") if color in node]
        if len(colors) > 1:
            raise SgfError("同一个 SGF 节点不能同时出现黑白两手。")
        if colors:
            if any(prop in node for prop in ("AB", "AW", "AE")):
                raise SgfError("同一个 SGF 节点不能同时摆子和落子。")
            color = colors[0]
            x, y = _coord(_one(node, color), size, allow_pass=True)
            move = {"color": color, "x": x, "y": y}
            if "C" in node:
                move["comment"] = _one(node, "C")[:8000]
            moves.append(move)
            if len(moves) > MAX_MOVES:
                raise SgfError(f"每局最多支持 {MAX_MOVES} 手。")
        annotation_seen |= any(prop in node for prop in ("LB", "TR", "SQ", "CR", "MA", "AR", "LN", "TB", "TW"))
    if annotation_seen:
        warnings.append("棋盘图形标记和终局划地未导入；落子与落子注释已保留。")
    initial_player = _one(root, "PL", "")
    if initial_player and initial_player not in ("B", "W"):
        raise SgfError("SGF 的 PL 先行方必须为 B 或 W。")
    if not initial_player:
        initial_player = "W" if handicap >= 2 else (moves[0]["color"] if moves else "B")
        if initial_player == "W" and handicap == 0:
            warnings.append("棋谱未写先行方，按首手记录采用白先。")
    game = {
        "size": size, "komi": komi, "rules": rules,
        "moves": moves, "initial_stones": initial, "initial_player": initial_player,
        "title": _simple(_one(root, "GN", "导入的棋谱")) or "导入的棋谱",
        "black_name": _simple(_one(root, "PB", "黑方")),
        "white_name": _simple(_one(root, "PW", "白方")),
        "result": _simple(_one(root, "RE", "")),
        "warnings": list(dict.fromkeys(warnings)),
        "handicap": handicap,
        "sgf_root_comment": _one(root, "C", "")[:8000] if not any(c in root for c in ("B", "W")) else "",
    }
    replay(game)
    return game


def _escape(value: object) -> str:
    return str(value).replace("\\", "\\\\").replace("]", "\\]").replace("\r\n", "\n").replace("\r", "\n")


def export_sgf(game: dict) -> str:
    replay(game)
    size = game.get("size", 19)
    rule_name = {"chinese": "Chinese", "japanese": "Japanese", "aga": "AGA"}[game.get("rules", "chinese")]
    root = ["(;GM[1]FF[4]CA[UTF-8]AP[GoCoaching:1.0]", f"SZ[{size}]RU[{rule_name}]KM[{float(game.get('komi', 7.5)):g}]", f"PL[{game.get('initial_player', 'B')}]"]
    for prop, key in (("GN", "title"), ("PB", "black_name"), ("PW", "white_name"), ("RE", "result"), ("C", "sgf_root_comment")):
        if game.get(key):
            root.append(f"{prop}[{_escape(game[key])}]")
    if game.get("handicap", 0) >= 2:
        root.append(f"HA[{int(game['handicap'])}]")
    for color, prop in (("B", "AB"), ("W", "AW")):
        stones = [stone for stone in game.get("initial_stones", []) if stone["color"] == color]
        if stones:
            root.append(prop + "".join(f"[{chr(97 + stone['x'])}{chr(97 + stone['y'])}]" for stone in stones))
    for move in game.get("moves", []):
        coord = "" if move["x"] is None else chr(97 + move["x"]) + chr(97 + move["y"])
        root.append(f";{move['color']}[{coord}]")
        if move.get("comment"):
            root.append(f"C[{_escape(move['comment'])}]")
    root.append(")\n")
    return "".join(root)
