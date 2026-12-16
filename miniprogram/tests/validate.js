'use strict';

// Offline checks for the native mini program. This does not emulate WeChat's
// rendering engine, permission dialogs, network-domain enforcement, or devices.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const storage = new Map();
let requests = [];
let responses = [];
let deferred = [];
let app = { globalData: { profile: null } };
let actionIndex = 0;

global.getApp = () => app;
global.wx = {
  getStorageSync: key => storage.get(key),
  setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  removeStorageSync: key => storage.delete(key),
  request(options) {
    requests.push(options);
    const response = responses.shift();
    if (response && response.defer) { deferred.push(options); return; }
    queueMicrotask(() => {
      if (!response || response.networkError) options.fail({ errMsg: 'test network failure' });
      else options.success({ statusCode: response.status || 200, data: response.data });
    });
  },
  showModal: options => options.success({ confirm: true, content: 'DELETE' }),
  showActionSheet: options => options.success({ tapIndex: actionIndex }),
  showToast() {}, switchTab() {}, navigateTo() {}, redirectTo() {}, pageScrollTo() {},
  stopPullDownRefresh() {},
  setClipboardData: options => options.success(),
  onNeedPrivacyAuthorization() {}, offNeedPrivacyAuthorization() {}
};

const api = require('../utils/api');
const presentation = require('../utils/presentation');

function reset() {
  storage.clear(); requests = []; responses = []; deferred = []; actionIndex = 0;
  app = { globalData: { profile: null } };
}

function page(relative) {
  let definition;
  global.Page = value => { definition = value; };
  const filename = path.join(ROOT, relative, 'index.js');
  delete require.cache[require.resolve(filename)];
  require(filename);
  const instance = { data: structuredClone(definition.data), setData(values) { Object.assign(this.data, values); } };
  Object.entries(definition).forEach(([key, value]) => { if (typeof value === 'function') instance[key] = value.bind(instance); });
  return instance;
}

function game(options = {}) {
  const moves = options.moves || [];
  const board = Array.from({ length: 9 }, () => Array(9).fill(null));
  moves.forEach(move => { if (move.x != null) board[move.y][move.x] = move.color; });
  return Object.assign({ id: 'game-test', title: '测试棋谱', size: 9, komi: 7.5, rules: 'chinese',
    mode: 'teaching', status: 'active', player_color: 'B', result: '', warnings: [], review: null,
    initial_stones: [], initial_player: 'B', moves,
    state: { board, next_player: moves.length % 2 ? 'W' : 'B', captures: { B: 0, W: 0 },
      last_move: moves[moves.length - 1] || null, move_number: moves.length, consecutive_passes: 0 }
  }, options);
}

function allFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(directory, entry.name);
    return entry.isDirectory() ? allFiles(filename) : [filename];
  });
}

test('JavaScript syntax, JSON syntax and configured page files', () => {
  const files = allFiles(ROOT);
  files.filter(f => f.endsWith('.js')).forEach(filename => new vm.Script(fs.readFileSync(filename, 'utf8'), { filename }));
  files.filter(f => f.endsWith('.json')).forEach(filename => JSON.parse(fs.readFileSync(filename, 'utf8')));
  const appConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  assert.equal(appConfig.tabBar.list.length, 5);
  appConfig.pages.forEach(relative => ['js', 'json', 'wxml', 'wxss'].forEach(extension => {
    assert.ok(fs.existsSync(path.join(ROOT, relative + '.' + extension)), 'Missing ' + relative + '.' + extension);
  }));
  appConfig.tabBar.list.forEach(item => assert.ok(appConfig.pages.includes(item.pagePath)));
  files.filter(f => f.endsWith('.json')).forEach(filename => {
    const config = JSON.parse(fs.readFileSync(filename, 'utf8'));
    Object.values(config.usingComponents || {}).forEach(component => {
      const target = component.startsWith('/') ? path.join(ROOT, component.slice(1)) : path.resolve(path.dirname(filename), component);
      assert.ok(fs.existsSync(target + '.json'), 'Missing component ' + component);
    });
  });
});

