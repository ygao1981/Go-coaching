/* DOM-mock regressions for asynchronous UI state. This does not render CSS,
   run a browser, or replace the Playwright/WeChat-device acceptance checks. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const withoutBoot = source.replace(/\nrefreshHealth\(\);\nroute\(\);\s*$/, '\n');
assert.notEqual(source, withoutBoot, 'Expected to remove only automatic page startup.');
const events = new Map();
const nodes = new Map();
function node(extra = {}) {
  let markup = '', text = '';
  return {
    tagName: 'BUTTON', disabled: false, isConnected: true, open: false, dataset: {},
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = String(value); text = markup.replace(/<[^>]*>/g, ''); },
    get textContent() { return text; },
    set textContent(value) { text = String(value); markup = text; },
    classList: { add() {}, remove() {} },
    addEventListener() {}, close() { this.open = false; }, showModal() { this.open = true; },
    ...extra,
  };
}
const document = {
  querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); },
  addEventListener(name, callback) { events.set(name, callback); },
};
const context = vm.createContext({
  document, window: { addEventListener() {} }, location: { hash: '#board/a' },
  localStorage: { getItem() { return ''; }, setItem() {}, removeItem() {} },
  AbortController, URLSearchParams, Date, Math, Map, console,
  setTimeout(callback, delay) { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
  clearTimeout, ResizeObserver: class { observe() {} disconnect() {} },
  confirm: () => true, prompt: () => null,
});
vm.runInContext(withoutBoot, context, { filename: 'web/app.js' });
const S = vm.runInContext('S', context);
assert.equal(S.autoQuestions, false, 'Automatic questions must be opt-in.');
const notices = [], renders = [], navigations = [], downloads = [], checks = [];
context.toast = message => notices.push(message);
context.renderBoard = () => renders.push(S.board?.game.id);
context.go = route => navigations.push(route);
context.download = (...args) => downloads.push(args);

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}
function game(id, turn = 3) {
  return { id, title: id, size: 9, mode: 'teaching', status: 'active', player_color: 'B', moves: [{ color: 'B', x: 0, y: 1 }, { color: 'W', x: 0, y: 0 }, { color: 'B', x: 1, y: 0 }],
    state: { move_number: turn, next_player: turn % 2 ? 'W' : 'B', board: [] }, review: null };
}
function board(id, turn = 3) {
  return { game: game(id, turn), turn, analysis: null, variation: null, job: null, turnRequest: 0, mutating: false };
}
function reset(id = 'a', turn = 3) {
  S.page = 'board'; S.routeVersion += 1; S.board = board(id, turn);
  S.autoQuestions = false;
  notices.length = renders.length = navigations.length = downloads.length = 0;
  S.jobs.clear();
}
function button(action, label, data = {}) {
  const element = node({ dataset: { action, ...data } });
  element.innerHTML = label;
  return element;
}
function click(element) {
  return events.get('click')({ target: { closest: () => element }, preventDefault() {} });
}

reset();
{
  const old = deferred(), latest = deferred();
  context.api = path => path.endsWith('turn=0') ? old.promise : latest.promise;
  const first = context.loadTurn(0), second = context.loadTurn(1);
  latest.resolve(game('a', 1)); await second;
  old.resolve(game('a', 0)); await first;
  assert.equal(S.board.turn, 1);
  assert.equal(renders.length, 1);
  checks.push('latest turn wins when earlier response arrives late');
}

reset();
{
  const pending = deferred(); context.api = () => pending.promise;
  const element = button('analyze', '给我一个思考方向', { reveal: 'false' });
  const task = click(element);
  S.board = board('b'); S.routeVersion += 1;
  pending.resolve({ summary: 'belongs to a', candidates: [] }); await task;
  assert.equal(S.board.analysis, null);
  assert.equal(renders.length, 0);
  checks.push('late analysis never enters a different board');
}

reset();
{
  context.api = async () => { throw new Error('模拟服务不可用'); };
  const element = button('analyze', '给我一个思考方向', { reveal: 'false' });
  await click(element);
  assert.equal(element.textContent, '给我一个思考方向');
  assert.equal(element.disabled, false);
  assert.equal(notices.at(-1), '模拟服务不可用');
  const ai = button('ai-move', '请引擎走一步');
  await click(ai);
  assert.equal(ai.textContent, '请引擎走一步');
  assert.equal(ai.disabled, false);
  assert.equal(S.board.mutating, false);
  checks.push('failed analysis and AI move restore label, enabled state and edit lock');
}

reset();
{
  const pending = deferred(); context.api = () => pending.promise;
  const task = click(button('review-start', '完整复盘', { scope: 'full' }));
  S.board = board('b'); S.routeVersion += 1;
  const job = { id: 'ja', game_id: 'a', status: 'running', progress: 0, total: 2 };
  pending.resolve(job); await task;
  assert.equal(S.board.job, null);
  assert.equal(S.jobs.get('a'), job);
  assert.equal(renders.length, 0);
  checks.push('late review enqueue stays associated with its original game');
}

reset();
{
  S.board.analysis = { candidates: [{ pv: ['B9', 'C9'] }] };
  const pending = deferred(); context.api = () => pending.promise;
  const task = click(button('variation', '看看后续变化', { index: '0' }));
  S.board = board('b'); S.routeVersion += 1;
  pending.resolve({ states: [{ board: [] }], notice: 'fixture' }); await task;
  assert.equal(S.board.variation, null);
  assert.equal(renders.length, 0);
  checks.push('late variation cannot replace another game board');
}

reset();
{
  const pending = deferred(); context.api = () => pending.promise;
  const oldJob = { id: 'ja', game_id: 'a', status: 'running' };
  S.board.job = oldJob;
  const task = context.pollJob(oldJob);
  S.board = board('b'); S.board.job = { id: 'jb', game_id: 'b' }; S.routeVersion += 1;
  pending.reject(new Error('old task is gone')); await task;
  assert.equal(S.board.job.id, 'jb');
  assert.equal(renders.length, 0);
  assert.equal(notices.length, 0);
  checks.push('late polling failure cannot clear a new game task');
}

reset('original1234');
{
  const pending = deferred(); context.fetch = () => pending.promise;
  const task = click(button('export-sgf', '导出棋谱'));
  S.board = board('different1234');
  pending.resolve({ ok: true, text: async () => '(;GM[1])' }); await task;
  assert.equal(downloads[0][0], '棋谱_original.sgf');
  checks.push('SGF export retains the original filename after navigation');
}

reset();
{
  const pending = deferred(); context.api = () => pending.promise;
  const task = click(button('fork', '从这里试下'));
  S.board = board('b'); S.routeVersion += 1;
  pending.resolve({ id: 'new-fork' }); await task;
  assert.equal(navigations.length, 0);
  assert.match(notices.at(-1), /试下棋局已经创建/);
  checks.push('late fork completion does not force navigation away from another page');
}

reset();
{
  const pending = deferred(); context.api = () => pending.promise;
  const modal = document.querySelector('#modal');
  let onPoint;
  context.renderCanvas = (_canvas, _size, _board, _last, _candidates, callback) => { onPoint = callback; };
  S.puzzle = { id: 'p', size: 9, title: '题目', category: '数气', prompt: '试一手', initial_stones: [], result: null };
  context.drawPuzzle();
  assert.equal(modal.open, true);
  const task = onPoint(0, 0);
  context.closeModal();
  pending.resolve({ correct: false, message: '再想想', hint: '', solution: [] }); await task;
  assert.equal(modal.open, false);
  assert.equal(S.puzzle, null);
  checks.push('late puzzle attempt cannot reopen a dismissed dialog');
}

{
  const html = context.reportHTML({ summary: 'test', items: [], coverage: {}, warnings: [] });
  assert.match(html, /重新选择复盘范围/);
  const escape = vm.runInContext('h', context);
  assert.equal(escape('<script>"&\''), '&lt;script&gt;&quot;&amp;&#39;');
  checks.push('completed review can be rerun with a different scope; user text is escaped');
}

reset('a', 1);
{
  S.autoQuestions = true;
  S.board.game.moves = S.board.game.moves.slice(0, 1);
  const saved = game('a', 2); saved.moves = saved.moves.slice(0, 2);
  const calls = [];
  context.api = async (path, options) => {
    calls.push({ path, body: options.body });
    return path.endsWith('/moves') ? saved : { questions: ['先数气'], candidates: [], verified: false };
  };
  await context.changeGame('moves', { color: 'W', x: 0, y: 0, expected_moves: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, '/games/a/analysis');
  assert.equal(calls[1].body.turn, 2);
  assert.equal(calls[1].body.reveal, false);
  assert.equal(S.board.analysis.questions[0], '先数气');
  assert.equal(S.board.analysis.candidates.length, 0);
  checks.push('opt-in opponent move asks questions with reveal=false, never automatic candidate hints');
}

reset('a', 2);
{
  S.autoQuestions = true;
  S.board.game.moves = S.board.game.moves.slice(0, 2);
  const calls = [];
  context.api = async (path) => { calls.push(path); return game('a', 3); };
  await context.changeGame('moves', { color: 'B', x: 1, y: 0, expected_moves: 2 });
  assert.equal(calls.length, 1);
  assert.equal(S.board.analysis, null);
  checks.push('own move does not trigger automatic opponent coaching');
}

reset('a', 1);
{
  S.autoQuestions = true;
  S.board.game.moves = S.board.game.moves.slice(0, 1);
  const saved = game('a', 2); saved.moves = saved.moves.slice(0, 2);
  const pending = deferred();
  context.api = async path => path.endsWith('/moves') ? saved : pending.promise;
  const task = context.changeGame('moves', { color: 'W', x: 0, y: 0, expected_moves: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(S.board.autoAsking, true);
  await events.get('change')({ target: { id: 'auto-questions', checked: false } });
  pending.resolve({ questions: ['迟回问题'], candidates: [] }); await task;
  assert.equal(S.autoQuestions, false);
  assert.equal(S.board.autoAsking, false);
  assert.equal(S.board.analysis, null);
  checks.push('turning automatic questions off invalidates an in-flight reply');
}

reset('a', 1);
{
  S.autoQuestions = true;
  S.board.game.moves = S.board.game.moves.slice(0, 1);
  const saved = game('a', 2); saved.moves = saved.moves.slice(0, 2);
  const pending = deferred();
  context.api = async (path, options) => path.endsWith('/moves') ? (options.body.color === 'W' ? saved : game('a', 3)) : pending.promise;
  const opponent = context.changeGame('moves', { color: 'W', x: 0, y: 0, expected_moves: 1 });
  await new Promise(resolve => setImmediate(resolve));
  await context.changeGame('moves', { color: 'B', x: 1, y: 0, expected_moves: 2 });
  pending.resolve({ questions: ['上一个局面的问题'], candidates: [] }); await opponent;
  assert.equal(S.board.turn, 3);
  assert.equal(S.board.autoAsking, false);
  assert.equal(S.board.analysis, null);
  checks.push('playing the next own move clears stale automatic-question loading state');
}

reset('a', 1);
{
  S.autoQuestions = true;
  S.board.game.moves = S.board.game.moves.slice(0, 1);
  const saved = game('a', 2); saved.moves = saved.moves.slice(0, 2);
  context.api = async path => { if (path.endsWith('/moves')) return saved; throw new Error('分析超时'); };
  await context.changeGame('moves', { color: 'W', x: 0, y: 0, expected_moves: 1 });
  assert.equal(S.board.game.moves.length, 2);
  assert.equal(S.board.autoAsking, false);
  assert.match(notices.at(-1), /这手已保存/);
  checks.push('automatic question failure leaves the recorded move saved and explains partial success');
}
console.log(JSON.stringify({ status: 'passed', kind: 'DOM mock only; no rendered browser coverage', checks }, null, 2));
