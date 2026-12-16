"""Evidence-based coaching and an optional persistent KataGo JSON adapter.

No language model is used to invent Go evaluation. Local observations concern
liberties, captures and connections only. Score and win rate are returned only
after a validated KataGo response, always from Black's perspective.

Protocol: https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md
Choose a published build for your hardware (see docs/KATAGO_WINDOWS.md).
Install a compatible network model separately.
"""

from __future__ import annotations

import atexit
from collections import OrderedDict, deque
from copy import deepcopy
from dataclasses import dataclass
import json
import logging
import math
import os
from pathlib import Path
import queue
import shutil
import subprocess
import threading
import time
import uuid

from .core import append_move, from_gtp, group_at, groups, neighbors, opposite, replay, to_gtp

LOGGER = logging.getLogger(__name__)
MAX_OUTPUT_LINE = 1_048_576
MAX_CACHE = 128


class EngineUnavailable(RuntimeError):
    """Safe, user-facing explanation; private engine stderr stays on server."""


@dataclass(frozen=True)
class _Settings:
    binary: str
    model: str
    config: str
    visits: int
    timeout: float
    fingerprint: tuple = ()


def _settings() -> tuple[_Settings | None, bool, str]:
    values = [os.environ.get(name, "").strip() for name in ("KATAGO_BIN", "KATAGO_MODEL", "KATAGO_CONFIG")]
    configured = all(values)
    if not any(values):
        return None, False, "未配置 KataGo，目前提供基础规则教学。"
    if not configured:
        return None, False, "KataGo 配置不完整，请在服务器补齐程序、模型和配置文件。"
    binary = shutil.which(values[0])
    if not binary:
        return None, True, "KataGo 程序不存在或不可执行，请检查服务器配置。"
    model, config = Path(values[1]).expanduser(), Path(values[2]).expanduser()
    try:
        if not model.is_file() or not config.is_file():
            return None, True, "KataGo 模型或配置文件不存在，请检查服务器配置。"
        fingerprints = tuple((p.stat().st_size, p.stat().st_mtime_ns) for p in (Path(binary), model, config))
        visits = int(os.environ.get("KATAGO_VISITS", "400"))
        timeout = float(os.environ.get("KATAGO_TIMEOUT", "45"))
    except (ValueError, OSError):
        return None, True, "KataGo 参数无效或文件无法读取，请检查服务器配置。"
    if not 1 <= visits <= 10000 or not math.isfinite(timeout) or not 0.1 <= timeout <= 120:
        return None, True, "KataGo 搜索次数须为 1 至 10000，超时须为 0.1 至 120 秒。"
    return _Settings(binary, str(model.resolve()), str(config.resolve()), visits, timeout, fingerprints), True, ""


def _kata_rules(rules: str) -> dict:
    # KataGo's shorthand 'chinese' uses SIMPLE ko. Explicit fields avoid a
    # mismatch with our documented POSITIONAL Chinese implementation.
    shared = {"suicide": False, "hasButton": False, "friendlyPassOk": True}
    return {
        "chinese": {**shared, "ko": "POSITIONAL", "scoring": "AREA", "tax": "NONE", "whiteHandicapBonus": "N"},
        "japanese": {**shared, "ko": "SIMPLE", "scoring": "TERRITORY", "tax": "SEKI", "whiteHandicapBonus": "0"},
        "aga": {**shared, "ko": "SITUATIONAL", "scoring": "AREA", "tax": "NONE", "whiteHandicapBonus": "N-1"},
    }[rules]


def _query_payload(game: dict, turn: int, settings: _Settings) -> dict:
    size = game.get("size", 19)
    return {
        "initialStones": [[m["color"], to_gtp(m["x"], m["y"], size)] for m in game.get("initial_stones", [])],
        "initialPlayer": game.get("initial_player", "B"),
        "moves": [[m["color"], to_gtp(m["x"], m["y"], size)] for m in game.get("moves", [])[:turn]],
        "rules": _kata_rules(game.get("rules", "chinese")),
        "komi": game.get("komi", 7.5),
        "boardXSize": size,
        "boardYSize": size,
        "analyzeTurns": [turn],
        "maxVisits": settings.visits,
        "analysisPVLen": 8,
        "overrideSettings": {
            "reportAnalysisWinratesAs": "BLACK",
            "maxTime": max(0.05, settings.timeout * 0.8),
        },
    }