test('WXML tag nesting, expression syntax and bound handler existence', () => {
  allFiles(ROOT).filter(f => f.endsWith('.wxml')).forEach(filename => {
    const source = fs.readFileSync(filename, 'utf8');
    const stack = [];
    const tokens = source.match(/<!--[\s\S]*?-->|<\/?[A-Za-z][\w:.-]*(?:"[^"]*"|'[^']*'|[^'">])*\/?>/g) || [];
    tokens.forEach(token => {
      if (token.startsWith('<!--')) return;
      const name = token.match(/^<\/?([\w:.-]+)/)[1];
      if (token.startsWith('</')) assert.equal(stack.pop(), name, filename + ': unbalanced tag');
      else if (!/\/>$/.test(token)) stack.push(name);
    });
    assert.equal(stack.length, 0, filename + ': unclosed tag');
    for (const directive of source.matchAll(/wx:(?:if|elif)="([^"]*)"/g)) {
      assert.match(directive[1], /^\{\{[\s\S]*\}\}$/, filename + ': condition must use an expression binding');
    }
    for (const expression of source.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      const code = expression[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
      new vm.Script('(' + code + ')', { filename });
    }
    let definition;
    global.Page = value => { definition = value; };
    global.Component = value => { definition = value.methods; };
    const script = filename.replace(/\.wxml$/, '.js');
    delete require.cache[require.resolve(script)]; require(script);
    for (const event of source.matchAll(/(?:bind|catch):?[\w-]+="([A-Za-z_][\w]*)"/g)) {
      assert.equal(typeof definition[event[1]], 'function', filename + ': missing handler ' + event[1]);
    }
  });
});

test('GTP coordinates preserve top-left origin, pass and omitted I', () => {
  assert.equal(presentation.coordinate(0, 0, 19), 'A19');
  assert.equal(presentation.coordinate(8, 0, 19), 'J19');
  assert.equal(presentation.coordinate(0, 8, 9), 'A1');
  assert.equal(presentation.coordinate(null, null, 19), '停一手');
  assert.equal(presentation.coordinate(19, 0, 19), '未知落点');
  assert.equal(presentation.coordinate(null, 0, 19), '未知落点');
});

test('Presentation accepts summary games and structured evidence without fabricated scores', () => {
  assert.equal(presentation.gameView({ id: 'a', move_count: 42, mode: 'record', status: 'active' }).moveCount, 42);
  assert.equal(presentation.rankText('beginner'), '入门');
  const analysis = presentation.analysisView({ engine: 'heuristic', intent: { text: '可能在连接', evidence: ['两子相邻', '仍有三口气'] }, candidates: [] }, 19);
  assert.equal(analysis.evidenceText, '两子相邻；仍有三口气');
  assert.equal(analysis.root, undefined);
  assert.equal(analysis.candidates.length, 0);
  const report = presentation.reportView({ items: [{ turn: 1, loss: null }], coverage: { description: '分析己方 12/100 手。' } });
  assert.equal(report.coverageText, '分析己方 12/100 手。');
  assert.equal(report.items[0].lossText, '');
});

test('Server configuration rejects credentials, paths and insecure public HTTP', () => {
  assert.equal(api.normalizeServer(' https://go.example.cn/api/v1/ '), 'https://go.example.cn');
  assert.equal(api.normalizeServer('http://127.0.0.1:8000'), 'http://127.0.0.1:8000');
  assert.equal(api.normalizeServer('http://192.168.1.20:8000'), 'http://192.168.1.20:8000');
  for (const value of ['ftp://example.cn', 'https://user:secret@example.cn', 'https://example.cn/secret', 'https://example.cn?a=1', 'https://example.cn:99999', 'http://example.cn']) assert.throws(() => api.normalizeServer(value));
});

test('Family authorization uses request header and server validation messages stay meaningful', async () => {
  api.saveConfig('https://go.example.cn', 'test-only-secret');
  responses.push({ status: 200, data: { ok: true } });
  assert.deepEqual(await api.request('/health'), { ok: true });
  assert.equal(requests[0].header.Authorization, 'Bearer test-only-secret');
  assert.ok(!requests[0].url.includes('test-only-secret'));
  responses.push({ status: 422, data: { detail: [{ msg: 'Value error, 贴目请填整数或半目。' }] } });
  await assert.rejects(api.request('/games'), /贴目请填整数或半目/);
  responses.push({ status: 409, data: { detail: '陪伴辅导模式才可以请引擎落子。' } });
  await assert.rejects(api.request('/games'), /陪伴辅导模式/);
});

test('Profile PUT contains exactly the supported fields and rank enum', async () => {
  const settings = page('pages/settings');
  settings.setData({ profileLoaded: true, nickname: '测试昵称', rankIndex: 7, minuteIndex: 2, goal: '先数气', guardianConsent: true });
  responses.push({ data: { nickname: '测试昵称', rank: '5d', daily_minutes: 15, goal: '先数气', guardian_consent: true } });
  await settings.saveProfile();
  const submitted = requests[0];
  assert.equal(submitted.method, 'PUT');
  assert.equal(submitted.data.rank, '5d');
  assert.deepEqual(Object.keys(submitted.data).sort(), ['daily_minutes', 'goal', 'guardian_consent', 'nickname', 'rank']);
  assert.equal(submitted.data.guardian_consent, true);
});

