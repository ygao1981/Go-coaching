# 核心与兼容接口契约

2.0 新增的实时语音教练、生成对杀训练和局面标识见 [V2_CONTRACT.md](V2_CONTRACT.md)。本文件保留1.x兼容接口，供现有小程序使用；新版网页主流程已改为实时逐手辅导。

坐标一律 `x,y`，从左上角 0 开始。棋子 `B/W`，空位 `null`。停一手：`x=null,y=null`。

## Python 核心接口（app/core.py、app/sgf.py、app/analysis.py）

`replay(game: dict, turn: int | None = None) -> dict`：校验并重放。返回 `board`（二维数组）、`next_player`、`captures`（B/W）、`last_move`、`move_number`、`consecutive_passes`。game 包含 size/komi/rules/moves/initial_stones/initial_player。非法输入抛 `ValueError` 子类。

`append_move(game: dict, move: dict) -> dict`：不修改输入，返回新增落子后的 game，校验轮次、自杀、提子、劫（中国/AGA 使用局面重复限制，日本简单劫），允许停一手。

`parse_sgf(text: str) -> dict`：返回 size/komi/rules/moves/initial_stones/initial_player/title/black_name/white_name/result/warnings。拒绝不支持的规则、中盘摆子、矩形棋盘，第一局主分支，提示省略变化。

`export_sgf(game: dict) -> str`：可读回，转义值，写明 RU/KM/SZ/PL/AB/AW/PB/PW/RE。

`analyze_position(game: dict, turn: int, level: str = '3k', reveal: bool = False) -> dict`：同步、线程安全；检查当前局面和最后一手。返回 `engine`（heuristic/katago）、`engine_label`、`verified`（是否真正引擎输出）、`summary`、`intent`（text/evidence/uncertainty）、`questions`（字符串数组）、`observations`（字符串数组）、`candidates`（move:{color,x,y},coordinate,reason,visits,score_lead_black,winrate_black,pv）以及 `root`（可空，score_lead_black/winrate_black/visits）、`warnings`、`turn`、`next_player`。reveal=false 不返回候选和 PV，但仍可有问题。heuristic 不伪造胜率/失分/全局胜负判断。明确“可能意图”。环境无 KataGo 仍可运行基础教学。

`engine_status() -> dict`：configured/available/name/message；配置缺失或失败显式反馈，不声称已接通。

## HTTP API（全部业务接口 /api/v1）

响应 JSON 对象，列表 `items`。错误 FastAPI `detail` 为中文。