class _KataGoClient:
    def __init__(self, settings: _Settings):
        self.settings = settings
        self.lock = threading.Lock()
        self.process: subprocess.Popen | None = None
        self.output = queue.Queue(maxsize=64)
        self.overflow = threading.Event()
        self.stderr_tail = deque(maxlen=20)
        self.cache = OrderedDict()
        self.last_success = False
        self.last_error = ""

    def _command(self) -> list[str]:
        return [self.settings.binary, "analysis", "-config", self.settings.config,
                "-model", self.settings.model,
                "-override-config", "reportAnalysisWinratesAs=BLACK",
                "-quit-without-waiting"]

    def _start(self) -> None:
        if self.process is not None and self.process.poll() is None:
            return
        self._stop()
        try:
            self.process = subprocess.Popen(
                self._command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                bufsize=1, shell=False,
            )
        except OSError as exc:
            LOGGER.warning("KataGo process start failed: %s", exc)
            raise EngineUnavailable("KataGo 启动失败，请检查程序权限和运行依赖。") from exc
        self.output = queue.Queue(maxsize=64)
        self.overflow = threading.Event()
        output, overflow, process = self.output, self.overflow, self.process

        def emit(item: dict) -> None:
            try:
                output.put_nowait(item)
            except queue.Full:
                overflow.set()

        def read_stdout() -> None:
            try:
                while True:
                    line = process.stdout.readline(MAX_OUTPUT_LINE + 1)
                    if not line:
                        break
                    if len(line) > MAX_OUTPUT_LINE:
                        emit({"_fatal": "KataGo 返回的数据过长，分析已停止。"})
                        return
                    if not line.strip():
                        continue
                    try:
                        response = json.loads(line)
                    except (ValueError, TypeError):
                        emit({"_fatal": "KataGo 返回了无法识别的数据，请检查引擎版本。"})
                        return
                    if not isinstance(response, dict):
                        emit({"_fatal": "KataGo 返回的数据结构无效。"})
                        return
                    emit(response)
            except (OSError, ValueError):
                pass
            finally:
                emit({"_eof": True})

        def read_stderr() -> None:
            try:
                while True:
                    line = process.stderr.readline(4096)
                    if not line:
                        return
                    self.stderr_tail.append(line.strip()[:1024])
            except (OSError, ValueError):
                return

        threading.Thread(target=read_stdout, name="katago-stdout", daemon=True).start()
        threading.Thread(target=read_stderr, name="katago-stderr", daemon=True).start()

    def _stop(self) -> None:
        process, self.process = self.process, None
        if process is None:
            return
        try:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=1)
        except (OSError, subprocess.TimeoutExpired):
            pass
        finally:
            for pipe in (process.stdin, process.stdout, process.stderr):
                try:
                    if pipe:
                        pipe.close()
                except (OSError, ValueError):
                    pass

    def close(self) -> None:
        with self.lock:
            self._stop()

    def query(self, game: dict, turn: int) -> dict:
        if not self.lock.acquire(timeout=self.settings.timeout):
            raise EngineUnavailable("分析服务正在处理另一局棋，请稍后重试。")
        try:
            payload = _query_payload(game, turn, self.settings)
            key = json.dumps(payload, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
            if key in self.cache:
                self.cache.move_to_end(key)
                return deepcopy(self.cache[key])
            started = time.monotonic()
            self._start()
            request_id = uuid.uuid4().hex
            payload["id"] = request_id
            try:
                self.process.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
                self.process.stdin.flush()
            except (OSError, ValueError) as exc:
                raise EngineUnavailable("无法向 KataGo 发送局面，请检查服务日志。") from exc
            while True:
                remaining = self.settings.timeout - (time.monotonic() - started)
                if remaining <= 0:
                    raise EngineUnavailable("KataGo 分析超时，已停止本次搜索；可降低搜索次数后重试。")
                if self.overflow.is_set():
                    raise EngineUnavailable("KataGo 输出过多，分析已停止，请检查服务设置。")
                try:
                    response = self.output.get(timeout=remaining)
                except queue.Empty as exc:
                    raise EngineUnavailable("KataGo 分析超时，已停止本次搜索；可降低搜索次数后重试。") from exc
                if response.get("_fatal"):
                    raise EngineUnavailable(response["_fatal"])
                if response.get("_eof"):
                    LOGGER.warning("KataGo exited: %s", " | ".join(self.stderr_tail)[-2500:])
                    raise EngineUnavailable("KataGo 提前退出，请检查模型兼容性和服务器资源。")
                if response.get("id") not in (request_id, None):
                    # Even with serialized requests, late responses must never
                    # be attributed to a different request.
                    continue
                if response.get("error"):
                    LOGGER.warning("KataGo error: %s", str(response["error"])[:1000])
                    raise EngineUnavailable("KataGo 未能接受这次分析，请检查所选规则、模型和服务日志。")
                if response.get("warning"):
                    LOGGER.warning("KataGo warning: %s", str(response["warning"])[:1000])
                    # Do not silently let a model change the rules or viewpoint.
                    raise EngineUnavailable("KataGo 提示当前设置不受完整支持；为避免误导，本次使用基础教学。")
                if response.get("id") != request_id or response.get("turnNumber") != turn:
                    continue
                if response.get("isDuringSearch") is not False:
                    continue
                if not isinstance(response.get("rootInfo"), dict) or not isinstance(response.get("moveInfos"), list):
                    raise EngineUnavailable("KataGo 的最终结果不完整，请检查引擎版本。")
                # Validate numeric fields, side to move and legal candidates
                # before caching or advertising a successful engine check.
                _normalize_result(response, game, turn, {"next_player": replay(game, turn)["next_player"]}, True)
                self.last_success, self.last_error = True, ""
                self.cache[key] = deepcopy(response)
                if len(self.cache) > MAX_CACHE:
                    self.cache.popitem(last=False)
                return response
        except EngineUnavailable as exc:
            self.last_error = str(exc)
            self.last_success = False
            self._stop()
            raise
        finally:
            self.lock.release()


_manager_lock = threading.Lock()
_client: _KataGoClient | None = None


def _client_for(settings: _Settings) -> _KataGoClient:
    global _client
    with _manager_lock:
        if _client is None or _client.settings != settings:
            if _client is not None:
                _client.close()
            _client = _KataGoClient(settings)
        return _client


def close_engine() -> None:
    global _client
    with _manager_lock:
        if _client is not None:
            _client.close()
            _client = None


atexit.register(close_engine)


def engine_status() -> dict:
    settings, configured, message = _settings()
    if settings is None:
        return {"configured": configured, "available": False, "name": "heuristic", "message": message}
    client = _client
    if client is None or client.settings != settings:
        return {"configured": True, "available": False, "name": "katago", "message": "KataGo 路径已配置，尚未通过首次局面分析验证。"}
    available = bool(client.last_success and client.process is not None and client.process.poll() is None)
    return {
        "configured": True, "available": available, "name": "katago",
        "message": "KataGo 已完成真实局面分析，结果为引擎估计。" if available else (client.last_error or "KataGo 尚未完成本次启动后的分析验证。"),
    }


def _local_teaching(game: dict, turn: int, level: str, reveal: bool) -> dict:
    state = replay(game, turn)
    board, size, color = state["board"], game.get("size", 19), state["next_player"]
    own_groups, other_groups = groups(board, color), groups(board, opposite(color))
    own_atari = [group for group in own_groups if len(group["liberties"]) == 1]
    last = state["last_move"]
    observations, evidence = [], []
    uncertainty = "这是根据棋盘变化推测的可能意图，不能知道对方心里实际想什么。"
    intent = "先找双方最需要照顾的棋块，再比较可下的位置。"
    if last is not None:
        if last["x"] is None:
            intent = "这一手可能表示暂时不想在盘上落子，但停一手不能证明双方已没有需要处理的棋。"
            evidence.append("刚才停了一手。")
        else:
            x, y = last["x"], last["y"]
            spot = to_gtp(x, y, size)
            stones, liberties = group_at(board, x, y)
            evidence.append(f"刚才落在 {spot}，这块棋现在有 {len(liberties)} 气。")
            before = replay(game, turn - 1)
            adjacent_before = []
            for group in groups(before["board"], last["color"]):
                if any(point in group["stones"] for point in neighbors(x, y, size)):
                    adjacent_before.append(group)
            threats = [group for group in groups(board, color) if len(group["liberties"]) == 1 and any(p in group["stones"] for p in neighbors(x, y, size))]
            saved = any(len(group["liberties"]) == 1 and (x, y) in group["liberties"] for group in adjacent_before)
            if last["captured"]:
                intent = "这手可能在兑现吃子的机会，接下来还要看提子后的棋块是否安全。"
                evidence.append(f"这一手提走了 {last['captured']} 颗棋子。")
            elif threats:
                intent = "这手可能想用打吃取得先手，让下一手先处理被威胁的棋。"
                evidence.append(f"与刚才落点相邻的 {len(threats)} 块对方棋只剩 1 气。")
            elif len(adjacent_before) >= 2:
                intent = "这手可能想把分开的棋连接起来，减少被切断的机会。"
                evidence.append(f"落子前相邻的 {len(adjacent_before)} 块同色棋，现在直接连成一块。")
            elif saved and len(liberties) > 1:
                intent = "这手可能在解救原来被打吃的棋。是否已经脱险，还要继续读后续变化。"
                evidence.append("落子前，相关棋块只剩 1 气；落子后气数增加。")
            elif any(board[ny][nx] == color for nx, ny in neighbors(x, y, size)):
                intent = "这手可能准备接触战。先比较双方气数和连接，再判断要不要跟着应。"
                evidence.append("刚才的棋子与另一方棋子相邻。")
            else:
                intent = "这手可能在发展棋形或占据空处；仅凭落点，还不能确定完整的作战计划。"
            observations.extend(evidence)
            if len(liberties) == 1:
                observations.append("刚落下的棋块也只剩 1 气。请读完提子后的变化，不能只看到打吃就下。")
    if own_atari:
        observations.append(f"轮到下棋的一方有 {len(own_atari)} 块棋只剩 1 气，先找出它们。")
        questions = ["先找出本方只剩一口气的棋。它们在哪里？", "可以直接长气、连回，或者提掉对方的棋来解围吗？", "想好后再读一遍：我下这里，对方下一手最强的应法是什么？"]
    else:
        questions = ["对方刚才这手改变了什么：气、连接，还是活动空间？", "我有没有薄弱的棋需要照顾？如果不应，对方下一手能做什么？", "先想两个候选，再各读自己一手、对方一手。你更喜欢哪一个，为什么？"]
    if isinstance(level, str) and level.lower().endswith("d"):
        questions = ["这手最直接的威胁是什么？比较应手与脱先后的具体变化。", "双方最弱的棋在哪里？攻击能获得实地、厚势还是先手？", "比较两个候选的后续、手顺和全局价值；局部得利会损失哪里的机会？"]
    candidates = []
    if reveal:
        proposal = {}
        for group in other_groups:
            if len(group["liberties"]) == 1:
                point = next(iter(group["liberties"]))
                proposal[point] = max(proposal.get(point, 0), 20 + len(group["stones"]))
        for group in own_groups:
            if len(group["liberties"]) <= 2:
                for point in sorted(group["liberties"]):
                    proposal[point] = max(proposal.get(point, 0), 10 if len(group["liberties"]) == 1 else 1)
        prefix = {**game, "moves": game.get("moves", [])[:turn]}
        for (x, y), _priority in sorted(proposal.items(), key=lambda item: (-item[1], item[0])):
            move = {"color": color, "x": x, "y": y}
            try:
                trial = append_move(prefix, move)["state"]
            except ValueError:
                continue
            captured = trial["captures"][color] - state["captures"][color]
            _, liberties = group_at(trial["board"], x, y)
            if not captured and len(liberties) <= 1:
                continue
            reason = (f"这手能提走 {captured} 子，落子后本块有 {len(liberties)} 气。" if captured else f"这个试摆点落子后，本块有 {len(liberties)} 气。")
            reason += "这里只核对了局部事实，尚未证明是全局最佳着，也未读完征子等后续。"
            candidates.append({
                "move": move, "coordinate": to_gtp(x, y, size), "reason": reason,
                "visits": None, "score_lead_black": None, "winrate_black": None, "pv": [],
            })
            if len(candidates) == 3:
                break
    return {
        "engine": "heuristic", "engine_label": "基础规则教学", "verified": False,
        "summary": "先观察棋盘上的事实，再自己说出一个应对理由。每次复盘学会一件事就够了。",
        "intent": {"text": intent, "evidence": evidence, "uncertainty": uncertainty},
        "questions": questions, "observations": observations[:6], "candidates": candidates,
        "root": None, "warnings": [], "turn": turn, "next_player": color,
    }


def _number(value, label: str, lower: float | None = None, upper: float | None = None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise EngineUnavailable(f"KataGo 返回的{label}无效，已切换为基础教学。")
    if (lower is not None and value < lower) or (upper is not None and value > upper):
        raise EngineUnavailable(f"KataGo 返回的{label}超出范围，已切换为基础教学。")
    return value


def _normalize_result(raw: dict, game: dict, turn: int, teaching: dict, reveal: bool) -> dict:
    size, color = game.get("size", 19), teaching["next_player"]
    root = raw["rootInfo"]
    if root.get("currentPlayer") != color:
        raise EngineUnavailable("引擎返回的轮次与棋盘不一致，已切换为基础教学。")
    root_data = {
        "score_lead_black": _number(root.get("scoreLead"), "目差", -10000, 10000),
        "winrate_black": _number(root.get("winrate"), "胜率", 0, 1),
        "visits": _number(root.get("visits"), "搜索次数", 1),
    }
    candidates, warnings = [], []
    prefix = {**game, "moves": game.get("moves", [])[:turn]}
    infos = raw["moveInfos"]
    if len(infos) > size * size + 1 or any(not isinstance(info, dict) for info in infos):
        raise EngineUnavailable("引擎返回的候选列表无效，已切换为基础教学。")
    for info in infos:
        order = info.get("order")
        if type(order) is not int or order < 0:
            raise EngineUnavailable("引擎候选排序无效，已切换为基础教学。")
    # KataGo order, not largest scoreLead or winrate, defines preference.
    for info in sorted(infos, key=lambda item: item["order"])[:3]:
        try:
            move = from_gtp(info["move"], size, color)
            append_move(prefix, move)
        except (KeyError, ValueError) as exc:
            raise EngineUnavailable("引擎候选不能按本局规则落子，已切换为基础教学。") from exc
        visits = _number(info.get("visits"), "候选搜索次数", 0)
        lead = _number(info.get("scoreLead"), "候选目差", -10000, 10000)
        winrate = _number(info.get("winrate"), "候选胜率", 0, 1)
        pv = []
        raw_pv = info.get("pv", [])
        if not isinstance(raw_pv, list):
            raise EngineUnavailable("引擎变化图格式无效，已切换为基础教学。")
        variation = prefix
        for index, point in enumerate(raw_pv[:10]):
            try:
                pv_move = from_gtp(point, size, color if index % 2 == 0 else opposite(color))
                if index == 0 and pv_move != move:
                    raise ValueError("PV start mismatch")
                variation = append_move(variation, pv_move)
                pv.append(to_gtp(pv_move["x"], pv_move["y"], size))
            except ValueError:
                warnings.append("部分引擎变化不能在当前记录中完整复演，已在不一致处截断。")
                break
        if reveal:
            candidates.append({
                "move": move, "coordinate": to_gtp(move["x"], move["y"], size),
                "reason": "这是引擎按搜索结果排序的候选。先猜后续，再打开变化验证；它不代表对方必然这样应。",
                "visits": visits, "score_lead_black": lead, "winrate_black": winrate, "pv": pv,
            })
    result = {**teaching, "engine": "katago", "engine_label": "KataGo 棋力分析", "verified": True,
              "root": root_data, "candidates": candidates,
              "summary": "已用围棋引擎核对这个局面。先回答思考问题，再比较候选与后续变化。",
              "warnings": list(dict.fromkeys(warnings + ["胜率与目差是固定黑方视角的引擎估计，受模型与搜索次数影响；不等于孩子实际获胜概率。", "可能意图来自局部棋形解释，不是引擎读出了对方的想法。"])),}
    return result


def analyze_position(game: dict, turn: int, level: str = "3k", reveal: bool = False) -> dict:
    state = replay(game, turn)
    if game.get("mode") == "record" and game.get("status") != "finished":
        return {
            "engine": "record_only", "engine_label": "独立练习记谱", "verified": False,
            "summary": "现在只记录对局。结束后再打开针对局面的复盘。",
            "intent": {"text": "对局进行中不提供局面提示。", "evidence": [], "uncertainty": ""},
            "questions": ["看一眼对方刚下在哪里。", "数清相关棋块的气。", "想好自己的理由，再落子。"],
            "observations": [], "candidates": [], "root": None, "warnings": [],
            "turn": turn, "next_player": state["next_player"],
        }
    teaching = _local_teaching(game, turn, level, reveal)
    settings, _configured, message = _settings()
    if settings is None:
        teaching["warnings"] = [message, "基础教学只检查局部气、连接和提子，不判断全局最佳着、胜负、死活或征子。"]
        return teaching
    client = _client_for(settings)
    try:
        return _normalize_result(client.query(game, turn), game, turn, teaching, reveal)
    except EngineUnavailable as exc:
        teaching["warnings"] = [str(exc), "本次未取得有效引擎分析，不显示胜率或目差；下列内容仅为局部规则教学。"]
        return teaching
