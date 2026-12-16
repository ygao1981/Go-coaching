"""HTTP API and browser companion for a private family Go learning workspace."""
from __future__ import annotations

import json
import math
import re
import secrets
import threading
import time
from collections import Counter, defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from copy import deepcopy
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .analysis import analyze_position, engine_status
from .core import append_move, replay
from .live import coach_position, position_key
from .puzzles import PUZZLES, find_puzzle, public_puzzle
from .settings import Settings
from .sgf import export_sgf, parse_sgf
from .storage import Store, now
from .training import generate_exercise, public_exercise, attempt_exercise, reset_exercise, catalog as training_catalog

VERSION = "2.0.0"
GENERIC_QUESTIONS = ["我有没有只剩一口气的棋？", "对方刚下完，我的棋有没有新的危险？", "先想两个办法，再检查一遍能不能被提。"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class GameInput(Input):
    title: str = Field(default="今天的一盘棋", min_length=1, max_length=100)
    size: Literal[9, 13, 19] = 19
    komi: float = Field(default=7.5, ge=-100, le=100, allow_inf_nan=False)
    rules: Literal["chinese", "japanese", "aga"] = "chinese"
    mode: Literal["review", "teaching", "record"] = "teaching"
    player_color: Literal["B", "W"] = "B"
    black_name: str = Field(default="黑方", max_length=60)
    white_name: str = Field(default="白方", max_length=60)

    @model_validator(mode="after")
    def half_point_komi(self):
        if self.komi * 2 != round(self.komi * 2):
            raise ValueError("贴目单位为目，请填整数或半目。3.75 子相当于 7.5 目，请先确认平台单位。")
        return self


class ImportInput(Input):
    # Keep the submitted SGF verbatim for the original-file export. Whitespace
    # outside the tree is harmless, and may still matter for byte comparisons.
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)
    sgf: str = Field(min_length=1, max_length=262144)
    mode: Literal["review", "teaching", "record"] = "review"
    player_color: Literal["B", "W"] = "B"


class ExpectedInput(Input):
    expected_moves: int = Field(ge=0, le=2000)
    expected_position_key: str | None = Field(default=None, pattern=r"^[a-f0-9]{24}$")


class MoveInput(ExpectedInput):
    color: Literal["B", "W"]
    x: int | None = Field(default=None, ge=0, le=18, strict=True)
    y: int | None = Field(default=None, ge=0, le=18, strict=True)

    @model_validator(mode="after")
    def both_coordinates(self):
        if (self.x is None) != (self.y is None):
            raise ValueError("落子需要横纵坐标；停一手时两项都留空。")
        return self


class FinishInput(Input):
    result: str = Field(default="", max_length=40)
    reflection: str = Field(default="", max_length=2000)
    mood: Literal["calm", "frustrated", "tired", "happy"] = "calm"

    @model_validator(mode="after")
    def valid_result(self):
        if self.result and not re.fullmatch(r"(?:[BW]\+(?:R|T|F|[0-9]+(?:\.[05])?)|0|Draw|Void|Unknown)", self.result):
            raise ValueError("结果请使用 B+R、W+R、B+3.5、0 或留空。B 表示黑方，W 表示白方。")
        return self


class AnalysisInput(Input):
    turn: int = Field(ge=0, le=2000)
    level: str | None = Field(default=None, max_length=20)
    reveal: bool = False


class CoachInput(Input):
    turn: int = Field(ge=0, le=2000)
    stage: Literal["question", "hint", "options"] = "question"
    deep: bool = False
    expected_position_key: str | None = Field(default=None, pattern=r"^[a-f0-9]{24}$")


class ReviewInput(Input):
    scope: Literal["quick", "full"] = "quick"
    max_positions: int = Field(default=12, ge=1, le=30)


class ProfileInput(Input):
    nickname: str = Field(default="小棋手", min_length=1, max_length=40)
    rank: Literal["beginner", "10k", "5k", "3k", "1k", "1d", "3d", "5d"] = "3k"
    daily_minutes: int = Field(default=15, ge=5, le=60)
    goal: str = Field(default="稳住节奏，学会自己想棋", max_length=200)
    guardian_consent: bool = False


class PracticeInput(Input):
    game_id: str = Field(min_length=1, max_length=64)
    turn: int = Field(ge=0, le=2000)
    note: str = Field(default="先自己想，再看提示", max_length=1000)


class AttemptInput(Input):
    x: int = Field(ge=0, le=18, strict=True)
    y: int = Field(ge=0, le=18, strict=True)


class TrainingInput(Input):
    topic: Literal["semeai", "shared_liberties", "move_order", "capture_rescue"] = "semeai"
    level: int = Field(default=1, ge=1, le=3, strict=True)
    seed: int | None = Field(default=None, ge=0, le=2**53 - 1, strict=True)


class TrainingRevision(Input):
    expected_revision: int = Field(ge=0, strict=True)


class TrainingAttempt(TrainingRevision):
    x: int = Field(ge=0, le=18, strict=True)
    y: int = Field(ge=0, le=18, strict=True)


class DeleteInput(Input):
    confirm: Literal["DELETE"]


