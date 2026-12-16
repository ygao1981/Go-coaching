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
const speech = [], voiceEvents = [];
const voiceState = { supported:true, enabled:false, listening:false, recognitionSupported:true, voices:[{id:'zh',name:'合成测试声音',local:true}], voiceId:'zh', rate:1, context:'', message:'测试声音已就绪' };
const voiceSubscribers = new Set();
const emitVoice = () => { for(const fn of voiceSubscribers)fn({...voiceState}); };
const voice = {
  state:()=>({...voiceState}), subscribe(fn){voiceSubscribers.add(fn);return()=>voiceSubscribers.delete(fn);},
  enable(){voiceState.enabled=true;emitVoice();return true;}, disable(){voiceState.enabled=false;voiceState.listening=false;emitVoice();},
  setContext(key){voiceState.context=key;voiceState.listening=false;voiceEvents.push('context:'+key);emitVoice();},
  stop(){voiceEvents.push('stop');}, speak(text,key){if(!voiceState.enabled||key!==voiceState.context)return false;speech.push({text,key});return true;},
  repeat:()=>false, setVoice(){},setRate(){},refreshVoices:emitVoice,
  startListening(options){voiceState.listening=true;voice.callbacks=options;voiceEvents.push('microphone');return true;},
  stopListening(){voiceState.listening=false;voiceEvents.push('stop-microphone');}
};
function node(extra = {}) {
  let markup = '', text = '';
  const listeners = new Map();
  return {
    tagName: 'BUTTON', disabled: false, isConnected: true, open: false, dataset: {}, value:'', listeners,
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = String(value); text = markup.replace(/<[^>]*>/g, ''); },
    get textContent() { return text; },
    set textContent(value) { text = String(value); markup = text; },
    classList: { add() {}, remove() {} },
    addEventListener(name,callback) {listeners.set(name,callback);}, close() { this.open = false; }, showModal() { this.open = true; },
    ...extra,
  };
}
const document = {
  querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); },
  addEventListener(name, callback) { events.set(name, callback); },
};
const context = vm.createContext({
  document, window: { addEventListener() {}, GoCoachVoice:voice }, location: { hash: '#board/a' },
  localStorage: { getItem() { return ''; }, setItem() {}, removeItem() {} },
  AbortController, URLSearchParams, Date, Math, Map, console,
  setTimeout(callback, delay) { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
  clearTimeout, ResizeObserver: class { observe() {} disconnect() {} },
  confirm: () => true, prompt: () => null,
  FormData:class {constructor(form){this.fields=form.fields||{};}*[Symbol.iterator](){yield* Object.entries(this.fields);}},
});
vm.runInContext(fs.readFileSync(new URL('../web/coordinates.js',import.meta.url),'utf8'),context);
vm.runInContext(withoutBoot, context, { filename: 'web/app.js' });
const S = vm.runInContext('S', context);
assert.equal(S.autoCoach, true, 'New users receive automatic real-time coaching.');
assert.equal(S.deepCoach, true, 'Configured engines enrich new users by default.');
const notices = [], renders = [], navigations = [], downloads = [], checks = [];
{
  const optedOut=vm.createContext({localStorage:{getItem:()=> 'false'}});
  vm.runInContext(source.slice(0,source.indexOf('const Voice ='))+'\nthis.preferences={auto:S.autoCoach,deep:S.deepCoach};',optedOut);
  assert.equal(optedOut.preferences.auto,false);assert.equal(optedOut.preferences.deep,false);
  checks.push('automatic coaching and deep enrichment default on while explicit opt-outs persist');
}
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
    position_key:id+':'+turn, state: { move_number: turn, next_player: turn % 2 ? 'W' : 'B', board: Array.from({length:9},()=>Array(9).fill(null)) }, review: null };
}
function board(id, turn = 3) {
  return { game: game(id, turn), turn, analysis: null, variation: null, job: null, turnRequest: 0, mutating: false,coach:null,coachStage:'question',coachRequest:0,coachBusy:false };
}
function reset(id = 'a', turn = 3) {
  S.page = 'board'; S.routeVersion += 1; S.board = board(id, turn);
  S.autoCoach = false;S.deepCoach=true;S.health={engine:{configured:false,available:false}};S.speechEpoch+=1;
  S.profile={guardian_consent:true};voiceState.enabled=false;voiceState.context=context.liveContext(S.board);voiceState.listening=false;
  notices.length = renders.length = navigations.length = downloads.length = 0;
  speech.length=voiceEvents.length=0;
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


function coach(g,stage='question',extra={}) {
  return {game_id:g.id,position_key:g.position_key,turn:g.state.move_number,child_color:g.player_color,next_player:g.state.next_player,
    event:g.state.move_number===0?'start':g.moves[g.state.move_number-1]?.color===g.player_color?'child_move':'opponent_move',stage,
    headline:'先看棋块',summary:'可核验的局部变化',question:'数一数气',hints:['只有提示阶段才展示的内容'],speech_text:'合成测试讲解',
    candidates:[],facts:[],verified:false,candidate_source:'none',engine_label:'局面证据讲解',warnings:[],...extra};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const clean=value=>JSON.parse(JSON.stringify(value));
function form(kind,fields={}) {const submit=node();return node({tagName:'FORM',dataset:{form:kind},fields,reportValidity:()=>true,querySelector:()=>submit,submit});}
function submit(f){return events.get('submit')({target:{closest:()=>f},preventDefault(){}});}

reset('a',1);
{
  S.autoCoach=true;S.board.game.moves=S.board.game.moves.slice(0,1);
  const saved=game('a',2);saved.moves=saved.moves.slice(0,2);const calls=[];
  context.api=async(path,options)=>{calls.push({path,body:options.body});return path.endsWith('/moves')?saved:coach(saved);};
  await context.changeGame('moves',{color:'W',x:0,y:0,expected_moves:1});
  assert.equal(calls.length,2);assert.equal(calls[0].body.expected_position_key,'a:1');
  assert.equal(calls[1].path,'/games/a/coach');assert.equal(calls[1].body.stage,'question');assert.equal(calls[1].body.deep,false);
  assert.equal(calls[1].body.expected_position_key,'a:2');assert.equal(S.board.coach.event,'opponent_move');assert.equal(S.board.coach.candidates.length,0);
  checks.push('opponent move automatically asks a question without revealing candidate points');
}
reset('a',2);
{
  S.autoCoach=true;S.board.game.moves=S.board.game.moves.slice(0,2);const saved=game('a',3),calls=[];
  context.api=async(path,options)=>{calls.push(path);return path.endsWith('/moves')?saved:coach(saved);};
  await context.changeGame('moves',{color:'B',x:1,y:0,expected_moves:2});
  assert.equal(calls.length,2);assert.equal(S.board.coach.event,'child_move');assert.equal(S.board.coach.child_color,'B');assert.equal(S.board.coach.candidates.length,0);
  checks.push('V2 own move receives feedback, fixed to the child color, without opponent candidate advice');
}
reset('a',1);
{
  S.autoCoach=true;S.board.game.moves=S.board.game.moves.slice(0,1);const saved=game('a',2);saved.moves=saved.moves.slice(0,2);
  const pending=deferred();context.api=async path=>path.endsWith('/moves')?saved:pending.promise;
  const task=context.changeGame('moves',{color:'W',x:0,y:0,expected_moves:1});await tick();assert.equal(S.board.coachBusy,true);
  await events.get('change')({target:{id:'auto-coach',checked:false}});pending.resolve(coach(saved));await task;
  assert.equal(S.autoCoach,false);assert.equal(S.board.coachBusy,false);assert.equal(S.board.coach,null);
  checks.push('turning automatic coaching off invalidates an in-flight reply');
}
reset('a',1);
{
  S.autoCoach=true;S.board.game.moves=S.board.game.moves.slice(0,1);const saved=game('a',2);saved.moves=saved.moves.slice(0,2);const next=game('a',3),pending=deferred();
  context.api=async(path,options)=>path.endsWith('/moves')?(options.body.color==='W'?saved:next):options.body.turn===2?pending.promise:coach(next);
  const task=context.changeGame('moves',{color:'W',x:0,y:0,expected_moves:1});await tick();
  await context.changeGame('moves',{color:'B',x:1,y:0,expected_moves:2});pending.resolve(coach(saved));await task;
  assert.equal(S.board.turn,3);assert.equal(S.board.coachBusy,false);assert.equal(S.board.coach.turn,3);
  checks.push('playing the next own move clears stale loading and keeps only current feedback');
}
reset('a',1);
{
  S.autoCoach=true;S.board.game.moves=S.board.game.moves.slice(0,1);const saved=game('a',2);saved.moves=saved.moves.slice(0,2);
  context.api=async path=>{if(path.endsWith('/moves'))return saved;throw new Error('分析超时');};
  await context.changeGame('moves',{color:'W',x:0,y:0,expected_moves:1});
  assert.equal(S.board.game.moves.length,2);assert.equal(S.board.coachBusy,false);assert.match(notices.at(-1),/棋谱已保存/);
  checks.push('automatic coaching failure retains the saved move and explains partial success');
}

reset('a',2);
{
  voiceState.enabled=true;const old=S.board,pending=deferred();context.api=()=>pending.promise;
  const task=context.requestCoach(old,'question');S.board=board('b',2);S.routeVersion+=1;voice.setContext(context.liveContext(S.board));
  pending.resolve(coach(old.game));await task;assert.equal(S.board.coach,null);assert.equal(speech.length,0);
  checks.push('late live coaching neither displays nor speaks after navigation');
}
{
  const bad=[{position_key:'same-turn-edited-history'},{child_color:'W'},{next_player:'W'},{stage:'hint'},{event:'child_move'},
    {candidates:[{move:{color:'W',x:3,y:3}}]},{candidates:[{move:{color:'B',x:3,y:3}}]}];
  for(const extra of bad){reset('a',2);voiceState.enabled=true;context.api=async()=>coach(S.board.game,'question',extra);
    await assert.rejects(context.coachBoard(S.board,'question'));assert.equal(S.board.coach,null);assert.equal(speech.length,0);}
  reset('a',3);context.api=async()=>coach(S.board.game,'options',{candidates:[{move:{color:'B',x:3,y:3}}]});
  await assert.rejects(context.coachBoard(S.board,'options'),/执棋方/);
  checks.push('position key, stage, event, fixed color, early reveal and wrong-turn candidates are validated');
}
reset('a',2);
{
  S.board.coach=coach(S.board.game);S.board.coachStage='question';assert.doesNotMatch(context.liveCoachHTML(S.board),/只有提示阶段才展示的内容/);
  S.board.coachStage='hint';assert.match(context.liveCoachHTML(S.board),/只有提示阶段才展示的内容/);
  S.board.coachStage='options';S.board.coach=coach(S.board.game,'options',{verified:true,candidate_source:'local',candidates:[{coordinate:'C5',move:{color:'B',x:2,y:4},reason:'局部例子'}]});
  assert.match(context.liveCoachHTML(S.board),/不代表全局最佳着/);S.board.coachStage='question';assert.doesNotMatch(context.liveCoachHTML(S.board),/<strong>C5<\/strong>/);
  checks.push('question hides hints and candidates; a verified root cannot disguise local candidate provenance');
}
reset('a',2);
{
  S.health.engine.configured=true;S.deepCoach=false;voiceState.enabled=true;const calls=[];
  context.api=async(_path,options)=>{calls.push(options.body);return coach(S.board.game,'options',{speech_text:options.body.deep?'引擎最新建议':'不能先播的局部候选',candidate_source:options.body.deep?'katago':'local'});};
  await context.requestCoach(S.board,'options');assert.deepEqual(calls.map(c=>c.deep),[false,true]);assert.deepEqual(speech.map(s=>s.text),['引擎最新建议']);
  checks.push('configured options runs fast then deep with auto-deep off and speaks only the final suggestions');
}
reset('white-child',1);
{
  S.board.game.player_color='W';S.board.game.moves=S.board.game.moves.slice(0,1);voiceState.enabled=true;
  context.api=async()=>coach(S.board.game,'options',{candidates:[{move:{color:'W',x:3,y:3},coordinate:'D6',reason:'白棋局部例子'}]});
  await context.requestCoach(S.board,'options');assert.equal(S.board.coach.child_color,'W');assert.equal(S.board.coach.event,'opponent_move');
  assert.equal(S.board.coach.candidates[0].move.color,'W');assert.match(context.liveCoachHTML(S.board),/始终按孩子执白讲解/);
  checks.push('white-child game keeps explanations and permitted candidates fixed to white');
}
reset('a',2);
{
  S.health.engine.configured=true;voiceState.enabled=true;
  context.api=async(_path,options)=>coach(S.board.game,'question',{speech_text:options.body.deep?'深入补充':'即时问题'});
  await context.requestCoach(S.board,'question');assert.deepEqual(speech.map(s=>s.text),['即时问题']);assert.equal(S.board.coach.speech_text,'深入补充');assert.equal(S.board.deepUpdated,true);
  checks.push('automatic questions speak immediate evidence once, then silently enrich the result');
}
reset('a',2);
{
  voiceState.enabled=true;let count=0;context.api=async()=>{count++;return coach(S.board.game,'options');};
  await context.requestCoach(S.board,'options',true);assert.equal(count,1);assert.equal(speech.length,1);assert.match(notices.at(-1),/没有配置 KataGo/);
  checks.push('unconfigured engines use one local request and explicitly explain the limit');
}
reset('a',2);
{
  voiceState.enabled=true;const pending=deferred();context.api=()=>pending.promise;
  const task=context.requestCoach(S.board,'question');await click(button('voice-stop','停止朗读'));pending.resolve(coach(S.board.game));await task;
  assert.ok(S.board.coach);assert.equal(speech.length,0);assert.equal(voiceState.enabled,true);
  checks.push('Stop suppresses late question speech while keeping the arriving text');
}
reset('a',2);
{
  S.health.engine.configured=true;voiceState.enabled=true;const pending=deferred();
  context.api=async(_path,options)=>options.body.deep?pending.promise:coach(S.board.game,'options');
  const task=context.requestCoach(S.board,'options');await tick();await click(button('voice-stop','停止朗读'));
  pending.resolve(coach(S.board.game,'options',{verified:true,speech_text:'迟到的深入建议'}));await task;
  assert.equal(S.board.coach.speech_text,'迟到的深入建议');assert.equal(speech.length,0);
  checks.push('Stop spans both fast and deep phases of an options request');
}
reset('a',2);
{
  const toggle=button('voice-toggle','开启朗读');nodes.set('[data-action="voice-toggle"]',toggle);
  await click(toggle);assert.equal(voiceState.enabled,true);assert.equal(toggle.textContent,'关闭朗读');
  await click(toggle);assert.equal(voiceState.enabled,false);assert.equal(toggle.textContent,'开启朗读');
  checks.push('voice toggle label survives generic button restoration');
}
reset('a',2);
{
  context.startDictation('move',false);assert.equal(voiceEvents.includes('microphone'),false);
  context.startDictation('move',true);assert.equal(voiceState.listening,true);S.voiceDraft={marker:'pending'};
  document.querySelector('#modal').listeners.get('cancel')();assert.equal(voiceState.listening,false);assert.equal(S.voiceDraft,null);
  checks.push('microphone requires explicit start and Escape aborts listening and discards drafts');
}
reset('coords',0);
{
  S.board.game.moves=[];const calls=[];context.api=async(path,options)=>{calls.push({path,body:options.body});return game('coords',1);};
  await submit(form('coordinate',{coordinate:'D4'}));assert.equal(calls.length,0);assert.match(document.querySelector('#modal-body').innerHTML,/确认黑棋 D4/);
  const key=context.liveContext(S.board);await click(button('play','确认落子',{x:'3',y:'5',color:'B',context:key}));
  assert.equal(calls.length,1);assert.deepEqual(clean(calls[0].body),{color:'B',x:3,y:5,expected_moves:0,expected_position_key:'coords:0'});
  assert.ok(voiceEvents.some(e=>e.startsWith('context:changing:')));
  checks.push('bare coordinates follow the displayed turn and require explicit confirmation before saving');
}
reset('coords',0);
{
  S.board.game.moves=[];const calls=[];context.api=async(path,options)=>{calls.push(options.body);return game('coords',1);};
  await click(button('play','确认落子',{x:'3',y:'5',color:'B',context:'outdated'}));assert.equal(calls.length,0);assert.match(notices.at(-1),/局面已经改变/);
  await click(button('play','确认落子',{x:'pass',y:'pass',color:'B',context:context.liveContext(S.board)}));
  assert.equal(calls.length,1);assert.equal(calls[0].x,null);assert.equal(calls[0].y,null);
  checks.push('stale confirmation cannot play; pass maps to null coordinates');
}
reset('spoken',0);
{
  S.board.game.moves=[];const calls=[];context.api=async(path,options)=>{calls.push(options.body);return game('spoken',1);};
  context.showTranscript('D4','move',S.board,S.routeVersion);assert.equal(calls.length,0);
  document.querySelector('#voice-transcript').value='D4';context.updateTranscriptPreview();assert.equal(document.querySelector('[data-action="voice-confirm"]').disabled,false);
  await context.acceptTranscript();assert.equal(calls.length,1);assert.equal(calls[0].color,'B');assert.equal(calls[0].x,3);assert.equal(calls[0].y,5);
  checks.push('speech transcript is adopted only after explicit confirmation');
}
reset('spoken',0);
{
  S.board.game.moves=[];context.showTranscript('D4'+' '.repeat(79),'move',S.board,S.routeVersion);
  assert.equal(S.voiceDraft,null);assert.match(document.querySelector('#modal-body').innerHTML,/不截断或猜测/);
  context.showTranscript('D4','move',S.board,S.routeVersion);document.querySelector('#voice-transcript').value='D4';S.board=board('other',0);
  await assert.rejects(context.acceptTranscript(),/局面已经改变/);
  checks.push('long spoken commands are not truncated into valid moves and stale transcripts are rejected');
}
reset('a',0);
{
  S.page='home';S.profile={nickname:'合成测试昵称',guardian_consent:false};const calls=[],pending=deferred();
  context.api=async(path,options)=>{calls.push({path,body:options.body});return path==='/profile'?pending.promise:game('created',0);};
  const f=form('live-create',{title:'合成测试棋局',player_color:'W',size:'19',komi:'7.5',rules:'chinese',guardian_consent:'on'});
  const task=context.startLive(f,true);assert.equal(voiceState.enabled,true);assert.equal(speech.length,1);assert.equal(calls[0].body.guardian_consent,true);
  pending.resolve({guardian_consent:true});await task;assert.equal(calls[1].body.mode,'teaching');assert.equal(calls[1].body.player_color,'W');
  assert.equal(Object.hasOwn(calls[1].body,'guardian_consent'),false);assert.equal(S.autoCoach,true);assert.equal(navigations.at(-1),'board/created');
  checks.push('live entry activates audio before awaiting APIs and records explicit guardian consent before the game');
}

const realTrainingRender=context.renderTrainingView;
context.renderTrainingView=()=>{};
function trainingSession(id='t',revision=0,extra={}) {
  const board=Array.from({length:5},()=>Array(5).fill(null));board[2][1]='B';board[2][3]='W';
  return {id,revision,created_at:'2026-12-16T01:00:00Z',topic:'semeai',topic_label:'对杀',level:1,level_label:'基础观察',seed:1,title:'合成局部练习',prompt:'先数气',restriction:'完成指定局部目标',size:5,child_color:'B',to_play:'B',
    protected:{x:1,y:2,color:'B'},target:{x:3,y:2,color:'W'},board,state:{next_player:'B',last_move:null},moves:[],allowed_points:[{x:2,y:2},{x:0,y:2}],status:'active',feedback:null,problem_key:'canonical-fixture',...extra};
}
function setupTraining() {
  reset();S.page='training';const session=trainingSession();S.training={session,recent:[session],topic:'semeai',level:1,pending:false,request:0,showLiberties:false,lesson:0,catalog:{topics:[{id:'semeai',label:'对杀'}],levels:[{value:1,label:'基础观察'}],limits:'有限局部',provenance:'原创'}};
  voiceState.context=context.trainingContext(S.training);return S.training;
}
{
  const race=context.trainingLiberties(trainingSession());assert.equal(race.child.liberties.length,4);assert.equal(race.opponent.liberties.length,4);assert.deepEqual(clean(race.shared),[{x:2,y:2}]);assert.equal(race.childOnly.length,3);
  const linked=trainingSession();linked.board[1][1]='B';const group=context.groupLiberties(linked.board,linked.protected);assert.equal(group.stones.length,2);assert.equal(group.liberties.length,6);
  checks.push('training counts distinct liberties and separates shared points for connected groups');
}
{
  const t=setupTraining(),calls=[];context.api=async(path,options)=>{calls.push({path,body:options.body});return trainingSession('t',1,{moves:[{color:'B',x:2,y:2},{color:'W',x:null,y:null}],feedback:{status:'active',correct:false,message:'再想一想',explanation:'已包含对方应手',opponent_move:{color:'W',x:null,y:null}}});};
  await assert.rejects(context.attemptTraining(1,2),/空点/);await assert.rejects(context.attemptTraining(4,4),/空点/);assert.equal(calls.length,0);
  await context.attemptTraining(2,2);assert.deepEqual(clean(calls[0].body),{x:2,y:2,expected_revision:0});assert.equal(t.session.revision,1);assert.equal(t.session.moves.length,2);assert.equal(t.session.status,'active');assert.equal(context.coordinateText(t.session.feedback.opponent_move,5),'停一手');
  checks.push('training checks allowed empty points, sends revision and accepts the included automatic reply');
}
{
  const t=setupTraining(),calls=[];t.showLiberties=true;t.hypothesis='outside';context.api=async(_path,options)=>{calls.push(options.body);return trainingSession('t',1);};
  await context.resetTraining();assert.equal(calls[0].expected_revision,0);assert.equal(t.showLiberties,false);assert.equal(t.hypothesis,'');assert.equal(t.session.feedback,null);
  checks.push('training reset uses revision and resets the exercise hints and feedback');
}
{
  const t=setupTraining(),pending=deferred();context.api=()=>pending.promise;const task=context.attemptTraining(2,2);
  S.page='board';S.routeVersion+=1;S.training={session:trainingSession('other')};pending.resolve(trainingSession('t',1));await task;
  assert.equal(S.training.session.id,'other');assert.equal(t.session.revision,0);assert.equal(speech.length,0);
  checks.push('late training replies cannot replace a different exercise or speak after navigation');
}
{
  const t=setupTraining();context.api=async()=>trainingSession('t',0);await assert.rejects(context.attemptTraining(2,2),/进度已经改变/);
  assert.equal(t.session.revision,0);assert.equal(t.pending,false);assert.match(t.error,/重新载入/);
  checks.push('training rejects inconsistent revision and exposes a reload recovery');
}
{
  setupTraining();voiceState.enabled=true;const pending=deferred();context.api=()=>pending.promise;
  const task=context.attemptTraining(2,2);await click(button('voice-stop','停止朗读'));pending.resolve(trainingSession('t',1,{feedback:{message:'这一手已完成',explanation:'局部反馈'}}));await task;
  assert.equal(S.training.session.revision,1);assert.equal(speech.length,0);
  checks.push('Stop suppresses late training feedback while the saved exercise continues');
}
{
  setupTraining();context.renderCanvas=()=>{};realTrainingRender();const html=document.querySelector('#content').innerHTML;
  assert.match(html,/training-generate/);assert.match(html,/浅色只标出空点/);assert.match(html,/指定局部目标/);assert.match(html,/training-liberties/);
  assert.doesNotMatch(html,/题库无限|必胜|升到五段/);
  checks.push('training view includes create/reset, local limits and optional counting hints');
}
{
  for(const width of [320,500])for(const size of [5,7,9,13,19]){
    const {pad,cell,radius}=context.boardGeometry(width,size);assert.ok(pad>radius);assert.ok(width-pad+radius<width);
    assert.ok(width-pad*.33-(width-pad+radius)>4,`${size}-line coordinate labels need space`);
    for(const index of [0,Math.floor(size/2),size-1])assert.equal(Math.round(((pad+index*cell)-pad)/cell),index);
  }
  checks.push('5/7/9/13/19 geometry fits edge stones and shares accurate hit-test coordinates');
}
console.log(JSON.stringify({status:'passed',kind:'DOM and geometry mocks only; no rendered browser or audio-service coverage',scenarios:checks.length,checks},null,2));
