"""Short, grounded live coaching from the child's fixed colour.

Every claimed liberty/capture/connection is derived from the recorded board.
Strategic intent is explicitly a possibility. A liberty count is not a proof
of life, death, a capturing-race result, or a globally best move.
"""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json

from .analysis import analyze_position
from .core import append_move, group_at, groups, neighbors, opposite, replay, to_gtp

LESSON = {
    "topic": "semeai", "title": "对杀：先数气，再看次序",
    "source": "按家长提供的第10单元主题设计；原创讲解，未核对教材原文。",
}


def _points(points):
    return [{"x": x, "y": y} for x, y in sorted(points, key=lambda p: (p[1], p[0]))]


def _name(group, size):
    x, y = min(group["stones"], key=lambda p: (p[1], p[0]))
    return to_gtp(x, y, size)


def _coordinates(points, size, limit=8):
    result = [to_gtp(x, y, size) for x, y in sorted(points, key=lambda p: (p[1], p[0]))]
    return "、".join(result[:limit]) + ("等" if len(result) > limit else "")


def _serialized_group(group, size):
    return {"color": group["color"], "anchor": _name(group, size),
            "stones": _points(group["stones"]), "liberties": _points(group["liberties"]),
            "liberty_count": len(group["liberties"])}


def position_key(game, turn):
    fields = {key: game.get(key) for key in ("size", "komi", "rules", "initial_stones", "initial_player", "player_color")}
    fields["moves"] = game.get("moves", [])[:turn]
    return hashlib.sha256(json.dumps(fields, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:24]


def _race(board, child, last, size):
    """Describe a nearby pair, without silently applying a no-eyes formula."""
    own, other = groups(board, child), groups(board, opposite(child))
    pairs = []
    for a in own:
        boundary = {p for stone in a["stones"] for p in neighbors(*stone, size)}
        for b in other:
            # The lesson applies to nearby weak groups. Broad settled groups
            # with many liberties must not be called a capturing race.
            if len(a["liberties"]) > 6 or len(b["liberties"]) > 6:
                continue
            common = a["liberties"] & b["liberties"]
            if not (boundary & b["stones"] or common):
                continue
            near_last = bool(last and last.get("x") is not None and
                             (last["x"], last["y"]) in (a["stones"] | b["stones"]))
            pairs.append((not near_last, len(a["liberties"]) + len(b["liberties"]),
                          _name(a, size), _name(b, size), a, b, common))
    if not pairs:
        return None
    _, _, _, _, a, b, common = min(pairs, key=lambda x: x[:4])
    return {
        "child": _serialized_group(a, size), "opponent": _serialized_group(b, size),
        "shared": _points(common), "shared_count": len(common),
        "child_exclusive": _points(a["liberties"] - common),
        "opponent_exclusive": _points(b["liberties"] - common),
        "notice": "这是当前相邻棋块的气，不等于完整对杀结果。还要检查眼、接不归、提子后增气、逃出和劫。",
    }


def _move_effects(position, state, move, child):
    """Useful, factual descriptions of a legal candidate, never fake score."""
    try:
        updated = append_move(position, move)
    except ValueError:
        return None
    after = updated["state"]
    captured = after["captures"][child] - state["captures"][child]
    parts, saved = [], 0
    if captured:
        parts.append(f"落下后可立即提走 {captured} 颗对方棋子")
    for group in groups(state["board"], child):
        if len(group["liberties"]) != 1:
            continue
        x, y = next(iter(group["stones"]))
        if after["board"][y][x] == child:
            _, liberties = group_at(after["board"], x, y)
            if len(liberties) > 1:
                saved += len(group["stones"])
                parts.append(f"让 {_name(group, position['size'])} 一块从 1 气变成 {len(liberties)} 气")
    if move["x"] is None:
        parts.append("停一手，棋盘上的气数保持不变；先确认没有紧急问题")
        own_libs, self_atari = 0, False
    else:
        x, y = move["x"], move["y"]
        stones, liberties = group_at(after["board"], x, y)
        own_libs, self_atari = len(liberties), len(liberties) == 1
        connected = sum(bool(g["stones"] & stones) for g in groups(state["board"], child))
        if connected >= 2:
            parts.append(f"把原先 {connected} 块自己的棋直接连成一块")
        if self_atari:
            parts.append("但落子所在棋块只剩 1 气，要继续验算对方能否提走")
        elif not parts:
            parts.append(f"落子所在棋块有 {own_libs} 口气，仍需比较对方下一手")
    score = captured * 8 + saved * 10 + min(own_libs, 5) - (20 if self_atari else 0)
    still_atari = sum(len(g["stones"]) for g in groups(after["board"], child) if len(g["liberties"]) == 1)
    if still_atari and not self_atari:
        parts.append(f"但己方仍有 {still_atari} 颗子所在棋块只剩 1 气，要验算对方的直接提子")
    return {"reason": "；".join(parts[:3]) + "。", "score": score,
            "immediate_captures": captured, "rescued_stones": saved, "self_atari": self_atari,
            "still_atari": still_atari}


def _local_candidates(position, state, child):
    """Small local alternatives. These are legal examples, not engine rankings."""
    size, board = position["size"], state["board"]
    points = set()
    for g in groups(board):
        if len(g["liberties"]) <= 2:
            points.update(g["liberties"])
    last = state["last_move"]
    if last and last.get("x") is not None:
        x, y = last["x"], last["y"]
        for dx, dy in ((-2, 0), (2, 0), (0, -2), (0, 2), (-1, -1), (1, 1), (-1, 1), (1, -1)):
            if 0 <= x + dx < size and 0 <= y + dy < size:
                points.add((x + dx, y + dy))
    if not points:
        margin = 3 if size >= 13 else 2
        points.update(((margin, margin), (size - 1 - margin, margin),
                       (margin, size - 1 - margin), (size - 1 - margin, size - 1 - margin)))
    ranked = []
    for x, y in sorted(points):
        if board[y][x] is not None:
            continue
        move = {"color": child, "x": x, "y": y}
        effect = _move_effects(position, state, move, child)
        if effect:
            ranked.append({"move": move, "coordinate": to_gtp(x, y, size),
                           "reason": effect["reason"], "pv": [], "_score": effect["score"],
                           "_still_atari": effect["still_atari"]})
    if any(len(g["liberties"]) == 1 for g in groups(board, child)) and any(c["_still_atari"] == 0 for c in ranked):
        # Never pad a second example with a move which simply leaves an atari
        # unanswered when this local module already found a direct escape.
        ranked = [c for c in ranked if c["_still_atari"] == 0]
    ranked.sort(key=lambda c: (-c["_score"], c["coordinate"]))
    return [{k: v for k, v in c.items() if not k.startswith("_")} for c in ranked[:2]]


def coach_position(game: dict, turn: int | None = None, stage: str = "question", deep: bool = False,
                   level: str = "3k") -> dict:
    if stage not in ("question", "hint", "options"):
        raise ValueError("请选择先思考、给提示或比较办法。")
    turn = len(game.get("moves", [])) if turn is None else turn
    state = replay(game, turn)
    child = game.get("player_color", "B")
    if child not in ("B", "W"):
        raise ValueError("请先确认孩子执黑还是执白。")
    other, size, board = opposite(child), game["size"], state["board"]
    last = state["last_move"]
    event = "start" if last is None else "child_move" if last["color"] == child else "opponent_move"
    own, opponents = groups(board, child), groups(board, other)
    endangered = sorted((g for g in own if len(g["liberties"]) == 1), key=lambda g: (-len(g["stones"]), _name(g, size)))
    facts, evidence, actions = [], [], []
    actor = "你" if event == "child_move" else "对手"
    result = {
        "game_id": game.get("id"), "position_key": position_key(game, turn), "turn": turn,
        "child_color": child, "next_player": state["next_player"], "event": event,
        "stage": stage, "engine": "local", "engine_label": "局面证据讲解", "verified": False,
        "candidates": [], "candidate_source": "none", "root": None, "warnings": [], "lesson": deepcopy(LESSON),
    }
    position = deepcopy(game)
    position["moves"] = position.get("moves", [])[:turn]
    position.pop("state", None)
    if last:
        before = replay(game, turn - 1)
        coord = to_gtp(last["x"], last["y"], size)
        evidence.append(f"第 {turn} 手，{actor}{'停了一手' if coord == 'pass' else '落在 ' + coord}。")
        if last["captured"]:
            text = f"{actor}这手提走了 {last['captured']} 颗{'对方' if event == 'child_move' else '你的'}棋子。"
            evidence.append(text)
            facts.append({"kind": "capture", "text": text, "points": []})
            actions.append("完成提子，并改变了附近棋块的气")
        if last["x"] is not None:
            last_points, last_libs = group_at(board, last["x"], last["y"])
            before_actor = groups(before["board"], last["color"])
            merged = [g for g in before_actor if g["stones"] & last_points]
            if len(merged) >= 2:
                text = f"{actor}把原先 {len(merged)} 块棋直接连成了一块，现在共有 {len(last_libs)} 口气。"
                evidence.append(text)
                facts.append({"kind": "connect", "text": text, "points": _points(last_points)})
                actions.append("连接分开的棋块")
            rescued = [g for g in merged if len(g["liberties"]) == 1 and len(last_libs) > 1]
            if rescued:
                text = f"{actor}原来被叫吃的棋现在有 {len(last_libs)} 口气。"
                evidence.append(text)
                facts.append({"kind": "escape", "text": text, "points": _points(last_libs)})
                actions.append("给被叫吃的棋延气")
            reduced = []
            victim = opposite(last["color"])
            for old in groups(before["board"], victim):
                survivors = {(x, y) for x, y in old["stones"] if board[y][x] == victim}
                if not survivors:
                    continue
                x, y = next(iter(survivors))
                stones, liberties = group_at(board, x, y)
                if len(liberties) < len(old["liberties"]):
                    new = {"stones": stones, "liberties": liberties, "color": victim}
                    name = _name(new, size)
                    whose = "你的" if victim == child else "对方的"
                    text = f"{whose} {name} 一块从 {len(old['liberties'])} 气减到 {len(liberties)} 气。"
                    reduced.append((len(liberties), name, text, stones))
            for count, name, text, stones in sorted(reduced, key=lambda r: r[:2])[:3]:
                evidence.append(text)
                facts.append({"kind": "atari" if count == 1 else "liberty_reduction", "text": text, "points": _points(stones)})
            if reduced:
                actions.append("紧气" + ("并形成叫吃" if any(c == 1 for c, *_ in reduced) else "，向附近棋块施压"))
            if len(last_libs) == 1:
                text = f"{actor}刚下的棋所在棋块只有 1 口气，这口气在 {_coordinates(last_libs, size)}。"
                evidence.append(text)
                facts.append({"kind": "last_group_atari", "text": text, "points": _points(last_libs)})
            if not actions and merged:
                text = f"{actor}把新子接到原有棋块，现在这块共有 {len(last_points)} 颗子、{len(last_libs)} 口气。"
                evidence.append(text)
                facts.append({"kind": "extension", "text": text, "points": _points(last_points)})
                actions.append(f"延伸原有棋块；落子后这块有 {len(last_libs)} 口气")
            if not actions:
                x, y = last["x"], last["y"]
                enemy_near = any(board[ny][nx] == victim for nx, ny in neighbors(x, y, size))
                diagonal = any(0 <= x+dx < size and 0 <= y+dy < size and before["board"][y+dy][x+dx] == last["color"] and (x+dx,y+dy) not in last_points
                               for dx, dy in ((-1,-1),(-1,1),(1,-1),(1,1)))
                edge_x, edge_y = min(x, size-1-x), min(y, size-1-y)
                if enemy_near:
                    actions.append("贴近另一方棋子，可能准备接触战；目前不能只凭接触判断好坏")
                elif diagonal:
                    actions.append("与原有棋形成斜向联系；斜邻还没有直接连成一块，要留意断点")
                elif edge_x <= 3 and edge_y <= 3:
                    corner = ("左" if x < size/2 else "右") + ("上" if y < size/2 else "下")
                    actions.append(f"在{corner}角附近占位，可能为做眼、围空或接近角部棋子作准备")
                elif min(edge_x, edge_y) <= 3:
                    actions.append("沿棋盘边上展开，可能扩展空间或靠近已有棋块")
                else:
                    actions.append("向中腹发展，可能兼顾联络和影响；需要结合后续着法验证")
        else:
            actions.append("暂时不在棋盘落子；这不自动表示认输或局面已定")
    else:
        evidence.append(f"孩子执{'黑' if child == 'B' else '白'}，目前轮到{'黑' if state['next_player'] == 'B' else '白'}棋。")

    race = _race(board, child, last, size)
    for g in endangered[:3]:
        text = f"你的 {_name(g, size)} 一块只有 1 口气。"
        if not any(f["kind"] == "atari" and set((p["x"], p["y"]) for p in f["points"]) == g["stones"] for f in facts):
            facts.append({"kind": "atari", "text": text, "points": _points(g["stones"])})

    if event == "child_move":
        headline = "先看你这手改变了什么"
        summary = " ".join(evidence[1:3]) or "这一手已经记下。先看看对方会怎样回应，我们再接着想。"
        if endangered:
            name = _name(endangered[0], size)
            question = f"你的 {name} 一块仍然只有一口气。你能看出对方下一手可能威胁哪里吗？"
            hints = ["先把这块棋最后一口气找出来，再检查对方在这里落子是否合法。", "现在轮对方下，不急着再摆自己的下一手。"]
        else:
            question = "你准备怎样解释刚才这手？是照顾自己的棋，还是给对方提出了问题？"
            hints = ["先说一个棋盘上真实发生的变化。", "记下对手的回应后，再检查原先的想法是否成立。"]
        summary += " 现在等对手落子。"
    elif endangered:
        g = endangered[0]
        name = _name(g, size)
        headline = "先看被叫吃的棋"
        summary = f"你的 {name} 一块有 {len(g['stones'])} 颗子，只剩 1 口气。先检查能否解除眼前威胁。"
        question = f"请找出 {name} 这块棋的最后一口气。延长、连接、提对方，哪种办法值得先试？"
        hints = [f"这块棋最后一口气在 {_coordinates(g['liberties'], size)}。但只向这里延长不一定能安全。",
                 "分别检查：能否提走紧邻的对方棋？能否连接到自己的另一块？每种办法都再数一次气。"]
    elif race:
        a, b = race["child"], race["opponent"]
        headline = "这处可以练习对杀的思路"
        summary = f"你的 {a['anchor']} 一块有 {a['liberty_count']} 气，对方 {b['anchor']} 一块有 {b['liberty_count']} 气，其中 {race['shared_count']} 口是公气。"
        question = f"先找出 {a['anchor']} 和 {b['anchor']} 两块棋各自的独有气，再想紧外气与填公气有什么不同？"
        hints = [f"你的独有气有 {len(race['child_exclusive'])} 口，对方独有气有 {len(race['opponent_exclusive'])} 口。公气两边都要数，但每块棋内只数一次。",
                 "先试紧对方独有气，再试填公气。每走一步都重新数气，并检查对方能否提子、连接或逃出。",
                 "不能只用“谁的气多”宣布胜负。有眼、劫、接不归或提子后增气时，要逐步验算。"]
    elif event == "start":
        headline = "先确认执棋颜色，慢慢来"
        summary = f"你执{'黑' if child == 'B' else '白'}棋。家长把双方落子依次记到这里，我会在对手每次落子后一起分析。"
        question = "下棋前记住三个检查：我的棋安全吗？对手改变了什么？我准备哪两个办法？"
        hints = ["先找到自己的棋，再观察对方刚下的位置。", "如果不确定，先讲出一个看得见的变化，不用急着猜对手所有计划。"]
    else:
        headline = "先观察，再决定要不要跟着应"
        summary = "对手这步可能在" + "；".join(actions[:2]) + "。" if actions else "先看双方附近棋块有没有新的变化。"
        question = "我的棋有马上要被提的危险吗？如果没有，局部应一手和去别处发展，哪个更符合自己的计划？"
        hints = ["先检查附近棋块的气和连接。没有新叫吃，也不能直接认定所有棋都安全。",
                 "提出两个候选，再各想一步对方最直接的应对。考虑别处的大场时，也要确认局部可以暂时放下。"]

    intent_text = ("你这步实际作用是" if event == "child_move" else "对手这步可能在") + "；".join(actions[:3]) + "。" if actions else "先把实际落子记下来，再根据局面分析。"
    result.update(headline=headline, summary=summary, question=question, questions=[question], hints=hints,
                  intent={"text": intent_text, "evidence": evidence,
                          "uncertainty": "棋盘变化可核对；对手的真实想法无法直接知道，战略意图属于推测。"},
                  facts=facts, race=race, observations=[f["text"] for f in facts],
                  threats=[{**_serialized_group(g, size), "kind": "child_atari"} for g in endangered])

    # KataGo's candidates belong to the side to move. Never relabel white's
    # reply as a black child's suggestion after the child has just played.
    if state["next_player"] == child and event != "child_move":
        if deep:
            # Search candidates internally even at the question stage. The
            # coordinates remain hidden until the learner requests options.
            analysis = analyze_position(position, turn, level, True)
            result.update(engine=analysis["engine"], engine_label=analysis["engine_label"],
                          verified=analysis["verified"], root=analysis.get("root"),
                          warnings=analysis.get("warnings", []))
            if analysis.get("verified") and analysis.get("candidates"):
                top = analysis["candidates"][0].get("move", {})
                if top.get("color") == child and top.get("x") is not None and last and last.get("x") is not None:
                    distance = max(abs(top["x"] - last["x"]), abs(top["y"] - last["y"]))
                    if distance > 5 and not endangered:
                        note = "本次引擎搜索把别处的着法排在前面。可以同时考虑脱先，不过仍要核对局部后续。"
                        result["question"] = result["questions"][0] = "如果不跟着应，对方下一手能得到什么？别处有没有更值得先下的一手？"
                    else:
                        note = "本次引擎优先候选靠近刚才的落子区域，可以先比较局部应对。" if distance <= 3 else "本次引擎给出了需要比较的候选，可以打开“比较办法”逐步试下。"
                    result["engine_guidance"] = note
                    result["hints"] = [*result["hints"], note]
            if stage == "options" and analysis.get("verified"):
                candidates = []
                for raw in analysis.get("candidates", [])[:3]:
                    if raw.get("move", {}).get("color") != child:
                        continue
                    effect = _move_effects(position, state, raw["move"], child)
                    if effect:
                        c = deepcopy(raw)
                        c["reason"] = "引擎建议比较此处。" + effect["reason"]
                        candidates.append(c)
                result["candidates"] = candidates
        if stage == "options" and not result["candidates"]:
            result["candidates"] = _local_candidates(position, state, child)
            result["candidate_source"] = "local"
            result["warnings"] = [*result["warnings"], "这些是通过合法性检查的局部练习选点，未证明是全局最优。需要深入比较时请启用 KataGo。"]
            if result["verified"]:
                # Defensive: do not label fallback examples as engine choices.
                result["engine_label"] = "KataGo 局面估计 · 选点为局部示例"
        else:
            result["candidate_source"] = ("katago" if result["verified"] else "local") if result["candidates"] else "none"
    elif deep:
        result["warnings"].append("现在轮对手走；本次只反馈孩子这一手的变化，不提供对手的候选当作孩子的建议。")

    # Spoken content is short and has one question. Details stay readable on
    # the card. Stage buttons reveal extra information without a forced wait.
    speech = summary
    if event == "opponent_move" and actions and intent_text not in summary and summary != intent_text:
        # Include the opponent's actual local purpose in the spoken lesson as
        # well as on the card. Avoid repeating the generic opening paragraph.
        if endangered or race:
            speech = intent_text + " " + summary
    if stage == "hint":
        speech = hints[0] + " " + (hints[1] if len(hints) > 1 else "")
        if result.get("engine_guidance"):
            speech += " " + result["engine_guidance"]
    elif stage == "options" and result["candidates"]:
        selected = result["candidates"][:2]
        speech = "我们比较两个办法。" if len(selected) == 2 else "先看这个办法。"
        if result["candidate_source"] == "local":
            speech = "先比较局部的气和提子，还没有算清全盘。" + speech
        speech += " ".join(f"{c['coordinate']}，{c['reason']}" for c in selected)
        speech += " 你想先试哪一个？"
    else:
        if result.get("engine_guidance"):
            speech += " " + result["engine_guidance"]
        speech += " " + result["question"]
    result["speech_text"] = speech
    return result