class ForkInput(Input):
    turn: int = Field(ge=0, le=2000)
    title: str = Field(default="换一种下法试试", min_length=1, max_length=100)


class VariationInput(Input):
    turn: int = Field(ge=0, le=2000)
    coordinates: list[str] = Field(min_length=1, max_length=30)


class BodyLimitMiddleware:
    """Count streamed bytes as well as checking Content-Length."""
    def __init__(self, app, maximum: int):
        self.app, self.maximum = app, maximum

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        total, messages = 0, []
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            total += len(message.get("body", b""))
            if total > self.maximum:
                response = JSONResponse({"detail": "内容过大，请导入小于 256 KB 的单局棋谱。"}, status_code=413)
                return await response(scope, receive, send)
            messages.append(message)
            if not message.get("more_body", False):
                break
        index = 0

        async def buffered_receive():
            nonlocal index
            if index < len(messages):
                item = messages[index]
                index += 1
                return item
            return await receive()

        return await self.app(scope, buffered_receive, send)


def coordinate(move: dict, size: int) -> str:
    if move.get("x") is None:
        return "停一手"
    return "ABCDEFGHJKLMNOPQRST"[move["x"]] + str(size - move["y"])


def game_summary(game: dict) -> dict:
    fields = ("id", "title", "size", "komi", "rules", "mode", "status", "player_color", "result", "mood", "created_at", "updated_at")
    return {**{k: game.get(k) for k in fields}, "move_count": len(game["moves"]), "reviewed": bool(game.get("review"))}


def position_snapshot(game: dict) -> dict:
    """Compare actual analysis inputs, including same-length undo/replay edits.

    Millisecond timestamps and move counts alone cannot detect these edits.
    Reports, feelings and other unrelated metadata do not change the position.
    """
    keys = ("size", "komi", "rules", "initial_stones", "initial_player", "moves", "player_color", "mode")
    return {key: deepcopy(game.get(key)) for key in keys}


