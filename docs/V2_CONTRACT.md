# 2.0 实时辅导接口约定

本轮优先完成电脑网页的实时语音辅导。原有棋谱、复盘、小程序接口保持兼容。

## 逐手教练

`POST /api/v1/games/{id}/coach`

请求：`{ "turn": 2, "stage": "question", "deep": false }`

- `stage`：`question`（先思考）、`hint`（提示）、`options`（比较落点）。
- `deep=false` 只做即时规则和局面证据分析；`deep=true` 可调用已配置的 KataGo。网页先请求即时结果，再按家长设置请求深入分析。
- 所有“你 / 我方”固定指 `game.player_color`，不会随轮次翻转。
- 对手下完才给孩子应对落点；孩子下完只反馈实际变化，等对手落子。
- `/moves` 保存成功后再调用；响应必须由前端核对棋局、手数、请求序号，过时响应不得显示或朗读。

响应：

```json
{
  "game_id": "...", "position_key": "...", "turn": 2,
  "child_color": "B", "next_player": "B", "event": "opponent_move",
  "stage": "question", "headline": "先看看这块棋的气",
  "summary": "逐步、可核验的讲解", "speech_text": "适合朗读的短讲解和一个问题",
  "intent": { "text": "这步可能在...", "evidence": ["实际棋盘变化"], "uncertainty": "说明" },
  "question": "一个具体的问题", "questions": ["同一个问题"], "hints": ["循序提示"],
  "facts": [{ "kind": "atari", "text": "...", "points": [{"x": 3, "y": 3}] }],
  "race": null, "candidates": [], "root": null,
  "engine": "local", "engine_label": "局面证据讲解", "verified": false,
  "warnings": [], "lesson": {"topic":"semeai", "title":"对杀：先数气，再看次序"}
}
```

`event` 为 `start / opponent_move / child_move`。`candidates` 沿用旧分析接口结构，含 `move / coordinate / reason / pv`。`root` 始终是黑方视角；不能直接作为孩子视角朗读。`race` 若存在包含两块相邻棋块的实际气集合，不是已经证明的对杀胜负。

## 对杀练习

前端以单独训练页为主；原8道基础题保留为入门热身，不计为新题库规模。

| 接口 | 输入 / 行为 |
| --- | --- |
| `GET /api/v1/training/catalog` | 主题、难度、生成器验证指标、课程说明 |
| `POST /api/v1/training/sessions` | `{topic, level:1..3, seed?:整数}`，创建并返回新题 |
| `GET /api/v1/training/sessions` | 最近100条练习状态 |
| `GET /api/v1/training/sessions/{id}` | 继续同一道题 |
| `POST /api/v1/training/sessions/{id}/attempt` | `{x,y,expected_revision}`，孩子落子后自动走对方应手 |
| `POST /api/v1/training/sessions/{id}/reset` | `{expected_revision}`，重新做同题 |
| `DELETE /api/v1/training/sessions/{id}` | 删除一次练习 |

主题标识：`semeai / shared_liberties / move_order / capture_rescue`。

公开对象字段：`id,revision,created_at,updated_at,topic,topic_label,level,seed,title,prompt,restriction,size,initial_stones,child_color,to_play,allowed_points,target,protected,board,state,moves,status,feedback,problem_key,progress`。`allowed_points` 是这道局部题的当前空点，仍需通过正常禁着检查；题面必须显示边界。`target` 是要提走的棋块锚点，`protected` 是需要保护的己方棋块锚点。

状态：`active / success / failed / unresolved`。反馈：`{status,correct,message,explanation,opponent_move}`。不能把“未解出”说成必败；不能把解完一个局部目标说成赢下整盘。

响应不含完整解答或搜索树。练习状态在SQLite持久化，修改使用revision防止两页互相覆盖。删除全部数据及家庭导出都包含训练记录。

`progress` 记录合法尝试数、重做数与完成次数。重做不会抹掉累计记录。`dashboard.training.completed` 是累计完成次数，`completed_sessions` 是完成过的练习记录数，`unique_completed` 按 `problem_key` 归一去重，避免把重复或旋转记为掌握了新棋形。

## 局面一致性

所有游戏 `view` 响应增加 `position_key`，对应当前返回手数的实际局面及完整落子前缀。`coach` 和 `moves / undo / ai-move` 支持可选 `expected_position_key`；使用新版网页时应一并发送，避免另一个窗口撤销并改下后手数相同的问题。旧版小程序不发送此字段仍兼容。

## 语音

浏览器 SpeechSynthesis 负责朗读，家长点击“开启语音”后启用。实际探测中文声音，选择声音和语速；新手数、退回、换局、关语音必须停止旧朗读。语音输入是独立的可选功能，明确可能由浏览器服务在线识别，结果先呈现并确认再录入棋盘。键盘坐标、点击棋盘始终可用。