test('Companion mode is the default without a platform-permission gate; ambiguous komi is blocked', async () => {
  const games = page('pages/games');
  assert.equal(games.data.modeIndex, 0);
  responses.push({ data: { guardian_consent: true } }, { data: game() });
  await games.createGame();
  assert.equal(games.data.formError, '');
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
  assert.equal(requests[1].data.mode, 'teaching');
  games.setData({ modeIndex: 0, komi: '3.75' });
  responses.push({ data: { guardian_consent: true } });
  await games.createGame();
  assert.match(games.data.formError, /7.5 目/);
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
});

test('User-selected independent practice exposes recording while blocking prompts, fork and AI requests', async () => {
  const board = page('pages/board'); board.applyGame(game({ mode: 'record' }));
  board.setData({ id: 'game-test' });
  assert.equal(board.data.recordOnly, true); assert.equal(board.data.canPlay, true);
  await board.ask({ currentTarget: { dataset: { reveal: 'true' } } });
  await board.fork(); await board.startReview(); await board.aiMove();
  assert.equal(requests.length, 0);
  board.onPoint({ detail: { x: 2, y: 2 } });
  assert.equal(board.data.pending.label, 'C7');
});

test('Automatic questions default off, persist locally, and only follow manually entered opponent moves', async () => {
  const board = page('pages/board'); board.onLoad({ id: 'game-test' });
  assert.equal(board.data.autoQuestions, false);
  board.applyGame(game());
  board.toggleAutoQuestions({ detail: { value: true } });
  assert.equal(storage.get('go-coaching.auto-questions'), true);
  const anotherPage = page('pages/board'); anotherPage.onLoad({ id: 'another' });
  assert.equal(anotherPage.data.autoQuestions, true);
  const blackMove = { color: 'B', x: 2, y: 2 };
  responses.push({ data: game({ moves: [blackMove] }) });
  await board.move(2, 2);
  assert.equal(requests.filter(r => r.url.endsWith('/analysis')).length, 0, 'Own move must not trigger automatic questions');
  const whiteMove = { color: 'W', x: 6, y: 6 };
  responses.push({ data: game({ moves: [blackMove, whiteMove] }) }, { data: { turn: 2, engine: 'heuristic', questions: ['对手改变了哪里？'], candidates: [] } });
  await board.move(6, 6);
  const prompt = requests.find(r => r.url.endsWith('/analysis'));
  assert.deepEqual(prompt.data, { turn: 2, reveal: false });
  assert.equal(board.data.revealed, false); assert.equal(board.data.markers.length, 0);
  board.toggleAutoQuestions({ detail: { value: false } });
  assert.equal(board.data.analysis, null); assert.equal(storage.get('go-coaching.auto-questions'), false);
  board.applyGame(game({ mode: 'review', moves: [blackMove] }));
  board.setData({ autoQuestions: true });
  responses.push({ data: game({ mode: 'review', moves: [blackMove, whiteMove] }) });
  await board.move(6, 6);
  assert.equal(requests.filter(r => r.url.endsWith('/analysis')).length, 1, 'Backfill mode must not trigger automatic questions');
  const whiteSide = page('pages/board'); whiteSide.onLoad({ id: 'white-side' });
  whiteSide.applyGame(game({ player_color: 'W' })); whiteSide.toggleAutoQuestions({ detail: { value: true } });
  responses.push({ data: game({ player_color: 'W', moves: [blackMove] }) }, { data: { turn: 1, engine: 'heuristic', questions: ['黑棋改变了哪里？'], candidates: [] } });
  await whiteSide.move(2, 2);
  const prompts = requests.filter(r => r.url.endsWith('/analysis'));
  assert.equal(prompts.length, 2); assert.deepEqual(prompts[1].data, { turn: 1, reveal: false });
});

test('Disabling automatic questions discards an in-flight automatic response', async () => {
  const board = page('pages/board'); board.applyGame(game()); board.setData({ id: 'game-test', autoQuestions: true });
  responses.push({ defer: true });
  const operation = board.requestAnalysis(true, true);
  assert.equal(requests[0].data.reveal, false, 'Automatic calls may never reveal candidates');
  board.toggleAutoQuestions({ detail: { value: false } });
  deferred[0].success({ statusCode: 200, data: { engine: 'heuristic', turn: 0, summary: '关闭后不应展示', candidates: [] } });
  await operation;
  assert.equal(board.data.analysis, null); assert.equal(board.data.analysisLoading, false); assert.equal(board.data.autoQuestions, false);
});