- GET `/health`：service/version/engine/auth_required。
- 请求认证：`Authorization: Bearer <家庭访问密钥>`；本地默认无密钥仅监听 127.0.0.1，公网必须配置。小程序设置填写自己的服务器地址和密钥，不内置任何真实密钥。
- GET `/profile`；PUT `/profile`：nickname（默认小棋手）、rank（3k）、daily_minutes（15）、goal（稳住节奏，学会自己想棋）、guardian_consent（布尔）。
- GET `/games` -> items。POST `/games` body title,size(9/13/19),komi,rules(chinese/japanese/aga),mode(review/teaching/record),player_color(B/W),black_name,white_name -> game（含 state）。
- GET `/games/{id}?turn=N` -> game（所有moves+指定turn的state）。DELETE 同路径。
- POST `/games/import` body sgf,mode(review),player_color -> game。
- GET `/games/{id}/sgf` -> SGF文本。
- POST `/games/{id}/moves` body color,x,y,expected_moves（并发保护）-> game。
- POST `/games/{id}/undo` body expected_moves -> game（只撤销末手）。
- POST `/games/{id}/finish` body result,reflection（可选）,mood（calm/frustrated/tired/happy） -> game。转 finished；record 完成后允许复盘。
- POST `/games/{id}/analysis` body turn（0..moves.length）,level(默认profile.rank),reveal(false) -> analysis。active record 只返回 engine:record_only、通用问题，不返回局面分析。
- POST `/games/{id}/review` body scope（quick/full，默认quick）、max_positions（快速模式默认12、最多30；full忽略抽样上限） -> HTTP 202，返回 job（id/job_id/game_id/status/progress/total/scope/created_at）。quick 均匀抽样；full 分析全部己方着法。默认启发式只报告可验证局部事实；接通 KataGo 才提供引擎估计失分。record active 禁止。
- GET `/jobs/{id}` -> job。status 为 queued/running/done/failed/cancelled；完成时包含 report，失败时包含 error。report 包含 items、summary、tags、coverage、next_exercise。
- POST `/jobs/{id}/cancel` 无必需body -> cancelled job。重复取消幂等；done/failed返回409。当前局面允许等待响应或超时，之后停止；取消结果不会写回棋局。
- POST `/games/{id}/fork` body turn/title -> 独立教学棋局，保留初始摆子与让子信息。不会改动原谱。
- POST `/games/{id}/variation` body turn/coordinates（最多30个GTP坐标，列略I） -> states（含初始局面和每步局面）/coordinates/notice。只读验证变化，record active 禁止。
- POST `/games/{id}/ai-move` body expected_moves -> game。仅教学模式且真实引擎候选通过验证可用，否则返回503等明确错误。请求期间局面改变则拒绝旧结果。
- GET `/dashboard` -> total_games,finished_games,wins,losses,winrate（样本不足 null）,recent_games,focus,practice_count,reviewed_games,moods,streak（连败）,recommendation。
- GET `/puzzles` -> items（id,title,category,level,size,initial_stones,to_play,prompt,不会返回解法）。GET `/puzzles/{id}` -> puzzle。POST `/puzzles/{id}/attempt` body x,y -> correct,message,hint,solution（仅答对/累计三次失败后可见）,attempts。
- GET `/practice` -> items（个人错题）。POST `/practice` body game_id,turn,note -> item。DELETE `/practice/{id}`。
- GET `/export` -> 家庭数据JSON；DELETE `/data` body confirm:'DELETE' -> deleted:true（前端二次确认）。

每局返回字段：id/title/size/komi/rules/mode/player_color/black_name/white_name/status/result/reflection/mood/created_at/updated_at/moves/initial_stones/initial_player/warnings/state/review（可空）。

`review` 结果：engine/summary/items/tags/coverage/next_exercise。coverage 含 scope/analyzed/total_player_moves/complete/description。每个 item: turn/played_color/coordinate/title/detail/tag/loss（null 或引擎估计）/raw_score_change/before_root/analysis（含问题）。

`candidate.pv` 为 GTP 字符串列表，可交给 variation 接口验证重放。`state.last_move` 含 color/x/y/captured。引擎候选按 order，基础教学候选不携带访问数/目差/胜率。

首次保存学习记录需 profile.guardian_consent=true；未确认返回403。撤回后允许读取、导出与删除，禁止新增/修改学习记录和后台报告写回。记录到 SQLite 的原始SGF文本保留；GET `/games/{id}/sgf?original=true` 导出原文，默认导出规范化主线。

## 客户端

微信原生小程序位于 `miniprogram/`。网页伴随客户端 `web/` 与后端同源。所有中文交互。核心流程：导入/录谱→先想问题→分层提示→变化对比→只复盘三处→错题回练→家长看趋势。尚未接入引擎时显著显示基础教学，不显示假分数。展示文案：teaching=陪伴辅导、review=回看复盘、record=独立练习记谱。record 是用户主动选择的减少提示阶段；进行中只显示通用清单，结束后可分析。

实际使用：孩子在专用平板下棋，家长在电脑同步录入双方落子，新版网页默认自动请求固定孩子视角的 `/coach`。语音须先经用户点击开启；候选按需展开。电脑端可导出 SGF（用户确认），赛后可直接导入复盘。没有九九账户登录或后台自动同步。旧版小程序继续使用本文件的 `/analysis` 接口；新版语音页面的完整行为以V2契约为准。