def create_app(settings: Settings | None = None) -> FastAPI:
    config = settings or Settings.from_env()
    store = Store(config.db_path)
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="review")
    limits: dict[str, deque] = defaultdict(deque)
    limit_lock = threading.Lock()

    @asynccontextmanager
    async def lifespan(application):
        with store.connect(True) as con:
            for row in con.execute("SELECT id,data FROM jobs WHERE status IN ('queued','running')").fetchall():
                data = json.loads(row["data"])
                data.update(status="failed", error="服务已重启，请重新开始这次复盘。")
                con.execute("UPDATE jobs SET status='failed',data=? WHERE id=?", (json.dumps(data, ensure_ascii=False), row["id"]))
        yield
        executor.shutdown(wait=False, cancel_futures=True)

    app = FastAPI(title="弈伴 · 围棋辅导", version=VERSION, lifespan=lifespan,
                  docs_url=None if config.production else "/docs", redoc_url=None,
                  openapi_url=None if config.production else "/openapi.json")
    app.state.store = store
    app.state.config = config
    app.state.review_executor = executor
    app.add_middleware(BodyLimitMiddleware, maximum=config.max_body_bytes)
    if config.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=list(config.cors_origins),
                           allow_methods=["GET", "POST", "PUT", "DELETE"],
                           allow_headers=["Authorization", "Content-Type"], allow_credentials=False)

    @app.middleware("http")
    async def headers(request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(self), geolocation=()"
        response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        if not config.production and request.url.path in ("/docs", "/docs/oauth2-redirect"):
            # FastAPI's development Swagger UI loads its distribution from
            # jsDelivr and uses an inline initializer. Keep this exception
            # confined to documentation; family pages retain script-src self.
            response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'; style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'; img-src 'self' data: https://fastapi.tiangolo.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def rate_limit(key: str, maximum: int, window: int = 60):
        current = time.monotonic()
        with limit_lock:
            if len(limits) > 5000:
                for old in list(limits):
                    if not limits[old] or limits[old][-1] < current - 300:
                        del limits[old]
            queue = limits[key]
            while queue and queue[0] <= current - window:
                queue.popleft()
            if len(queue) >= maximum:
                raise HTTPException(429, "操作太快了，请稍等一分钟再试。")
            queue.append(current)

    def authorized(request: Request):
        peer = request.client.host if request.client else "unknown"
        rate_limit("requests:" + peer, 300)
        if config.token:
            supplied = request.headers.get("authorization", "")
            expected = "Bearer " + config.token
            if not secrets.compare_digest(supplied.encode(), expected.encode()):
                rate_limit("auth:" + peer, 20)
                raise HTTPException(401, "家庭访问密钥不正确，请在设置中填写。")

    auth = [Depends(authorized)]

    def read_game(game_id: str, con=None) -> dict:
        if con is None:
            with store.connect() as own:
                game = store.get_game(own, game_id)
        else:
            game = store.get_game(con, game_id)
        if game is None:
            raise HTTPException(404, "找不到这盘棋，可能已经被删除。")
        return game

    def view(game: dict, turn: int | None = None) -> dict:
        try:
            state = replay(game, turn)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        data = {k: v for k, v in game.items() if k != "original_sgf"}
        return {**data, "state": state, "position_key": position_key(game, state["move_number"]),
                "has_original_sgf": bool(game.get("original_sgf"))}

    def require_teaching_access(game: dict):
        if game["mode"] == "record" and game["status"] == "active":
            raise HTTPException(409, "这盘棋选择了独立练习记谱。结束后可复盘；需要逐手提示时，请新建陪伴辅导棋局。")

    def check_capacity(con):
        if con.execute("SELECT COUNT(*) FROM games").fetchone()[0] >= 1000:
            raise HTTPException(409, "已达到 1000 盘家庭棋谱容量，请先导出备份并删除不需要的棋谱。")

    def new_game(fields: dict) -> dict:
        stamp = now()
        return {"id": uuid4().hex, "title": "今天的一盘棋", "size": 19, "komi": 7.5,
                "rules": "chinese", "mode": "teaching", "player_color": "B", "black_name": "黑方", "white_name": "白方",
                "status": "active", "result": "", "reflection": "", "mood": "calm", "moves": [],
                "initial_stones": [], "initial_player": "B", "warnings": [], "review": None,
                **fields, "created_at": stamp, "updated_at": stamp}

    def check_revision(game, expected, expected_key=None):
        if len(game["moves"]) != expected:
            raise HTTPException(409, "棋谱已经在另一个页面改变，请刷新棋盘再操作。")
        if expected_key and position_key(game, len(game["moves"])) != expected_key:
            raise HTTPException(409, "棋谱已经在另一个页面改变，请刷新棋盘再操作。")
        if game["status"] != "active":
            raise HTTPException(409, "这盘棋已经结束。请使用“从这里试下”创建教学分支。")

    def ensure_consent(con=None):
        if not store.profile(con)["guardian_consent"]:
            raise HTTPException(403, "请先在设置中阅读隐私说明并由家长确认，再保存棋谱和学习记录。")

    @app.get("/api/v1/health")
    def health():
        return {"service": "go-coaching", "version": VERSION, "engine": engine_status(), "auth_required": bool(config.token)}

    @app.get("/api/v1/profile", dependencies=auth)
    def profile():
        return store.profile()

    @app.put("/api/v1/profile", dependencies=auth)
    def update_profile(body: ProfileInput):
        return store.save_profile(body.model_dump())

    @app.get("/api/v1/games", dependencies=auth)
    def games():
        return {"items": [game_summary(g) for g in store.games()]}

    @app.post("/api/v1/games", dependencies=auth, status_code=201)
    def create_game(body: GameInput):
        game = new_game(body.model_dump())
        with store.connect(True) as con:
            ensure_consent(con)
            check_capacity(con)
            store.put_game(con, game)
        return view(game)

    @app.post("/api/v1/games/import", dependencies=auth, status_code=201)
    def import_game(body: ImportInput):
        ensure_consent()
        try:
            parsed = parse_sgf(body.sgf)
            if parsed["size"] not in (9, 13, 19):
                raise ValueError("当前支持 9、13、19 路棋盘。")
            if len(parsed["moves"]) > 1000:
                raise ValueError("单局最多导入 1000 手，请确认棋谱。")
            game = new_game({**parsed, "mode": body.mode, "player_color": body.player_color,
                             "status": "finished" if body.mode == "review" else "active", "original_sgf": body.sgf})
            replay(game)
        except (ValueError, RecursionError) as exc:
            raise HTTPException(400, "棋谱未导入：" + str(exc)) from exc
        with store.connect(True) as con:
            ensure_consent(con)
            check_capacity(con)
            store.put_game(con, game)
        return view(game)

    @app.get("/api/v1/games/{game_id}", dependencies=auth)
    def get_game(game_id: str, turn: int | None = Query(default=None, ge=0)):
        return view(read_game(game_id), turn)

    @app.delete("/api/v1/games/{game_id}", dependencies=auth)
    def delete_game(game_id: str):
        with store.connect(True) as con:
            read_game(game_id, con)
            con.execute("DELETE FROM jobs WHERE game_id=?", (game_id,))
            con.execute("DELETE FROM games WHERE id=?", (game_id,))
        return {"deleted": True}

    @app.get("/api/v1/games/{game_id}/sgf", dependencies=auth)
    def sgf(game_id: str, original: bool = False):
        game = read_game(game_id)
        content = game.get("original_sgf") if original else None
        return PlainTextResponse(content or export_sgf(game), media_type="application/x-go-sgf; charset=utf-8",
                                 headers={"Content-Disposition": 'attachment; filename="game.sgf"'})

    @app.post("/api/v1/games/{game_id}/moves", dependencies=auth)
    def play(game_id: str, body: MoveInput):
        with store.connect(True) as con:
            ensure_consent(con)
            game = read_game(game_id, con)
            check_revision(game, body.expected_moves, body.expected_position_key)
            if len(game["moves"]) >= 1000:
                raise HTTPException(409, "单局最多记录 1000 手，请结束或导出棋谱。")
            try:
                game = append_move(game, {"color": body.color, "x": body.x, "y": body.y})
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc
            game.update(updated_at=now(), review=None)
            store.put_game(con, game)
        return view(game)

    @app.post("/api/v1/games/{game_id}/undo", dependencies=auth)
    def undo(game_id: str, body: ExpectedInput):
        with store.connect(True) as con:
            ensure_consent(con)
            game = read_game(game_id, con)
            check_revision(game, body.expected_moves, body.expected_position_key)
            if not game["moves"]:
                raise HTTPException(400, "还没有落子。")
            game["moves"].pop()
            game.update(updated_at=now(), review=None)
            store.put_game(con, game)
        return view(game)

    @app.post("/api/v1/games/{game_id}/finish", dependencies=auth)
    def finish(game_id: str, body: FinishInput):
        with store.connect(True) as con:
            ensure_consent(con)
            game = read_game(game_id, con)
            game.update(body.model_dump())
            game.update(status="finished", updated_at=now())
            store.put_game(con, game)
        return view(game)

    @app.post("/api/v1/games/{game_id}/fork", dependencies=auth, status_code=201)
    def fork(game_id: str, body: ForkInput):
        with store.connect(True) as con:
            ensure_consent(con)
            original = read_game(game_id, con)
            require_teaching_access(original)
            view(original, body.turn)
            game = new_game({k: deepcopy(original[k]) for k in ("size", "komi", "rules", "initial_stones", "initial_player", "player_color", "black_name", "white_name", "handicap") if k in original})
            game.update(title=body.title, moves=deepcopy(original["moves"][:body.turn]), source_game_id=original["id"], source_turn=body.turn)
            check_capacity(con)
            store.put_game(con, game)
        return view(game)

    @app.post("/api/v1/games/{game_id}/variation", dependencies=auth)
    def variation(game_id: str, body: VariationInput):
        game = read_game(game_id)
        require_teaching_access(game)
        state = view(game, body.turn)["state"]
        game["moves"] = game["moves"][:body.turn]
        states = [state]
        for text in body.coordinates:
            point = text.upper().strip()
            if point == "PASS":
                x = y = None
            elif re.fullmatch(r"[A-HJ-T][1-9][0-9]?", point):
                x = "ABCDEFGHJKLMNOPQRST".index(point[0])
                y = game["size"] - int(point[1:])
            else:
                raise HTTPException(400, "变化坐标格式不正确。")
            try:
                game = append_move(game, {"color": states[-1]["next_player"], "x": x, "y": y})
                states.append(replay(game))
            except ValueError as exc:
                raise HTTPException(400, "变化中存在不合法着法：" + str(exc)) from exc
        return {"states": states, "coordinates": body.coordinates, "notice": "变化是引擎预计的一种下法，不代表对手一定会这样下。"}

    @app.post("/api/v1/games/{game_id}/analysis", dependencies=auth)
    def analyze(game_id: str, body: AnalysisInput, request: Request):
        game = read_game(game_id)
        view(game, body.turn)
        if game["mode"] == "record" and game["status"] == "active":
            return {"engine": "record_only", "engine_label": "独立练习 · 只记谱", "verified": False,
                    "summary": "结束这盘棋后，我们再一起复盘。", "intent": None, "questions": GENERIC_QUESTIONS,
                    "observations": [], "candidates": [], "root": None, "warnings": [], "turn": body.turn,
                    "next_player": replay(game, body.turn)["next_player"]}
        rate_limit("analysis", config.analysis_limit)
        try:
            return analyze_position(game, body.turn, body.level or store.profile()["rank"], body.reveal)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/api/v1/games/{game_id}/coach", dependencies=auth)
    def coach(game_id: str, body: CoachInput):
        game = read_game(game_id)
        require_teaching_access(game)
        view(game, body.turn)
        key = position_key(game, body.turn)
        if body.expected_position_key and body.expected_position_key != key:
            raise HTTPException(409, "这一步棋已改变，请刷新棋盘后重新听讲解。")
        rate_limit("live-deep" if body.deep else "live-quick", config.analysis_limit if body.deep else 180)
        try:
            result = coach_position(game, body.turn, body.stage, body.deep, store.profile()["rank"])
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        current = read_game(game_id)
        if body.turn > len(current["moves"]) or position_key(current, body.turn) != key:
            raise HTTPException(409, "讲解期间棋谱发生改变，请按当前棋盘重新分析。")
        require_teaching_access(current)
        return result

    @app.post("/api/v1/games/{game_id}/ai-move", dependencies=auth)
    def ai_move(game_id: str, body: ExpectedInput):
        ensure_consent()
        game = read_game(game_id)
        if game["mode"] != "teaching":
            raise HTTPException(409, "请在陪伴辅导棋局中使用引擎落子。")
        check_revision(game, body.expected_moves, body.expected_position_key)
        analyzed_position = position_snapshot(game)
        rate_limit("analysis", config.analysis_limit)
        result = analyze_position(game, len(game["moves"]), store.profile()["rank"], True)
        if not result.get("verified") or not result.get("candidates"):
            raise HTTPException(503, "引擎还没有可用结果。请检查 KataGo 配置，或由家长手动陪练。")
        with store.connect(True) as con:
            ensure_consent(con)
            game = read_game(game_id, con)
            check_revision(game, body.expected_moves, body.expected_position_key)
            if position_snapshot(game) != analyzed_position:
                raise HTTPException(409, "分析期间棋谱已改变，请刷新棋盘后重新请引擎落子。")
            try:
                game = append_move(game, result["candidates"][0]["move"])
            except ValueError as exc:
                raise HTTPException(502, "引擎候选未通过合法性检查，请重试。") from exc
            game.update(updated_at=now(), review=None)
            store.put_game(con, game)
        return view(game)

    def update_job(job_id, **fields):
        with store.connect(True) as con:
            row = con.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
            if not row:
                return False
            data = json.loads(row["data"])
            if data["status"] == "cancelled":
                return False
            if not fields:
                return True
            data.update(fields)
            con.execute("UPDATE jobs SET status=?,data=? WHERE id=?", (data["status"], json.dumps(data, ensure_ascii=False), job_id))
            return True

    def perform_review(job_id: str, game: dict, turns: list[int], total_turns: int, scope: str):
        try:
            if not update_job(job_id, status="running"):
                return
            entries, tags, all_engine = [], Counter(), True
            level = store.profile()["rank"]
            for index, turn in enumerate(turns):
                if not update_job(job_id):
                    return
                if not store.profile()["guardian_consent"]:
                    update_job(job_id, status="failed", error="家长已撤回保存与分析授权，这次复盘已停止。")
                    return
                after = analyze_position(game, turn, level, False)
                # Cancellation cannot interrupt a native search safely, but
                # after its bounded timeout no further position is submitted.
                if not update_job(job_id):
                    return
                before = analyze_position(game, turn - 1, level, False) if after.get("verified") else None
                if not update_job(job_id):
                    return
                loss, raw_change = None, None
                verified = bool(after.get("verified") and before and before.get("verified"))
                if verified and after.get("root") and before.get("root"):
                    a, b = after["root"].get("score_lead_black"), before["root"].get("score_lead_black")
                    if type(a) in (int, float) and type(b) in (int, float) and math.isfinite(a) and math.isfinite(b):
                        raw_change = (b - a) * (1 if game["moves"][turn - 1]["color"] == "B" else -1)
                        loss = round(max(0.0, raw_change), 2)
                all_engine = all_engine and verified and loss is not None
                # Review facts are about the child's move. The engine's
                # next-player candidates/observations may be the opponent's
                # reply and must not be presented as the child's weaknesses.
                teaching = coach_position(game, turn, "question", False, level)
                observations = teaching.get("observations", [])
                tag = "数气与安全" if teaching.get("threats") else "逐手思考"
                if not teaching.get("threats"):
                    kinds = {f["kind"] for f in teaching.get("facts", [])}
                    if kinds & {"atari", "liberty_reduction", "capture"}:
                        tag = "紧气与攻击"
                    elif "connect" in kinds:
                        tag = "连接与联络"
                if loss is not None and loss >= 3:
                    tag = "值得重想的选择"
                tags[tag] += 1
                entries.append({"turn": turn, "played_color": game["moves"][turn - 1]["color"],
                                "coordinate": coordinate(game["moves"][turn - 1], game["size"]),
                                "title": f"第 {turn} 手：" + ("换个办法试试" if loss is not None and loss >= 3 else "说说你当时的想法"),
                                "detail": "；".join(observations[:3]) or teaching.get("summary", "先检查己方安全，再比较两个想法。"),
                                "tag": tag, "loss": loss, "raw_score_change": raw_change,
                                "analysis": after, "before_root": before.get("root") if before else None})
                if not update_job(job_id, progress=index + 1):
                    return
            entries.sort(key=lambda e: (e["loss"] or 0, e["tag"] == "数气与安全"), reverse=True)
            report = {"engine": "katago" if all_engine else "mixed" if any(i["loss"] is not None for i in entries) else "heuristic",
                      "summary": "今天只挑三处一起想。先说自己的理由，再试另一种下法。",
                      "items": entries, "tags": [{"name": k, "count": v} for k, v in tags.most_common()],
                      "coverage": {"scope": scope, "analyzed": len(turns), "total_player_moves": total_turns,
                                   "complete": len(turns) == total_turns,
                                   "description": f"分析己方 {len(turns)}/{total_turns} 手。" + ("已覆盖全部己方着法。" if len(turns) == total_turns else "按手数均匀抽样，未覆盖的着法可能存在更重要的问题。")},
                      "next_exercise": "先做两道数气题，再从错题本选一处自己试下。",
                      "warnings": ["引擎失分是有限搜索下的估计，不是确定损失。"] if all_engine else ["部分或全部局面只有基础规则观察，不能据此判断整盘胜负或棋力。"],
                      "created_at": now()}
            with store.connect(True) as con:
                row = con.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
                current = store.get_game(con, game["id"])
                if row is None or current is None:
                    return
                if json.loads(row["data"])["status"] == "cancelled":
                    return
                if not store.profile(con)["guardian_consent"]:
                    data = json.loads(row["data"])
                    data.update(status="failed", error="家长已撤回保存与分析授权，这次复盘已停止。")
                    con.execute("UPDATE jobs SET status='failed',data=? WHERE id=?", (json.dumps(data, ensure_ascii=False), job_id))
                    return
                if position_snapshot(current) != position_snapshot(game):
                    data = json.loads(row["data"])
                    data.update(status="failed", error="分析期间棋谱发生改变，请对最新棋谱重新复盘。")
                    con.execute("UPDATE jobs SET status='failed',data=? WHERE id=?", (json.dumps(data, ensure_ascii=False), job_id))
                    return
                current.update(review=report)
                store.put_game(con, current)
                data = json.loads(row["data"])
                data.update(status="done", report=report, progress=len(turns))
                con.execute("UPDATE jobs SET status='done',data=? WHERE id=?", (json.dumps(data, ensure_ascii=False), job_id))
        except Exception:
            update_job(job_id, status="failed", error="复盘任务未完成，请检查服务与引擎状态后重试。原始棋谱已经保留。")

    @app.post("/api/v1/games/{game_id}/review", dependencies=auth, status_code=202)
    def review_game(game_id: str, body: ReviewInput):
        with store.connect(True) as con:
            # Read and enqueue under the same write transaction. Deletion may
            # otherwise race this request and leave an orphan running job.
            ensure_consent(con)
            game = read_game(game_id, con)
            require_teaching_access(game)
            eligible = [i + 1 for i, m in enumerate(game["moves"]) if m["color"] == game["player_color"]]
            if not eligible:
                raise HTTPException(400, "还没有己方着法，请先录入棋谱并确认自己执黑还是执白。")
            if body.scope == "full":
                turns = eligible
            else:
                count = min(len(eligible), body.max_positions)
                indices = [round(i * (len(eligible) - 1) / max(1, count - 1)) for i in range(count)]
                turns = [eligible[i] for i in sorted(set(indices))]
            row = con.execute("SELECT data FROM jobs WHERE game_id=? AND status IN ('queued','running')", (game_id,)).fetchone()
            if row:
                return json.loads(row["data"])
            if con.execute("SELECT COUNT(*) FROM jobs WHERE status IN ('queued','running')").fetchone()[0] >= 3:
                raise HTTPException(429, "已有三盘棋在排队复盘，请等一盘完成后再试。")
            job = {"id": uuid4().hex, "job_id": "", "game_id": game_id, "status": "queued", "progress": 0,
                   "total": len(turns), "scope": body.scope, "created_at": now()}
            job["job_id"] = job["id"]
            con.execute("INSERT INTO jobs(id,game_id,status,data,created_at) VALUES(?,?,?,?,?)",
                        (job["id"], game_id, job["status"], json.dumps(job, ensure_ascii=False), job["created_at"]))
        executor.submit(perform_review, job["id"], deepcopy(game), turns, len(eligible), body.scope)
        return job

    @app.get("/api/v1/jobs/{job_id}", dependencies=auth)
    def get_job(job_id: str):
        with store.connect() as con:
            row = con.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not row:
            raise HTTPException(404, "找不到复盘任务。")
        return json.loads(row["data"])

    @app.post("/api/v1/jobs/{job_id}/cancel", dependencies=auth)
    def cancel_job(job_id: str):
        with store.connect(True) as con:
            row = con.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
            if not row:
                raise HTTPException(404, "找不到复盘任务。")
            data = json.loads(row["data"])
            if data["status"] == "cancelled":
                return data
            if data["status"] not in ("queued", "running"):
                raise HTTPException(409, "这次复盘已经结束，无需取消。")
            data.update(status="cancelled", error="复盘已取消。当前正在执行的局面会在返回或超时后停止，棋谱仍然保留。")
            con.execute("UPDATE jobs SET status='cancelled',data=? WHERE id=?", (json.dumps(data, ensure_ascii=False), job_id))
        return data

    @app.get("/api/v1/puzzles", dependencies=auth)
    def puzzles():
        return {"items": [public_puzzle(p) for p in PUZZLES], "notice": "内置题为原创基础练习；进阶训练请用自己的错题和老师确认过的题目。"}

    @app.get("/api/v1/puzzles/{puzzle_id}", dependencies=auth)
    def puzzle(puzzle_id: str):
        item = find_puzzle(puzzle_id)
        if item is None:
            raise HTTPException(404, "找不到这道练习。")
        return public_puzzle(item)

    @app.post("/api/v1/puzzles/{puzzle_id}/attempt", dependencies=auth)
    def attempt(puzzle_id: str, body: AttemptInput):
        ensure_consent()
        item = find_puzzle(puzzle_id)
        if not item:
            raise HTTPException(404, "找不到这道练习。")
        if body.x >= item["size"] or body.y >= item["size"]:
            raise HTTPException(400, "落点超出棋盘。")
        if any(s["x"] == body.x and s["y"] == body.y for s in item["initial_stones"]):
            raise HTTPException(400, "这个位置已经有棋子了，换一个空点试试。")
        correct = [body.x, body.y] in item["solutions"]
        with store.connect(True) as con:
            ensure_consent(con)
            con.execute("INSERT INTO attempts(puzzle_id,correct,x,y,created_at) VALUES(?,?,?,?,?)", (puzzle_id, int(correct), body.x, body.y, now()))
            count = con.execute("SELECT COUNT(*) FROM attempts WHERE puzzle_id=?", (puzzle_id,)).fetchone()[0]
        reveal = correct or count >= 3
        return {"correct": correct, "attempts": count,
                "message": item["explanation"] if correct else "这个想法还没有完成题目的目标。先数气，再试一次。",
                "hint": item["hint"], "solution": item["solutions"] if reveal else None,
                "explanation": item["explanation"] if reveal else None}

    def read_training(session_id, con=None):
        if con is None:
            with store.connect() as own:
                row = own.execute("SELECT * FROM training_sessions WHERE id=?", (session_id,)).fetchone()
        else:
            row = con.execute("SELECT * FROM training_sessions WHERE id=?", (session_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "找不到这次练习，请重新选一道题。")
        return {**dict(row), "data": json.loads(row["data"])}

    def training_view(row):
        return {**public_exercise(row["data"]),
                **{key: row[key] for key in ("id", "revision", "created_at", "updated_at")},
                "progress": row["data"].get("_progress", {"attempts": 0, "resets": 0, "completions": 0})}

    @app.get("/api/v1/training/catalog", dependencies=auth)
    def training_topics():
        return {**training_catalog(), "curriculum": {
            "book": "幼儿围棋基础教程·养正篇 8–5级",
            "current_unit": "第10单元：对杀（家长提供）",
            "notice": "围绕对杀主题设计原创局部练习。尚未取得教材本单元原文，不声称复现原书题目或完整目录。",
            "routine": ["找到双方目标棋块", "分别数独有气和公气", "提出两个次序", "逐手试下并重新数气", "说出为什么需要这样下"],
        }}

    @app.post("/api/v1/training/sessions", dependencies=auth, status_code=201)
    def new_training(body: TrainingInput):
        ensure_consent()
        rate_limit("training-new", 30)
        try:
            exercise = generate_exercise(body.topic, body.level, body.seed if body.seed is not None else secrets.randbits(50))
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        stamp = now()
        row = {"id": uuid4().hex, "data": exercise, "revision": 0, "created_at": stamp, "updated_at": stamp}
        with store.connect(True) as con:
            ensure_consent(con)
            if con.execute("SELECT COUNT(*) FROM training_sessions").fetchone()[0] >= 10000:
                raise HTTPException(409, "练习记录已达到一万次，请先导出备份并清理不需要的记录。")
            con.execute("INSERT INTO training_sessions(id,data,revision,created_at,updated_at) VALUES(?,?,?,?,?)",
                        (row["id"], json.dumps(exercise, ensure_ascii=False), 0, stamp, stamp))
        return training_view(row)

    @app.get("/api/v1/training/sessions", dependencies=auth)
    def list_training():
        with store.connect() as con:
            rows = con.execute("SELECT * FROM training_sessions ORDER BY updated_at DESC LIMIT 100").fetchall()
        return {"items": [training_view({**dict(row), "data": json.loads(row["data"])}) for row in rows]}

    @app.get("/api/v1/training/sessions/{session_id}", dependencies=auth)
    def get_training(session_id: str):
        return training_view(read_training(session_id))

    def training_change(session_id, revision, operation, kind):
        # The search happens outside the write transaction so a difficult
        # variation cannot block saving the live game on another device.
        row = read_training(session_id)
        if row["revision"] != revision:
            raise HTTPException(409, "这道题已在另一个页面改变，请刷新后继续。")
        ensure_consent()
        try:
            updated, feedback = operation(row["data"])
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        progress = deepcopy(row["data"].get("_progress", {"attempts": 0, "resets": 0, "completions": 0}))
        if kind == "attempt":
            progress["attempts"] += 1
            if updated["status"] == "success" and row["data"]["status"] != "success":
                progress["completions"] += 1
        else:
            progress["resets"] += 1
        updated["_progress"] = progress
        with store.connect(True) as con:
            ensure_consent(con)
            current = read_training(session_id, con)
            if current["revision"] != revision:
                raise HTTPException(409, "这道题已在另一个页面改变，请刷新后继续。")
            row.update(data=updated, revision=revision + 1, updated_at=now())
            con.execute("UPDATE training_sessions SET data=?,revision=?,updated_at=? WHERE id=?",
                        (json.dumps(updated, ensure_ascii=False), row["revision"], row["updated_at"], session_id))
        output = training_view(row)
        if feedback is not None:
            output["feedback"] = feedback
        return output

    @app.post("/api/v1/training/sessions/{session_id}/attempt", dependencies=auth)
    def training_attempt(session_id: str, body: TrainingAttempt):
        rate_limit("training-attempt", 120)
        return training_change(session_id, body.expected_revision, lambda obj: attempt_exercise(obj, body.x, body.y), "attempt")

    @app.post("/api/v1/training/sessions/{session_id}/reset", dependencies=auth)
    def training_reset(session_id: str, body: TrainingRevision):
        return training_change(session_id, body.expected_revision, lambda obj: (reset_exercise(obj), None), "reset")

    @app.delete("/api/v1/training/sessions/{session_id}", dependencies=auth)
    def delete_training(session_id: str):
        with store.connect(True) as con:
            con.execute("DELETE FROM training_sessions WHERE id=?", (session_id,))
        return {"deleted": True}

    @app.get("/api/v1/practice", dependencies=auth)
    def practice():
        with store.connect() as con:
            rows = con.execute("SELECT p.*,g.data AS game_data FROM practice p JOIN games g ON g.id=p.game_id ORDER BY p.created_at DESC").fetchall()
        items = []
        for row in rows:
            item = dict(row)
            game = json.loads(item.pop("game_data"))
            item.update(game_title=game["title"], size=game["size"])
            items.append(item)
        return {"items": items}

    @app.post("/api/v1/practice", dependencies=auth, status_code=201)
    def add_practice(body: PracticeInput):
        item = {"id": uuid4().hex, **body.model_dump(), "created_at": now()}
        with store.connect(True) as con:
            ensure_consent(con)
            game = read_game(body.game_id, con)
            require_teaching_access(game)
            view(game, body.turn)
            existing = con.execute("SELECT * FROM practice WHERE game_id=? AND turn=?", (body.game_id, body.turn)).fetchone()
            if existing:
                return dict(existing)
            con.execute("INSERT INTO practice(id,game_id,turn,note,created_at) VALUES(?,?,?,?,?)", tuple(item[k] for k in ("id", "game_id", "turn", "note", "created_at")))
        return item

    @app.delete("/api/v1/practice/{item_id}", dependencies=auth)
    def remove_practice(item_id: str):
        with store.connect(True) as con:
            con.execute("DELETE FROM practice WHERE id=?", (item_id,))
        return {"deleted": True}

    @app.get("/api/v1/dashboard", dependencies=auth)
    def dashboard():
        all_games = [g for g in store.games() if not g.get("source_game_id")]
        finished = sorted([g for g in all_games if g["status"] == "finished"], key=lambda g: g["created_at"], reverse=True)
        decisions = []
        for game in finished:
            result = game.get("result", "")
            if result.startswith(("B+", "W+")):
                decisions.append(result[0] == game["player_color"])
        wins, losses = sum(decisions), len(decisions) - sum(decisions)
        streak = 0
        for game in finished:
            result = game.get("result", "")
            if not result.startswith(("B+", "W+")) or result[0] == game["player_color"]:
                break
            streak += 1
        focus = Counter()
        for game in finished[:10]:
            for tag in (game.get("review") or {}).get("tags", []):
                focus[tag["name"]] += tag["count"]
        with store.connect() as con:
            attempts = con.execute("SELECT COUNT(*),COALESCE(SUM(correct),0),COUNT(DISTINCT puzzle_id) FROM attempts").fetchone()
            practice_count = con.execute("SELECT COUNT(*) FROM practice").fetchone()[0]
            training = [json.loads(r[0]) for r in con.execute("SELECT data FROM training_sessions")]
        training_success = [t for t in training if t.get("_progress", {}).get("completions", 0) or t["status"] == "success"]
        training_topics_count = Counter()
        for t in training_success:
            training_topics_count[t["topic"]] += t.get("_progress", {}).get("completions", 1)
        return {"total_games": len(all_games), "finished_games": len(finished), "wins": wins, "losses": losses,
                "winrate": round(wins / len(decisions), 3) if len(decisions) >= 5 else None,
                "result_sample_size": len(decisions), "recent_games": [game_summary(g) for g in all_games[:10]],
                "focus": [{"name": k, "count": v} for k, v in focus.most_common(4)],
                "practice_count": practice_count, "reviewed_games": sum(bool(g.get("review")) for g in all_games),
                "moods": dict(Counter(g.get("mood", "calm") for g in finished[:10])), "streak": streak,
                "puzzle_attempts": attempts[0], "puzzle_correct": attempts[1], "puzzles_tried": attempts[2],
                "training": {"sessions": len(training), "completed": sum(training_topics_count.values()),
                             "completed_sessions": len(training_success),
                             "unique_completed": len({t["problem_key"] for t in training_success}),
                             "attempts": sum(t.get("_progress", {}).get("attempts", 0) for t in training),
                             "by_topic": dict(training_topics_count)},
                "recommendation": "今天可以先休息，或只复盘一处。等级不需要今天追回来。" if streak >= 2 else "今天的目标：说清一个想法，复盘一处问题。",
                "notice": "胜率只统计已录入且胜负明确的对局；平台等级与正式业余段位没有在此换算。"}

    @app.get("/api/v1/export", dependencies=auth)
    def export_data():
        with store.connect() as con:
            practice_rows = [dict(r) for r in con.execute("SELECT * FROM practice")]
            attempt_rows = [dict(r) for r in con.execute("SELECT * FROM attempts")]
            training_rows = [training_view({**dict(r), "data": json.loads(r["data"])}) for r in con.execute("SELECT * FROM training_sessions")]
        return {"format": "go-coaching-family-export", "version": 2, "exported_at": now(),
                "profile": store.profile(), "games": store.games(), "practice": practice_rows, "attempts": attempt_rows,
                "training": training_rows}

    @app.delete("/api/v1/data", dependencies=auth)
    def delete_data(body: DeleteInput):
        with store.connect(True) as con:
            for table in ("jobs", "practice", "attempts", "training_sessions", "games", "settings"):
                con.execute(f"DELETE FROM {table}")
        return {"deleted": True}

    web_root = Path(__file__).resolve().parents[2] / "web"
    if web_root.is_dir():
        app.mount("/", StaticFiles(directory=web_root, html=True), name="web")
    return app


app = create_app()