test('Confirmed move sends explicit expected move count and current player', async () => {
  const board = page('pages/board');
  const moves = [{ color: 'B', x: 2, y: 2 }];
  board.applyGame(game({ moves })); board.setData({ id: 'game-test' });
  board.onPoint({ detail: { x: 6, y: 6 } });
  assert.equal(requests.length, 0, 'Touch alone must not place a stone');
  responses.push({ data: game({ moves: [...moves, { color: 'W', x: 6, y: 6 }] }) });
  await board.placePending();
  assert.deepEqual(requests[0].data, { color: 'W', x: 6, y: 6, expected_moves: 1 });
  assert.equal(board.data.turn, 2); assert.equal(board.data.pending, null);
});

test('Stale analysis response is discarded when the recorded position changes', async () => {
  const board = page('pages/board'); board.applyGame(game()); board.setData({ id: 'game-test' });
  responses.push({ defer: true });
  const operation = board.ask({ currentTarget: { dataset: { reveal: 'false' } } });
  assert.equal(deferred.length, 1);
  board.applyGame(game({ moves: [{ color: 'B', x: 2, y: 2 }] }));
  deferred[0].success({ statusCode: 200, data: { turn: 0, engine: 'heuristic', summary: '过期结果', candidates: [] } });
  await operation;
  assert.equal(board.data.analysis, null); assert.equal(board.data.turn, 1); assert.equal(board.data.analysisLoading, false);
});

test('Historical review and variation preview cannot place new stones', async () => {
  const board = page('pages/board');
  const initial = game(); const historical = game({ moves: [{ color: 'B', x: 2, y: 2 }], state: initial.state });
  board.applyGame(historical); assert.equal(board.data.canPlay, false);
  board.onPoint({ detail: { x: 1, y: 1 } }); assert.equal(board.data.pending, null);
  board.applyGame(game()); board.setData({ previewActive: true });
  board.onPoint({ detail: { x: 1, y: 1 } }); assert.equal(board.data.pending, null);
  assert.equal(requests.length, 0);
});

test('Full review sends full scope and page hiding clears its polling timer', async () => {
  const board = page('pages/board'); board.applyGame(game({ moves: [{ color: 'B', x: 2, y: 2 }] }));
  board.setData({ id: 'game-test' }); board._visible = false; actionIndex = 1;
  responses.push({ data: { job_id: 'job-full', status: 'queued' } });
  await board.startReview();
  assert.equal(requests[0].data.scope, 'full');
  assert.equal(storage.get('go-coaching.review-jobs')['game-test'], 'job-full');
  board._visible = true; responses.push({ data: { status: 'running', progress: 1, total: 10 } });
  await board.pollJob();
  assert.ok(board._pollTimer);
  board.onHide();
  assert.equal(board._visible, false);
  assert.equal(board._pollTimer._destroyed, true);
});

test('Completed and cancelled jobs stop polling and release recording controls', async () => {
  const board = page('pages/board'); board.applyGame(game()); board.setData({ id: 'game-test', reviewLoading: true });
  board._visible = true; board._jobId = 'job-one'; board.saveJob('job-one');
  responses.push({ data: { status: 'done', report: { items: [{ turn: 1, title: '数气', loss: null }], coverage: { description: '全部己方着法' } } } });
  await board.pollJob();
  assert.equal(board.data.reviewLoading, false); assert.equal(board._jobId, null);
  assert.equal(board.data.reportItems.length, 1);
  assert.equal(storage.get('go-coaching.review-jobs')['game-test'], undefined);
  board._jobId = 'job-two'; board.saveJob('job-two'); board.setData({ reviewLoading: true, canPlay: false });
  responses.push({ data: { status: 'cancelled' } });
  await board.pollJob();
  assert.equal(board._jobId, null); assert.equal(board.data.canPlay, true);
});

test('Puzzle payload contains only selected coordinates, and server controls answer reveal', async () => {
  const puzzle = page('pages/puzzle');
  puzzle.setData({ id: 'capture-one', puzzle: { size: 9, to_play: 'B' }, board: game().state.board });
  puzzle.onPoint({ detail: { x: 4, y: 5 } });
  responses.push({ data: { guardian_consent: true } }, { data: { correct: false, attempts: 1, message: '再想想', hint: '先数气', solution: null } });
  await puzzle.submit();
  assert.deepEqual(requests[1].data, { x: 4, y: 5 });
  puzzle.showSolution();
  assert.equal(puzzle.data.solutionVisible, false);
  assert.equal(puzzle.data.markers.length, 0);
});

(async () => {
  let passed = 0;
  for (const item of tests) {
    reset();
    try { await item.fn(); passed++; }
    catch (error) { console.error('FAIL:', item.name); console.error(error.stack); process.exitCode = 1; }
  }
  console.log('Mini program checks: ' + passed + '/' + tests.length + ' passed.');
  console.log('Scope: source integrity and mocked page logic; WeChat compilation and real-device testing remain separate.');
})();
