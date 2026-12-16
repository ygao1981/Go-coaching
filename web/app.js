const $ = (selector, root = document) => root.querySelector(selector);
const h = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const S = { health: null, profile: null, board: null, puzzle: null, filter: 'all', page: '', routeVersion: 0, jobTimer: null, resizeObserver: null, jobs: new Map(), autoCoach: localStorage.getItem('go-coach-auto-coach') !== 'false', deepCoach: localStorage.getItem('go-coach-deep-coach') !== 'false', positionEpoch: 0, speechEpoch: 0, renderedBoardKey: null, voiceDraft: null, training: null };
const Voice = window.GoCoachVoice || { state:()=>({supported:false,enabled:false,speaking:false,listening:false,recognitionSupported:false,voices:[],voiceId:'',rate:1,message:'当前环境没有可用朗读功能，可继续看文字讲解。',context:''}),subscribe:()=>()=>{},enable:()=>false,disable(){},setContext(){},stop(){},setVoice(){},setRate(){},refreshVoices(){},speak:()=>false,repeat:()=>false,startListening:()=>false,stopListening(){} };
const Coordinates = window.GoCoordinates;
const API = '/api/v1';
const icons = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-8h6v8"/>',
  games: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  practice: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  growth: '<path d="M4 20V4M4 20h16M8 15l4-5 4 2 4-7"/>',
  settings: '<path d="M5 5h14v14H5z"/><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/><circle cx="12" cy="12" r="3"/>'
};
icons.training = icons.practice;
const navItems = [['home','实时'],['games','棋谱'],['training','对杀'],['practice','热身'],['growth','成长'],['settings','设置']];
const modeLabels = {review:'回看复盘', teaching:'陪伴辅导', record:'独立练习记谱'};
const rulesLabels = {chinese:'中国规则（位置重复限制）',japanese:'日本规则',aga:'AGA 规则'};
const rankLabels = {beginner:'刚入门','10k':'10 级左右','5k':'5 级左右','3k':'3 级左右','1k':'1 级左右','1d':'1 段目标','3d':'3 段目标','5d':'5 段目标'};
const moodLabels = {calm:'平静',happy:'开心',frustrated:'有点沮丧',tired:'累了'};
const DEMO_SGF = '(;GM[1]FF[4]CA[UTF-8]SZ[9]KM[7.5]RU[Chinese]PB[教学黑方]PW[教学白方]GN[教学示例：先观察棋块安全];B[cc];W[dc];B[cd];W[dd];B[bc];W[ec];B[ce];W[ed];B[bd];W[de];B[cf];W[ef];B[bf];W[df];B[bg];W[eg])';

async function api(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 90000);
  const token = localStorage.getItem('go-coach-token') || '';
  try {
    const response = await fetch(API + path, {method:options.method || 'GET', signal:controller.signal,
      headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer '+token} : {})},
      ...(options.body === undefined ? {} : {body:JSON.stringify(options.body)})});
    const json = await response.json().catch(() => ({detail:'服务没有返回可读的数据，请检查地址。'}));
    if (!response.ok) {
      const error = new Error(Array.isArray(json.detail) ? json.detail.map(x=>x.msg).join('；') : json.detail || '操作未完成，请重试。');
      error.status = response.status;
      throw error;
    }
    return json;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('等待服务超时。原棋谱已保留，请检查引擎状态后重试。');
    if (error instanceof TypeError) throw new Error('连接不上服务，请确认后端已经启动。');
    throw error;
  } finally { clearTimeout(timer); }
}

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('#toast').classList.remove('visible'), 5500);
}

function dateText(value) {
  return value ? new Date(value).toLocaleDateString('zh-CN',{month:'long',day:'numeric'}) : '';
}

function btn(text, action, data='', style='secondary') {
  return `<button type="button" class="btn ${style}" data-action="${h(action)}" ${data}>${h(text)}</button>`;
}

function header(title, subtitle, actions='') {
  return `<header class="page-head"><div><div class="eyebrow">YI BAN · GO COACH</div><h1>${h(title)}</h1><p class="subtitle">${h(subtitle)}</p></div><div class="row">${actions}</div></header>`;
}

function empty(title, description, action='') {
  return `<div class="empty"><div class="empty-mark">○ ●</div><h3>${h(title)}</h3><p>${h(description)}</p>${action}</div>`;
}

function modal(content) {
  $('#modal-body').innerHTML = content;
  if (!$('#modal').open) $('#modal').showModal();
}

function closeModal() { $('#modal').close(); S.puzzle = null; S.voiceDraft = null; Voice.stopListening(); }
function go(page) { if(location.hash === '#'+page) route(); else location.hash=page; }
function consentNotice() {
  return S.profile?.guardian_consent ? '' : `<div class="note warning row between"><span>第一次使用，请由家长阅读隐私说明并确认后再保存学习记录。</span>${btn('去设置','navigate','data-page="settings"','small secondary')}</div><div class="spacer"></div>`;
}

async function refreshHealth() {
  try {
    S.health = await api('/health',{timeout:8000});
    $('#status-dot').className = 'status-dot online';
    $('#status-text').textContent = S.health.engine.available ? '分析引擎已就绪' : '基础教学可用';
  } catch {
    S.health = null;
    $('#status-dot').className = 'status-dot offline';
    $('#status-text').textContent = '尚未连接服务';
  }
}

async function route() {
  clearTimeout(S.jobTimer);
  S.resizeObserver?.disconnect();
  const version = ++S.routeVersion;
  Voice.setContext('route:'+version);S.voiceDraft=null;
  if($('#modal').open)closeModal();
  const raw = location.hash.slice(1) || 'home';
  const [path, query=''] = raw.split('?');
  const [page, id] = path.split('/');
  S.page = page;
  $('#navigation').innerHTML = navItems.map(([key,label]) => `<a class="nav-item ${(page===key || page==='board' && key==='games') ? 'active':''}" href="#${key}" ${page===key ? 'aria-current="page"':''}><svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg><span>${label}</span></a>`).join('');
  $('#content').innerHTML = '<div class="loading">稍等，我们把棋盘摆好…</div>';
  try {
    if (!S.profile && page !== 'settings') S.profile = await api('/profile');
    const render = {home:renderHome,games:renderGames,training:renderTraining,practice:renderPractice,growth:renderGrowth,settings:renderSettings}[page];
    if (page === 'board' && id) await openBoard(id,new URLSearchParams(query).get('turn'),version);
    else if (render) await render(version);
    else go('home');
  } catch(error) {
    if(version !== S.routeVersion) return;
    $('#content').innerHTML = header('先把连接准备好','棋谱会保存在你自己的服务中。') + `<div class="card">${empty('暂时没有打开',error.message,btn(error.status===401?'填写家庭密钥':'检查设置','navigate','data-page="settings"',''))}</div>`;
  }
}

function artBoard() {
  const stones = [[52,52,0],[79,52,1],[52,79,0],[79,79,1],[25,79,0],[106,79,1],[52,106,0],[79,106,1],[106,106,0],[133,106,1],[133,133,0],[160,133,1]];
  return `<div class="hero-art" aria-hidden="true"><div class="hero-board">${stones.map(([x,y,w])=>`<span class="art-stone ${w?'white':''}" style="left:${x}px;top:${y}px"></span>`).join('')}</div><span class="hero-stamp">落子有声 · 成长有时</span></div>`;
}

function gameRow(game) {
  const result = game.result?.startsWith('B+') ? '黑胜' : game.result?.startsWith('W+') ? '白胜' : game.result==='0'?'和棋':game.status==='finished'?'已结束':'记录中';
  return `<div class="game-row"><div class="game-icon">${game.size}</div><div class="game-details"><h3>${h(game.title)}</h3><p>${h(dateText(game.created_at))} · ${h(modeLabels[game.mode])} · ${game.move_count ?? game.moves?.length ?? 0} 手</p></div><span class="pill ${game.reviewed?'':'gray'}">${game.reviewed?'已复盘':h(result)}</span>${btn('打开','open-game',`data-id="${h(game.id)}"`,'small ghost')}</div>`;
}

async function renderHome(version) {
  const d = await api('/dashboard');
  if(version !== S.routeVersion) return;
  const name = S.profile?.nickname || '小棋手';
  $('#content').innerHTML = header(`${name}，一起听，一起想。`,'录入双方每一步，教练及时讲解；你先思考，再决定。',`<span class="date">${new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})}</span>`) + consentNotice() +
    `<section class="hero live-hero"><div class="hero-copy"><span class="pill">电脑优先 · 实时语音辅导</span><h2>每下一手，<br>都听懂一个为什么。</h2><p>家长录入对手落子，教练马上讲解变化、提出问题。孩子落子后，再听这手的反馈。朗读由你点击开启。</p><div class="row">${btn('开始实时语音辅导','live-modal','','')}${btn('导入棋谱复盘','import-modal','','secondary')}</div><p class="hero-footnote">点击开启朗读不需要麦克风。坐标语音输入可另外选择使用。</p></div>${artBoard()}</section>
    <div class="section-title"><h2>按自己的节奏来</h2><small>先建立信心，再逐步减少辅助</small></div>
    <div class="grid3"><a class="card action-card" href="#training"><span class="step">01</span><h3>先懂对杀，再自己下</h3><p>从外气、公气和手顺开始；你下一手，程序自动应手。</p><span class="arrow">↗</span></a><button class="card action-card" data-action="create-modal"><span class="step">02</span><h3>一起下一盘棋</h3><p>孩子在平板下棋，家长用手机或电脑逐手记谱。</p><span class="arrow">↗</span></button><a class="card action-card" href="#games"><span class="step">03</span><h3>发现一处新问题</h3><p>电脑导出棋谱后导入这里，挑一处重新想想。</p><span class="arrow">↗</span></a></div>
    <div class="grid2"><section><div class="section-title"><h2>最近的棋谱</h2><a class="btn ghost small" href="#games">查看全部 →</a></div><div class="card">${d.recent_games.length?d.recent_games.slice(0,3).map(gameRow).join(''):empty('第一盘，从这里开始','可以导入结束后的棋谱，也可以和家长一起录谱。',btn('导入棋谱','import-modal','','small secondary'))}</div></section>
    <section><div class="section-title"><h2>成长，不只看输赢</h2></div><div class="card"><div class="progress-card"><div class="progress-ring" style="background:conic-gradient(#79956b ${Math.min(100,d.reviewed_games/Math.max(1,d.total_games)*100)}%,#e8edde 0)"><div>${d.reviewed_games}</div></div><div><h3>已经一起复盘 ${d.reviewed_games} 盘</h3><p>能说清“为什么”，比记住“下哪里”更重要。</p></div></div><div class="spacer"></div><div class="note">${d.focus.length?`最近可以关注：${h(d.focus.map(x=>x.name).join('、'))}。`:'先积累几盘棋。我们会从实际棋谱里找问题，不凭连败猜原因。'}</div></div></section></div>`;
}

async function renderGames(version) {
  const {items} = await api('/games');
  if(version !== S.routeVersion) return;
  const filtered = items.filter(g=>S.filter==='all'||g.mode===S.filter);
  $('#content').innerHTML = header('每一盘，留一个发现。','保存自己的棋，慢慢看懂自己的进步。',btn('导入 SGF','import-modal')+btn('＋ 新建棋局','create-modal','','')) + consentNotice() +
    `<div class="filter-tabs">${[['all','全部棋谱'],['review','回看复盘'],['teaching','陪伴辅导'],['record','独立练习记谱']].map(([key,text])=>`<button class="${S.filter===key?'active':''}" data-action="filter" data-filter="${key}">${text}</button>`).join('')}</div>
    <div class="card">${filtered.length?filtered.map(gameRow).join(''):empty('棋谱本还是空的','从电脑导出已结束对局的 SGF 后导入，或从教学示例开始。',btn('打开教学示例','demo','','secondary'))}</div><div class="spacer"></div><div class="note">平板下棋 → 电脑导出 SGF → 网页或小程序导入复盘。需要实时陪伴时，家长也可以在手机或电脑逐手录入双方落子。连接同一个家庭服务时，小程序和网页共用已保存的棋谱。</div>`;
}

function createModal() {
  modal(`<h2>开始一盘棋</h2><p class="subtitle">陪伴时逐手记谱；结束后也可以在电脑导出 SGF，直接导入复盘。</p><div class="spacer"></div><form data-form="create"><div class="field"><label for="game-title">棋局名称</label><input id="game-title" name="title" value="今天的一盘棋" maxlength="100" required></div><div class="form-grid"><div class="field"><label for="game-mode">使用场景</label><select id="game-mode" name="mode"><option value="teaching">陪伴辅导 · 先给思考问题</option><option value="record">独立练习 · 只记谱</option><option value="review">回看复盘 · 手工补录</option></select></div><div class="field"><label for="game-size">棋盘大小</label><select id="game-size" name="size"><option value="19">19 路</option><option value="13">13 路</option><option value="9">9 路</option></select></div><div class="field"><label for="game-color">孩子执什么颜色</label><select id="game-color" name="player_color"><option value="B">黑棋</option><option value="W">白棋</option></select></div><div class="field"><label for="game-komi">贴目（单位：目）</label><input id="game-komi" name="komi" type="number" value="7.5" step="0.5" min="-100" max="100" required></div></div><div class="field"><label for="game-rules">规则</label><select id="game-rules" name="rules"><option value="chinese">中国规则（位置重复限制）</option><option value="japanese">日本规则</option><option value="aga">AGA 规则</option></select><small>请核对棋局的计分设置。3.75 子相当于 7.5 目；不要混用单位。</small></div><div class="note">先陪她稳住节奏，再从棋谱找薄弱处。逐步关闭自动问题、减少提示，让她自己说出应对理由。</div><div class="dialog-actions">${btn('取消','close-modal')}<button class="btn" type="submit">摆好棋盘</button></div></form>`);
}

function importModal() {
  modal(`<h2>导入已结束的棋谱</h2><p class="subtitle">在电脑端导出 SGF 后上传，或粘贴文件内容。支持 UTF-8，原文件会保留。</p><div class="spacer"></div><form data-form="import"><label class="file-label">从电脑选择棋谱文件<input type="file" id="sgf-file" accept=".sgf,text/plain"></label><div class="field"><label for="sgf-text">也可以粘贴 SGF 内容</label><textarea id="sgf-text" name="sgf" class="mono" placeholder="(;GM[1]FF[4]SZ[19]KM[7.5]...)" required maxlength="262144"></textarea></div><div class="field"><label for="import-color">这盘孩子执什么颜色</label><select id="import-color" name="player_color"><option value="B">黑棋</option><option value="W">白棋</option></select></div><div class="dialog-actions">${btn('取消','close-modal')}<button class="btn" type="submit">导入并复盘</button></div></form>`);
}

async function openBoard(id, turn, version) {
  const game = await api(`/games/${encodeURIComponent(id)}${turn!==null?'?turn='+encodeURIComponent(turn):''}`);
  if(version !== S.routeVersion) return;
  const same = S.board?.game.id===id;
  adoptBoard({game,turn:game.state.move_number,analysis:null,variation:null,variationIndex:0,report:game.review,job:S.jobs.get(id)||(same?S.board.job:null),turnRequest:0,mutating:false,coach:null,coachStage:'question',coachBusy:false,coachRequest:0,coordinateDraft:'',answerDraft:'',answerText:''});
  renderBoard();
  if(S.board.job) pollJob(S.board.job);
  if(game.mode==='teaching'&&game.status==='active'&&S.autoCoach)requestCoach(S.board,'question').catch(error=>{if(S.page==='board'&&S.board?.game.id===id&&version===S.routeVersion)toast(error.message);});
}

function analysisHTML(a, game) {
  if (!a) return `<p class="coach-text">先别急着找答案。看一看这块棋的气，再说说你想怎么下。</p><ol class="questions"><li>我的棋安全吗？</li><li>对方这一步，改变了什么？</li><li>如果换一种下法，会怎样？</li></ol>${btn('给我一个思考方向','analyze','data-reveal="false"','full')}`;
  const record = a.engine==='record_only';
  const intent = a.intent;
  return `<span class="pill ${a.verified?'':'warm'}">${h(a.engine_label || a.engine)}</span><div class="spacer"></div><p class="coach-text">${h(a.summary)}</p>${intent?`<div class="intent"><div class="coach-label">这步棋可能在做什么</div>${h(intent.text)}${intent.evidence?`<small>依据：${h(Array.isArray(intent.evidence)?intent.evidence.join('；'):intent.evidence)}</small>`:''}<small>${h(intent.uncertainty || '这是从局面推测的作用，不能确定对手心里想什么。')}</small></div>`:''}
    <ol class="questions">${(a.questions||[]).map(q=>`<li>${h(q)}</li>`).join('')}</ol>
    ${a.observations?.length?`<details><summary class="muted">看局面依据</summary><ul class="evidence">${a.observations.map(x=>`<li>${h(x)}</li>`).join('')}</ul></details>`:''}
    ${a.candidates?.length?`<div class="spacer"></div><div class="coach-label">想好后，比较这几个办法</div>${a.candidates.slice(0,3).map((c,i)=>`<div class="candidate"><span class="candidate-num">${i+1}</span><div><strong>${h(c.coordinate)}</strong><p>${h(c.reason)}</p>${c.pv?.length?btn('看看后续变化','variation',`data-index="${i}"`,'small ghost'):''}</div></div>`).join('')}`:(!record?`<div class="spacer"></div>${btn('我想过了，看看提示','analyze','data-reveal="true"','full secondary')}`:'')}
    ${a.root&&a.verified?`<details class="help-inline"><summary>家长查看引擎评估</summary><p>黑方目差估计 ${Number(a.root.score_lead_black).toFixed(1)} 目；黑方胜率估计 ${(Number(a.root.winrate_black)*100).toFixed(1)}%；搜索 ${h(a.root.visits)} 次。有限搜索估计，不是确定结果。</p></details>`:''}
    ${(a.warnings||[]).length?`<p class="help-inline">${h(a.warnings.join(' '))}</p>`:''}`;
}

function colorName(color) { return color==='B'?'黑棋':'白棋'; }
function coordinateText(move,size) { return move?.x==null?'停一手':'ABCDEFGHJKLMNOPQRST'[move.x]+(size-move.y); }
function liveContext(board) { return board.voiceKey || `${board.game.id}:${board.game.position_key||board.turn}:${S.routeVersion}`; }
function adoptBoard(board) {
  board.voiceKey=`game:${board.game.id}:${board.game.position_key||board.turn}:view:${++S.positionEpoch}`;
  board.coachBusy=false;board.autoAsking=false;
  S.board=board;Voice.setContext(board.voiceKey);S.voiceDraft=null;
}
function stopPositionWork(board=S.board) {
  if(board){board.coachRequest=(board.coachRequest||0)+1;board.coachBusy=false;board.autoAsking=false;}
  Voice.setContext('changing:'+ ++S.positionEpoch);S.voiceDraft=null;
}

function voiceControlsHTML() {
  const v=Voice.state();
  return `<div class="voice-panel"><div class="row between"><div><span class="coach-label">语音教练</span><p id="voice-status" class="voice-status" role="status">${h(v.message)}</p></div>${btn(v.enabled?'关闭朗读':'开启朗读','voice-toggle',v.supported?'':'disabled','small')}</div><div class="row voice-actions">${btn('重听这一手','voice-repeat','','small secondary')}${btn('停止朗读','voice-stop','','small ghost')}</div><details class="voice-settings"><summary>声音、语速与试听</summary><div class="form-grid"><div class="field"><label for="voice-choice">中文声音</label><select id="voice-choice">${v.voices.length?v.voices.map(x=>`<option value="${h(x.id)}" ${x.id===v.voiceId?'selected':''}>${h(x.name)} · ${x.local?'本机声音':'在线声音'}</option>`).join(''):'<option value="">未发现可用中文声音</option>'}</select></div><div class="field"><label for="voice-rate">朗读速度</label><select id="voice-rate">${[[.7,'很慢'],[.85,'稍慢'],[1,'正常'],[1.15,'稍快'],[1.3,'快']].map(([value,label])=>`<option value="${value}" ${Math.abs(value-v.rate)<.01?'selected':''}>${label} · ${value} 倍</option>`).join('')}</select></div></div><div class="row">${btn(v.enabled?'试听声音':'试听并开启朗读','voice-test','','small secondary')}${btn('刷新可用声音','voice-refresh','','small ghost')}</div><p class="help-inline">声音由浏览器和系统提供。标为在线的声音可能联网合成；没有中文声音时保留文字讲解。朗读无需开启麦克风。</p></details></div>`;
}

function refreshVoiceUI() {
  const v=Voice.state(),status=$('#voice-status');
  if(status)status.textContent=v.message;
  const toggle=$('[data-action="voice-toggle"]');if(toggle){toggle.textContent=v.enabled?'关闭朗读':'开启朗读';toggle.disabled=!v.supported;}
  const select=$('#voice-choice');
  if(select){const signature=v.voices.map(x=>x.id).join('|');if(select.dataset.signature!==signature){select.dataset.signature=signature;select.innerHTML=v.voices.length?v.voices.map(x=>`<option value="${h(x.id)}">${h(x.name)} · ${x.local?'本机声音':'在线声音'}</option>`).join(''):'<option value="">未发现可用中文声音</option>';}select.value=v.voiceId;}
  const listening=$('#listening-status');if(listening)listening.textContent=v.listening?'正在听，请说完一句…':v.message;
}

function liveCoachHTML(board) {
  const c=board.coach,g=board.game,stage=board.coachStage||'question';
  const mine=g.state.next_player===g.player_color;
  const event=c?.event;
  const events={start:'先把这一盘准备好',opponent_move:'对手下完了，轮到你想',child_move:'看看你刚才这手的变化'};
  const options=stage==='options'&&c?.stage==='options'?(c.candidates||[]):[];
  return `${voiceControlsHTML()}<div class="live-controls"><label class="check"><input id="auto-coach" type="checkbox" ${S.autoCoach?'checked':''}><span>每录入一手，自动讲解</span></label><label class="check"><input id="deep-coach" type="checkbox" ${S.deepCoach?'checked':''}><span>自动补充深入分析</span></label></div><p class="help-inline">即时讲解先返回；深入分析使用已配置的围棋引擎。候选落点只有点开“比较落点”才显示。</p>
    <div class="coach-stage-head"><span class="pill">${h(events[event]||'跟着这一步，一起想')}</span><span class="pill gray">始终按孩子执${g.player_color==='B'?'黑':'白'}讲解</span></div>
    ${board.coachBusy?'<div class="note live-pending" role="status">正在观察当前这一步…</div>':''}
    ${board.coachError?`<div class="note warning">${h(board.coachError)}</div>`:''}
    ${c?`<h2 class="live-headline">${h(c.headline)}</h2><p class="coach-text">${h(c.summary)}</p>${c.intent?.text?`<div class="intent"><div class="coach-label">${event==='child_move'?'你这手可能产生的作用':event==='opponent_move'?'对手这手可能想做什么':'先看棋盘'}</div><p>${h(c.intent.text)}</p>${c.intent.evidence?.length?`<small>棋盘依据：${h(c.intent.evidence.join('；'))}</small>`:''}${c.intent.uncertainty?`<small>${h(c.intent.uncertainty)}</small>`:''}</div>`:''}${c.question?`<div class="question-card"><span>先回答一个问题</span><p>${h(c.question)}</p></div>`:''}${stage!=='question'&&c.hints?.length?`<div class="hint-list"><span class="coach-label">一点提示</span>${c.hints.map(text=>`<p>${h(text)}</p>`).join('')}</div>`:''}${c.facts?.length?`<details class="help-inline"><summary>把讲解与棋盘对上</summary><ul>${c.facts.map(f=>`<li>${h(f.text)}</li>`).join('')}</ul></details>`:''}`:'<div class="question-card"><span>实时辅导已经准备好</span><p>先核对孩子的颜色，再录入实际棋盘上的每一步。教练会区分对手的意图和孩子的落子反馈。</p></div>'}
    <div class="stage-buttons" role="group" aria-label="逐步提示"><button class="btn ${stage==='question'?'':'secondary'}" data-action="coach" data-stage="question">先想一想</button><button class="btn ${stage==='hint'?'':'secondary'}" data-action="coach" data-stage="hint">给一点提示</button><button class="btn ${stage==='options'?'':'secondary'}" data-action="coach" data-stage="options">比较落点</button></div>
    ${event==='child_move'?'<p class="help-inline">这手已经落下。现在只解释变化，等对手下完后再比较孩子的应对落点。</p>':''}
    ${options.length&&mine?`<div class="candidate-list">${options.map((candidate,i)=>`<div class="candidate"><span class="candidate-num">${i+1}</span><div><strong>${h(candidate.coordinate)}</strong><p>${h(candidate.reason)}</p>${candidate.pv?.length?btn('演示后续变化','live-variation',`data-index="${i}"`,'small ghost'):''}</div></div>`).join('')}</div>`:''}
    ${c&&stage==='options'&&!options.length&&mine?'<p class="help-inline">这次没有可核验的孩子候选落点。可以先按问题试着推演，或按需深入分析。</p>':''}
    <div class="row coach-bottom-actions">${btn('深入分析这一手','coach-deep',`data-stage="${h(stage)}"`,'small secondary')}${c?.lesson?btn('去对杀课堂练一练','navigate','data-page="training"','small ghost'):''}</div>
    ${c?.engine_label?`<span class="pill ${c.verified?'':'warm'}">${h(c.engine_label)}</span>`:''}${c?.engine_guidance?`<div class="note">${h(c.engine_guidance)}</div>`:''}${options.length&&c?.candidate_source!=='katago'?'<p class="help-inline">这些是通过当前规则校验的局部试摆例子，尚未证明能赢得对杀，也不代表全局最佳着。</p>':''}${board.deepUpdated?'<p class="help-inline">深入结果已更新。可点击“重听这一手”朗读新讲解。</p>':''}
    <form data-form="coach-answer" class="answer-form"><label for="coach-answer">我想先这样下，因为……</label><textarea id="coach-answer" name="answer" maxlength="500" placeholder="可以打字，也可以点击“说出我的想法”。不需要先答完才能看提示。">${h(board.answerDraft||'')}</textarea><div class="row"><button class="btn secondary small" type="submit">记下想法，看看一点提示</button>${btn('说出我的想法','dictate-answer',Voice.state().recognitionSupported?'':'disabled','small ghost')}</div></form>${board.answerText?`<div class="note answer-note">你的想法：${h(board.answerText)}<br><small>先保留这个想法，再用落子后的实际变化核对；这里不会仅凭一句回答判定对错。</small></div>`:''}
    ${c?.root&&c.verified?`<details class="help-inline"><summary>家长看引擎评估</summary><p>固定黑方视角：目差估计 ${Number(c.root.score_lead_black).toFixed(1)} 目，胜率估计 ${(Number(c.root.winrate_black)*100).toFixed(1)}%，搜索 ${h(c.root.visits)} 次。属于有限搜索估计。</p></details>`:''}
    ${c?.warnings?.length?`<p class="help-inline">${h(c.warnings.join(' '))}</p>`:''}`;
}

function recordingHTML(board) {
  const g=board.game,next=g.state.next_player,child=next===g.player_color;
  const last=g.state.last_move;
  return `<div class="turn-banner"><div><span>孩子的颜色</span><strong><i class="stone-dot ${g.player_color==='W'?'white':''}"></i>${colorName(g.player_color)}</strong></div><div class="next-input"><span>现在录入</span><strong>${child?'孩子':'对手'} · ${colorName(next)}</strong></div></div><div class="last-move">${last?`上一手：${last.color===g.player_color?'孩子':'对手'}${colorName(last.color)}，${coordinateText(last,g.size)}`:'还没有落子，请先录入实际棋盘上的第一手。'}</div>
    <div class="record-entry"><form data-form="coordinate"><label for="coordinate-input">用坐标快速录入</label><div class="coordinate-row"><input id="coordinate-input" name="coordinate" value="${h(board.coordinateDraft||'')}" maxlength="80" autocomplete="off" placeholder="例如：D4，或第4行第3列" required><button type="submit" class="btn">核对落点</button></div></form><div class="row">${btn('说出这一手','dictate-move',Voice.state().recognitionSupported?'':'disabled','small secondary')}<small>也可以直接点棋盘，确认后录入。</small></div><details class="help-inline"><summary>坐标怎么读 · 语音输入说明</summary><p>直接输入 D4 会使用上方“现在录入”的颜色，也可明确输入“黑D4”或“白Q16”。字母坐标跳过 I 列，数字从下往上数；B4 表示 B 列 4 行。“第 4 行第 3 列”从上、从左数。明确输入的颜色必须与当前轮次一致，不确定的说法不会自动猜测。</p><p>语音输入需主动点击，并可能使用浏览器的在线识别服务。识别结果先显示，由你核对后才落子。本应用不录制或保存音频。</p>${Voice.state().recognitionSupported?'':'<p>当前浏览器没有可用的语音输入，可继续键入坐标或点棋盘。</p>'}</details></div>`;
}

function liveModal() {
  modal(`<h2>开始实时语音辅导</h2><p class="subtitle">先核对孩子的颜色。双方每下一手，家长用棋盘、坐标或语音记录同一手。</p><div class="spacer"></div><form data-form="live-create"><div class="field"><label for="live-title">这盘棋的名字</label><input id="live-title" name="title" value="今天的实时辅导" maxlength="100" required></div><div class="form-grid"><div class="field"><label for="live-color">孩子执什么颜色</label><select id="live-color" name="player_color"><option value="B">孩子执黑 · 黑先</option><option value="W">孩子执白 · 先录入对手黑棋</option></select></div><div class="field"><label for="live-size">棋盘大小</label><select id="live-size" name="size"><option value="19">19 路</option><option value="13">13 路</option><option value="9">9 路</option></select></div></div><details><summary class="muted">贴目与规则</summary><div class="form-grid"><div class="field"><label for="live-komi">贴目（目）</label><input id="live-komi" name="komi" type="number" value="7.5" min="-100" max="100" step="0.5" required></div><div class="field"><label for="live-rules">规则</label><select id="live-rules" name="rules"><option value="chinese">中国规则（位置重复限制）</option><option value="japanese">日本规则</option><option value="aga">AGA 规则</option></select></div></div></details>${S.profile?.guardian_consent?'':`<label class="check"><input name="guardian_consent" type="checkbox" required><span>我是家长，同意在自有服务保存昵称、棋谱与学习记录。朗读由浏览器系统声音提供；语音输入另行点击启用。<a href="#settings">查看完整说明</a></span></label>`}<div class="note">程序先讲变化、提一个问题；需要时可以直接点“一点提示”或“比较落点”。点击开启朗读不需要麦克风权限。</div><div class="dialog-actions">${btn('先看文字开始','live-start-text','','secondary')}<button class="btn" type="submit">开启朗读并开始</button></div></form>`);
}

async function startLive(form,withVoice) {
  if(!form||form.dataset.pending==='true')return;
  if(typeof form.reportValidity==='function'&&!form.reportValidity())return;
  const data=Object.fromEntries(new FormData(form)),version=S.routeVersion;
  if(!S.profile?.guardian_consent&&!data.guardian_consent)throw new Error('请由家长阅读说明并勾选同意，再保存学习记录。');
  form.dataset.pending='true';
  ++S.speechEpoch;
  // This runs before the first await, inside the user's click/submit gesture.
  if(withVoice){Voice.enable();Voice.speak('你好，我们一起看懂每一步。先核对孩子的颜色，再录入棋盘上的落子。',Voice.state().context);}
  else Voice.disable();
  S.autoCoach=true;localStorage.setItem('go-coach-auto-coach','true');
  try {
    if(!S.profile?.guardian_consent){
      const p=S.profile||{};
      S.profile=await api('/profile',{method:'PUT',body:{nickname:p.nickname||'小棋手',rank:p.rank||'3k',daily_minutes:p.daily_minutes||15,goal:p.goal||'稳住节奏，学会自己想棋',guardian_consent:true}});
    }
    const game=await api('/games',{method:'POST',body:{title:data.title,player_color:data.player_color,size:Number(data.size),komi:Number(data.komi),rules:data.rules,mode:'teaching'}});
    if(version===S.routeVersion){closeModal();go('board/'+game.id);}
    else toast('实时辅导棋局已经创建，可以在棋谱页打开。');
  } finally {form.dataset.pending='false';}
}

function currentVoiceContext() {
  if(S.page==='board'&&S.board)return liveContext(S.board);
  if(S.page==='training'&&S.training)return trainingContext(S.training);
  return 'route:'+S.routeVersion;
}

function speakCurrent() {
  const context=currentVoiceContext();Voice.setContext(context);
  if(S.page==='board'&&S.board){
    if(S.board.variation){toast('先返回实际记录，再听这一手的讲解。');return;}
    if(S.board.coach?.speech_text){Voice.speak(S.board.coach.speech_text,context);return;}
    toast('先获取当前这一步的讲解，再点击重听。');return;
  }
  if(S.page==='training'&&S.training?.session){
    const s=S.training.session;
    Voice.speak([s.feedback?.message,s.feedback?.explanation].filter(Boolean).join('。')||s.prompt,context);return;
  }
  Voice.repeat(context);
}

async function coachBoard(board,stage,deep=false,speak=true,speechEpoch=S.speechEpoch) {
  if(S.page!=='board'||S.board!==board)return null;
  if(board.mutating)throw new Error('这一手正在保存，请稍等。');
  if(board.variation)throw new Error('先返回实际记录，再听这一手的讲解。');
  if(!['question','hint','options'].includes(stage))throw new Error('请选择一个提示层次。');
  const version=S.routeVersion,id=board.game.id,turn=board.turn,key=board.game.position_key;
  const request=(board.coachRequest||0)+1;board.coachRequest=request;board.coachStage=stage;board.coachBusy=true;board.coachError='';
  Voice.setContext(liveContext(board));if(speak)Voice.stop();renderBoard();
  try {
    const result=await api(`/games/${id}/coach`,{method:'POST',body:{turn,stage,deep,...(key?{expected_position_key:key}:{})}});
    if(S.page!=='board'||S.board!==board||version!==S.routeVersion||board.turn!==turn||board.coachRequest!==request||board.mutating)return null;
    const expectedEvent=turn===0?'start':board.game.moves[turn-1]?.color===board.game.player_color?'child_move':'opponent_move';
    if(result.game_id!==id||result.turn!==turn||result.stage!==stage||result.event!==expectedEvent||result.child_color!==board.game.player_color||result.next_player!==board.game.state.next_player||(key&&result.position_key!==key))throw new Error('讲解对应的局面已改变，请刷新棋谱后再继续。');
    const candidates=result.candidates||[];
    if(candidates.some(c=>c.move?.color!==board.game.player_color)||(result.next_player!==board.game.player_color&&candidates.length))throw new Error('讲解中的执棋方与孩子的颜色不一致，本次建议未显示。');
    if(stage!=='options'&&candidates.length)throw new Error('这次返回提前包含候选落点，已停止显示，请重新获取思考问题。');
    board.coach=result;board.coachBusy=false;board.deepUpdated=deep&&!speak;
    renderBoard();
    if(speak&&speechEpoch===S.speechEpoch&&Voice.state().enabled&&result.speech_text)Voice.speak(result.speech_text,liveContext(board));
    return {result,request};
  } catch(error) {
    if(S.page==='board'&&S.board===board&&version===S.routeVersion&&board.coachRequest===request){board.coachError=error.message;board.coachBusy=false;renderBoard();throw error;}
    return null;
  } finally {
    if(board.coachRequest===request)board.coachBusy=false;
  }
}

async function requestCoach(board,stage='question',explicitDeep=false) {
  const deferSpeech=explicitDeep||stage==='options',speechEpoch=S.speechEpoch;
  Voice.stop();
  const immediate=await coachBoard(board,stage,false,!deferSpeech,speechEpoch);
  if(!immediate||S.board!==board||S.page!=='board'||board.coachRequest!==immediate.request)return;
  if(!S.health&&(explicitDeep||stage==='options'||S.deepCoach))await refreshHealth();
  if(S.board!==board||S.page!=='board'||board.coachRequest!==immediate.request)return;
  if(S.health?.engine?.configured&&(explicitDeep||stage==='options'||S.deepCoach))await coachBoard(board,stage,true,deferSpeech,speechEpoch);
  else{
    if(deferSpeech&&speechEpoch===S.speechEpoch&&Voice.state().enabled&&immediate.result.speech_text)Voice.speak(immediate.result.speech_text,liveContext(board));
    if(explicitDeep&&!S.health?.engine?.configured)toast('当前还没有配置 KataGo，已给出即时局面讲解。配置引擎后可补充深入搜索。');
  }
}

function confirmMove(move,source='棋盘') {
  const b=S.board,g=b.game;
  if(b.mutating||g.status!=='active'||b.turn!==g.moves.length||b.variation)throw new Error('请先回到当前正在记录的局面。');
  if(move.color!==g.state.next_player)throw new Error('录入颜色与当前轮次不一致，请先核对上一手。');
  if(move.x!==null&&g.state.board[move.y]?.[move.x])throw new Error('这里已经有棋子，请重新核对落点。');
  modal(`<h2>确认${colorName(move.color)} ${coordinateText(move,g.size)}？</h2><p class="subtitle">来源：${h(source)}。现在录入的是${move.color===g.player_color?'孩子':'对手'}这一手。</p><p class="confirm-coordinate">${move.x===null?'停一手':`从上数第 ${move.y+1} 行，从左数第 ${move.x+1} 列`}</p><div class="dialog-actions">${btn('再核对一下','close-modal')}${btn('确认落子','play',`data-x="${move.x===null?'pass':move.x}" data-y="${move.y===null?'pass':move.y}" data-color="${move.color}" data-context="${h(liveContext(b))}"`,'')}</div>`);
}

function startDictation(kind,acknowledged=false) {
  const b=S.board;
  if(S.page!=='board'||!b||b.mutating)return;
  if(!Voice.state().recognitionSupported){toast('当前浏览器没有可用语音输入，请键入坐标或直接点棋盘。');return;}
  if(!acknowledged){modal(`<h2>${kind==='move'?'用语音录入这一手':'说出你的想法'}</h2><p class="subtitle">点击开始后才申请麦克风。浏览器可能将声音发送给在线识别服务。本应用不录制或保存音频。</p><div class="spacer"></div><div class="note">${kind==='move'?'请说“黑D4”“白Q16”，或者“第4行第3列”。识别后还会请你核对，绝不会自动落子。':'说完一个想法就好。识别文字会先给你确认；程序不会仅凭一句回答判定你答对了。'}</div><div class="dialog-actions">${btn('改用文字','close-modal')}${btn('开始听这一句','dictate-start',`data-kind="${kind}"`,'')}</div>`);return;}
  const context=liveContext(b),version=S.routeVersion;++S.speechEpoch;Voice.setContext(context);
  modal(`<h2>${kind==='move'?'请说出颜色和坐标':'请说出你的想法'}</h2><p id="listening-status" class="subtitle" role="status">正在准备麦克风…</p><div class="spacer"></div><div class="note">${kind==='move'?`当前该录入${b.game.state.next_player===b.game.player_color?'孩子':'对手'}的${colorName(b.game.state.next_player)}。例如“${b.game.state.next_player==='B'?'黑':'白'}D4”。`:'先说出自己的理由，再用棋盘上的变化核对。'}</div><div class="dialog-actions">${btn('停止并返回','close-modal')}</div>`);
  Voice.startListening({context,onText:text=>{if(S.page==='board'&&S.board===b&&S.routeVersion===version&&liveContext(b)===context)showTranscript(text,kind,b,version);},onError:message=>{if(S.page==='board'&&S.board===b&&S.routeVersion===version){const status=$('#listening-status');if(status)status.textContent=message;toast(message);}}});
}

function showTranscript(text,kind,board,version) {
  if(typeof text!=='string'||text.length>(kind==='move'?80:500)){
    S.voiceDraft=null;modal(`<h2>这句话太长，请重新说一次</h2><p class="subtitle">${kind==='move'?'一次只说一个坐标，例如 D4。不截断或猜测识别结果。':'一次保留不超过 500 字的想法，也可以改用文字。'}</p><div class="dialog-actions">${btn('改用文字','close-modal')}${btn('重新听一句','dictate-start',`data-kind="${h(kind)}"`,'')}</div>`);return;
  }
  S.voiceDraft={kind,board,version,context:liveContext(board)};
  modal(`<h2>${kind==='move'?'核对识别出的这一手':'这是你的想法吗？'}</h2><p class="subtitle">可以修改文字。只有点击确认才会采用这次识别结果。</p><div class="spacer"></div><div class="field"><label for="voice-transcript">识别结果</label><textarea id="voice-transcript" maxlength="${kind==='move'?80:500}">${h(text)}</textarea></div><div id="transcript-preview" class="note"></div><div class="dialog-actions">${btn('不用这次结果','close-modal')}${btn(kind==='move'?'确认录入这一手':'记下想法，看看提示','voice-confirm','','')}</div>`);
  updateTranscriptPreview();
}

function updateTranscriptPreview() {
  const draft=S.voiceDraft,preview=$('#transcript-preview'),input=$('#voice-transcript'),button=$('[data-action="voice-confirm"]');
  if(!draft||!preview||!input||!button)return;
  try {
    if(S.board!==draft.board||S.routeVersion!==draft.version||liveContext(draft.board)!==draft.context)throw new Error('局面已经改变，请重新录入。');
    if(draft.kind==='move'){
      const parsed=Coordinates.parse(input.value,{size:draft.board.game.size,expectedColor:draft.board.game.state.next_player});
      preview.textContent=`将记录：${parsed.label}${parsed.row?`；从上数第 ${parsed.row} 行，从左数第 ${parsed.column} 列`:''}。请与实际棋盘核对。`;
    }else{if(!input.value.trim())throw new Error('请先说出或输入一个想法。');preview.textContent='确认后先保留你的想法，再用一点提示核对。';}
    button.disabled=false;
  }catch(error){preview.textContent=error.message;button.disabled=true;}
}

async function acceptTranscript() {
  const draft=S.voiceDraft,text=$('#voice-transcript')?.value?.trim()||'';
  if(!draft||S.page!=='board'||S.board!==draft.board||S.routeVersion!==draft.version||liveContext(draft.board)!==draft.context)throw new Error('局面已经改变，请重新录入。');
  if(draft.kind==='move'){
    const b=draft.board;
    if(b.mutating||b.variation||b.turn!==b.game.moves.length||b.game.status!=='active')throw new Error('请先回到当前正在记录的局面。');
    const {move}=Coordinates.parse(text,{size:b.game.size,expectedColor:b.game.state.next_player});
    closeModal();await changeGame('moves',{...move,expected_moves:b.game.moves.length});
  }else{
    if(!text||text.length>500)throw new Error('请填写不超过 500 字的想法。');
    const b=draft.board;b.answerDraft=text;b.answerText=text;
    closeModal();await requestCoach(b,'hint');
  }
}

function reportHTML(report) {
  if (!report) return `<p class="muted" style="font-size:12px">先从自己的着法中抽样复盘。一次只挑三处看，不用把每手都讲完。</p><div class="spacer"></div>${btn('开始本局复盘','review','','full secondary')}`;
  return `<p class="muted" style="font-size:12px">${h(report.summary)}</p>${(report.items||[]).slice(0,3).map(item=>`<div class="key-move"><div class="row between"><h3>${h(item.title)}</h3>${item.loss!==null?`<span class="pill warm">估计失分 ${Number(item.loss).toFixed(1)} 目</span>`:'<span class="pill gray">局部观察</span>'}</div><p>${h(item.detail)}</p><div class="row">${btn('回到落子前','jump',`data-turn="${Math.max(0,item.turn-1)}"`,'small ghost')}${btn('加入错题','save-practice',`data-turn="${Math.max(0,item.turn-1)}"`,'small ghost')}</div></div>`).join('')}<p class="help-inline">${h(report.coverage?.description || '')}</p>${(report.warnings||[]).map(w=>`<p class="help-inline">${h(w)}</p>`).join('')}${report.items?.length>3?`<details class="help-inline"><summary>查看其余 ${report.items.length-3} 处</summary>${report.items.slice(3).map(item=>`<div class="row between"><span>第 ${item.turn} 手 · ${h(item.coordinate)}</span>${btn('查看','jump',`data-turn="${Math.max(0,item.turn-1)}"`,'small ghost')}</div>`).join('')}</details>`:''}<div class="spacer"></div>${btn('重新选择复盘范围','review','','full secondary')}`;
}

function jobHTML(job) {
  const stopping = job.status === 'cancelling' || job.cancel_requested;
  return `<div class="note">${stopping?'正在停止复盘，当前局面完成后结束。':`正在整理复盘，${job.progress||0}/${job.total||'?'} 处已完成。可以先看其他棋谱。`}</div><div class="spacer"></div>${stopping?'':btn('停止这次复盘','cancel-review','','small secondary')}`;
}

function renderBoard() {
  const b=S.board;
  if(!b||S.page!=='board')return;
  const sameForm=S.renderedBoardKey===liveContext(b);
  const focused=sameForm?document.activeElement?.id:null;
  const focusedPosition=focused?document.activeElement?.selectionStart:null;
  if(sameForm){const coordinate=$('#coordinate-input'),answer=$('#coach-answer');if(coordinate)b.coordinateDraft=coordinate.value||'';if(answer)b.answerDraft=answer.value||'';}
  const g=b.game,active=g.status==='active',tail=b.turn===g.moves.length,record=g.mode==='record'&&active,live=g.mode==='teaching',preview=b.variation;
  const state=preview?preview.states[b.variationIndex]:g.state;
  const candidates=preview?[]:live?(b.coachStage==='options'&&b.coach?.stage==='options'?(b.coach.candidates||[]):[]):(b.analysis?.candidates||[]);
  const facts=preview?[]:(b.coach?.facts||[]).flatMap(f=>(f.points||[]).map(p=>({...p,kind:f.kind}))).slice(0,30);
  $('#content').innerHTML=header(g.title,`${g.size} 路 · ${modeLabels[g.mode]} · 孩子始终执${g.player_color==='B'?'黑':'白'}`,`<a class="btn ghost small" href="#games">← 棋谱</a>${btn('导出棋谱','export-sgf','','small secondary')}`)+
    `<div class="board-layout ${live?'live-board-layout':''}"><section class="board-panel">${active&&tail&&!preview?recordingHTML(b):`<div class="turn-banner"><div><span>孩子执棋</span><strong>${colorName(g.player_color)}</strong></div><div><span>${preview?'正在演示':'正在回看'}</span><strong>${preview?'变化图':`第 ${b.turn} 手`}</strong></div></div>`}
    <div class="row between board-rule-line"><span class="pill ${record?'gray':''}">${preview?'变化预览':`下一手：${state.next_player===g.player_color?'孩子':'对手'}${colorName(state.next_player)}`}</span><small>${active?'记录中':'已结束'} · ${h(rulesLabels[g.rules])}</small></div>
    <div class="board-wrap"><canvas id="board" role="img" aria-label="${g.size}路围棋棋盘，第${b.turn}手。点击交叉点录入落子，也可用坐标输入。"></canvas></div><div class="board-meta"><span>黑提子 ${state.captures?.B||0} · 白提子 ${state.captures?.W||0}</span><span>贴 ${h(g.komi)} 目</span></div>
    ${preview?`<div class="note">${h(preview.notice)}</div><div class="board-toolbar">${btn('上一步变化','pv-step','data-delta="-1"','small secondary')}<span class="move-position">变化 ${b.variationIndex}/${preview.states.length-1}</span>${btn('下一步变化','pv-step','data-delta="1"','small secondary')}</div>${btn('返回实际记录','end-variation','','full secondary')}`:`<input class="range" type="range" id="turn-slider" aria-label="跳转棋谱手数" min="0" max="${g.moves.length}" value="${b.turn}"><div class="board-toolbar"><div class="nav-buttons">${btn('«','jump','data-turn="0"','small secondary')}${btn('‹','jump',`data-turn="${Math.max(0,b.turn-1)}"`,'small secondary')}</div><span class="move-position">第 ${b.turn} / ${g.moves.length} 手</span><div class="nav-buttons">${btn('›','jump',`data-turn="${Math.min(g.moves.length,b.turn+1)}"`,'small secondary')}${btn('»','jump',`data-turn="${g.moves.length}"`,'small secondary')}</div></div>
    <div class="row">${active&&tail?btn('停一手','pass','','small secondary')+btn('撤销末手','undo','','small secondary')+btn('结束这盘棋','finish-modal','','small secondary'):''}${!record?btn('从这里试下','fork','','small secondary')+btn('加入错题本','save-practice',`data-turn="${b.turn}"`,'small ghost'):''}${active&&tail&&live?btn('请引擎走一步','ai-move','','small ghost'):''}</div>`}
    <p class="help-inline">${preview?'这是预计或试摆的变化，实际对手不一定这样应。':active&&tail?'先在实际棋盘落子，再把同一手记录到这里。系统不会自动读取其他软件的棋盘。':'正在回看棋谱。可以从这里另开试下盘，保留原棋谱。'}</p>${g.warnings?.length?`<div class="note warning">${h(g.warnings.join(' '))}</div>`:''}</section>
    <aside class="stack"><section class="card live-coach"><div class="coach-header"><h2>${record?'先独立完成这一盘':live?'实时语音教练':'一起复盘这一手'}</h2><span class="pill gray">${h(rankLabels[S.profile?.rank]||'逐步思考')}</span></div>${record?`<p class="coach-text">这里先帮你记住棋谱。等这盘结束，再一起找新发现。</p><ol class="questions"><li>先检查自己棋块的安全。</li><li>给自己几秒钟，再决定。</li><li>每一步认真想，不必急着追回等级。</li></ol>`:live?liveCoachHTML(b):analysisHTML(b.analysis,g)}</section>
    ${record?'':`<details class="card review-fold" ${live?'':'open'}><summary>赛后复盘 · 找到反复出现的薄弱处</summary><div class="spacer"></div><div id="review-content">${b.job?jobHTML(b.job):reportHTML(b.report)}</div></details>`}
    <section class="note">${live?'先听懂变化，再说出一个理由。需要时就看提示；熟悉以后，可以关闭自动讲解或朗读，逐步独立。':S.health?.engine.available?'已连接围棋分析引擎，结果仍为有限搜索估计。':'基础教学只解释可核验的局部现象。接通引擎后可补充搜索与候选评估。'}</section></aside></div>`;
  S.renderedBoardKey=liveContext(b);
  renderCanvas($('#board'),g.size,state.board,state.last_move,candidates,(x,y)=>boardClick(x,y),[],{facts});
  if(focused&&['coordinate-input','coach-answer'].includes(focused)){const input=$('#'+focused);if(input){input.focus();if(typeof focusedPosition==='number')input.setSelectionRange(focusedPosition,focusedPosition);}}
  refreshVoiceUI();
}

function boardGeometry(width,size) {
  const pad=width*(size<=5?.16:size<=7?.13:size<=9?.10:size<=13?.08:.065);
  const cell=(width-2*pad)/(size-1);
  return {pad,cell,radius:cell*.46};
}

function renderCanvas(canvas,size,board,lastMove,candidates,onPoint,solutions=[],annotations={}) {
  function draw() {
    const width = canvas.getBoundingClientRect().width || 500;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(width*dpr);
    canvas.height = Math.round(width*dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr,dpr);
    const {pad,cell,radius}=boardGeometry(width,size);
    canvas.dataset.pad=String(pad);canvas.dataset.cell=String(cell);canvas.dataset.size=String(size);
    ctx.fillStyle='#e4c695'; ctx.fillRect(0,0,width,width);
    const gradient=ctx.createLinearGradient(0,0,width,width);gradient.addColorStop(0,'#fff2cb35');gradient.addColorStop(1,'#af7d3018');ctx.fillStyle=gradient;ctx.fillRect(0,0,width,width);
    if(annotations.allowedPoints){ctx.fillStyle='#f7f5d943';for(const p of annotations.allowedPoints)ctx.fillRect(pad+p.x*cell-cell*.48,pad+p.y*cell-cell*.48,cell*.96,cell*.96);}
    ctx.strokeStyle='#685a3eaa';ctx.lineWidth=.65;
    for(let i=0;i<size;i++){const p=pad+i*cell;ctx.beginPath();ctx.moveTo(pad,p);ctx.lineTo(width-pad,p);ctx.moveTo(p,pad);ctx.lineTo(p,width-pad);ctx.stroke();}
    const stars = size===19?[3,9,15]:size===13?[3,6,9]:size===9?[2,4,6]:[Math.floor(size/2)];
    for(const x of stars)for(const y of stars){if(size===9&&((x===4)!==(y===4)))continue;ctx.beginPath();ctx.arc(pad+x*cell,pad+y*cell,Math.max(2,cell*.075),0,Math.PI*2);ctx.fillStyle='#5e5139';ctx.fill();}
    ctx.font=`${Math.max(9,Math.min(12,width*.023))}px sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#79664a';
    for(let i=0;i<size;i++){ctx.fillText('ABCDEFGHJKLMNOPQRST'[i],pad+i*cell,width-pad*.33);ctx.fillText(String(size-i),pad*.3,pad+i*cell);}
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const color=board?.[y]?.[x];if(!color)continue;
      const cx=pad+x*cell,cy=pad+y*cell;
      ctx.save();ctx.shadowColor='#5b472e50';ctx.shadowOffsetX=cell*.05;ctx.shadowOffsetY=cell*.07;ctx.shadowBlur=cell*.08;
      const g=ctx.createRadialGradient(cx-radius*.3,cy-radius*.35,radius*.05,cx,cy,radius);
      g.addColorStop(0,color==='B'?'#62645d':'#fffef7');g.addColorStop(1,color==='B'?'#1f241f':'#deded0');ctx.fillStyle=g;ctx.beginPath();ctx.arc(cx,cy,radius,0,Math.PI*2);ctx.fill();ctx.restore();
      if(lastMove?.x===x&&lastMove?.y===y){ctx.strokeStyle=color==='B'?'#e8d3a4':'#8b6b3d';ctx.lineWidth=1.5;ctx.strokeRect(cx-cell*.12,cy-cell*.12,cell*.24,cell*.24);}
    }
    candidates.slice(0,3).forEach((c,i)=>{const m=c.move;if(m?.x==null||board?.[m.y]?.[m.x])return;const cx=pad+m.x*cell,cy=pad+m.y*cell;ctx.beginPath();ctx.arc(cx,cy,cell*.32,0,Math.PI*2);ctx.fillStyle='#557a50e6';ctx.fill();ctx.fillStyle='#fffdf4';ctx.font=`${Math.max(10,cell*.4)}px sans-serif`;ctx.fillText(String(i+1),cx,cy+.5);});
    for(const p of annotations.facts||[]){if(p.x<0||p.y<0||p.x>=size||p.y>=size)continue;ctx.strokeStyle=p.kind==='atari'?'#c4682b':'#6d8d6d';ctx.lineWidth=1.7;ctx.beginPath();ctx.arc(pad+p.x*cell,pad+p.y*cell,cell*.48,0,Math.PI*2);ctx.stroke();}
    for(const p of annotations.liberties||[]){ctx.fillStyle=p.kind==='shared'?'#8c65a8':p.kind==='child'?'#427da8':'#bd7850';ctx.beginPath();ctx.arc(pad+p.x*cell,pad+p.y*cell,cell*.15,0,Math.PI*2);ctx.fill();}
    for(const p of annotations.targets||[]){if(!board?.[p.y]?.[p.x])continue;ctx.strokeStyle=p.kind==='child'?'#4f9fce':'#d46e51';ctx.lineWidth=3;ctx.strokeRect(pad+p.x*cell-cell*.3,pad+p.y*cell-cell*.3,cell*.6,cell*.6);}
    for(const [x,y] of solutions){const cx=pad+x*cell,cy=pad+y*cell;ctx.strokeStyle='#537b3c';ctx.lineWidth=3;ctx.strokeRect(cx-cell*.3,cy-cell*.3,cell*.6,cell*.6);}
    canvas.onclick=event=>{if(!onPoint)return;const r=canvas.getBoundingClientRect();const x=Math.round((event.clientX-r.left-pad)/cell),y=Math.round((event.clientY-r.top-pad)/cell);if(x>=0&&y>=0&&x<size&&y<size)onPoint(x,y);};
  }
  draw();
  S.resizeObserver?.disconnect();
  S.resizeObserver=new ResizeObserver(draw);S.resizeObserver.observe(canvas);
}

async function boardClick(x,y) {
  const b=S.board,g=b.game;
  if(b.mutating){toast('上一项操作还没有完成，请稍等。');return;}
  if(b.variation){toast('正在预览变化。先返回实战棋谱。');return;}
  if(g.status!=='active'||b.turn!==g.moves.length){toast('要尝试另一种下法，请点击“从这里试下”。');return;}
  if(g.state.board[y][x]){toast('这里已有棋子，请选一个空点。');return;}
  try{confirmMove({color:g.state.next_player,x,y},'点击棋盘');}catch(error){toast(error.message);}
}

async function loadTurn(turn) {
  const board=S.board,id=board.game.id,version=S.routeVersion;
  if(board.mutating){toast('棋谱正在保存，请稍等再跳转。');return;}
  const request=++board.turnRequest;
  stopPositionWork(board);
  const game=await api(`/games/${id}?turn=${turn}`);
  if(S.page!=='board'||S.board!==board||version!==S.routeVersion||request!==board.turnRequest)return;
  adoptBoard({...board,game,turn:game.state.move_number,analysis:null,variation:null,coach:null,coachError:'',coordinateDraft:'',answerDraft:'',answerText:''});renderBoard();
}

async function changeGame(path, body) {
  const board=S.board,id=board.game.id,version=S.routeVersion;
  if(board.mutating)throw new Error('上一项操作还没有完成，请稍等。');
  board.mutating=true;
  ++board.turnRequest;
  stopPositionWork(board);
  try {
    const payload={...body,...(['moves','undo','ai-move'].includes(path)&&board.game.position_key?{expected_position_key:board.game.position_key}:{})};
    const game=await api(`/games/${id}/${path}`,{method:'POST',body:payload});
    if(S.page!=='board'||S.board!==board||version!==S.routeVersion)return;
    adoptBoard({...board,game,turn:game.moves.length,analysis:null,variation:null,report:game.review,mutating:false,coach:null,coachError:'',coachStage:'question',coordinateDraft:'',answerDraft:'',answerText:''});renderBoard();
    if(['moves','undo','ai-move'].includes(path)&&game.mode==='teaching'&&game.status==='active'&&S.autoCoach){
      const current=S.board;
      try{await requestCoach(current,'question');}catch(error){if(S.page==='board'&&S.board===current&&version===S.routeVersion)toast('棋谱已保存，逐手讲解暂未完成：'+error.message);}
    }
  } finally {board.mutating=false;}
}

async function analyzeBoard(board,reveal) {
  const id=board.game.id,turn=board.turn,version=S.routeVersion;
  const request=(board.analysisRequest||0)+1;board.analysisRequest=request;
  try {
    const result=await api(`/games/${id}/analysis`,{method:'POST',body:{turn,reveal}});
    if(S.page==='board'&&S.board===board&&version===S.routeVersion&&board.turn===turn&&board.analysisRequest===request){board.analysis=result;board.autoAsking=false;renderBoard();}
  } finally {
    if(board.analysisRequest===request&&board.autoAsking){board.autoAsking=false;if(S.page==='board'&&S.board===board&&version===S.routeVersion)renderBoard();}
  }
}

async function pollJob(job) {
  clearTimeout(S.jobTimer);
  if(S.page!=='board'||!S.board||S.board.game.id!==job.game_id)return;
  const version=S.routeVersion;
  try{
    const current=await api(`/jobs/${job.id || job.job_id}`);
    if(S.page!=='board'||S.board?.game.id!==job.game_id||version!==S.routeVersion)return;
    if(current.status==='done'){S.jobs.delete(job.game_id);S.board.job=null;S.board.report=current.report;renderBoard();toast('复盘已经整理好。今天先看三处。');return;}
    if(current.status==='failed'||current.status==='cancelled'){S.jobs.delete(job.game_id);S.board.job=null;renderBoard();toast(current.status==='cancelled'?'这次复盘已停止，棋谱仍然保留。':current.error||'复盘未完成，请重试。');return;}
    S.jobs.set(job.game_id,current);
    S.board.job=current;
    const content=$('#review-content');if(content)content.innerHTML=jobHTML(current);
    S.jobTimer=setTimeout(()=>pollJob(current),2000);
  }catch(error){if(S.page!=='board'||S.board?.game.id!==job.game_id||version!==S.routeVersion)return;S.jobs.delete(job.game_id);S.board.job=null;renderBoard();toast(error.message);}
}

function finishModal() {
  modal(`<h2>这一盘，先放下。</h2><p class="subtitle">记录结果，也记住自己的一点发现。</p><div class="spacer"></div><form data-form="finish"><div class="form-grid"><div class="field"><label for="result">对局结果</label><select id="result" name="result"><option value="">暂不记录胜负</option><option value="B+R">黑方获胜</option><option value="W+R">白方获胜</option><option value="0">和棋</option></select><small>这里按认输结果记为 B+R / W+R；精确目差可保留在原始 SGF。</small></div><div class="field"><label for="mood">现在的感受</label><select id="mood" name="mood">${Object.entries(moodLabels).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></div></div><div class="field"><label for="reflection">我想记住的一件事</label><textarea id="reflection" name="reflection" maxlength="2000" placeholder="例如：有一次我没数气就落子了。下次先检查。"></textarea></div><div class="dialog-actions">${btn('再看看','close-modal')}<button type="submit" class="btn">保存，结束这盘棋</button></div></form>`);
}

const trainingStatus={active:'还在思考',success:'局部目标完成',failed:'这次需要换个次序',unresolved:'暂未判定'};
const lessons=[
  {title:'找到两块棋',text:'先找橙色方框标出的目标棋块，再找蓝色方框标出的己方棋块。这道题要提走目标，同时保住自己的指定棋块。',question:'如果轮到对手，对手最想提掉哪一块？'},
  {title:'分清外气和公气',text:'棋块旁边的空交叉点叫“气”。只属于一方的气，这里叫独有气；双方共用的气叫公气。同一个空点只数一次。',question:'先自己数双方各有几口独有气、几口公气，再打开标记核对。'},
  {title:'提出一个次序',text:'可以先考虑紧对方独有气，也可以比较先占公气。但有眼、紧气、提子、连接或倒扑时，单数气可能不够。不能把一个口诀套在所有形状上。',question:'如果先下你想到的点，对手最强的反击是什么？'},
  {title:'逐手试下再重数',text:'点击一个空点试下。程序会走对手的应手，再把完整新局面交给你。每次落子后重新数气，直到达到题目的局部目标。',question:'刚才那一手改变了谁的气？和最初的判断一样吗？'}
];

function groupLiberties(board,anchor) {
  const size=board.length,color=board?.[anchor?.y]?.[anchor?.x];
  if(!color||color!==anchor.color)return {stones:[],liberties:[]};
  const seen=new Set(),liberties=new Map(),queue=[{x:anchor.x,y:anchor.y}],stones=[];
  while(queue.length){
    const point=queue.pop(),key=point.x+','+point.y;if(seen.has(key))continue;seen.add(key);stones.push(point);
    for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const x=point.x+dx,y=point.y+dy;if(x<0||y<0||x>=size||y>=size)continue;
      if(board[y][x]===color&&!seen.has(x+','+y))queue.push({x,y});
      else if(!board[y][x])liberties.set(x+','+y,{x,y});
    }
  }
  return {stones,liberties:[...liberties.values()]};
}

function trainingLiberties(session) {
  const child=groupLiberties(session.board,session.protected),opponent=groupLiberties(session.board,session.target);
  const mine=new Set(child.liberties.map(p=>p.x+','+p.y)),theirs=new Set(opponent.liberties.map(p=>p.x+','+p.y));
  const shared=child.liberties.filter(p=>theirs.has(p.x+','+p.y));
  return {child,opponent,shared,childOnly:child.liberties.filter(p=>!theirs.has(p.x+','+p.y)),opponentOnly:opponent.liberties.filter(p=>!mine.has(p.x+','+p.y))};
}

function trainingContext(training) {
  const session=training.session;
  return session?`training:${session.id}:${session.revision}:${S.routeVersion}`:'training:lesson:'+S.routeVersion;
}

async function renderTraining(version) {
  const previous=S.training;
  const [catalog,list]=await Promise.all([api('/training/catalog'),api('/training/sessions')]);
  if(S.page!=='training'||version!==S.routeVersion)return;
  const id=previous?.session?.id||localStorage.getItem('go-coach-training-id'),session=list.items.find(s=>s.id===id)||null;
  S.training={catalog,recent:list.items,session,topic:session?.topic||previous?.topic||'semeai',level:session?.level||previous?.level||1,lesson:previous?.lesson||0,showLiberties:false,hypothesis:'',pending:false,request:0,error:''};
  Voice.setContext(trainingContext(S.training));renderTrainingView();
}

function trainingLessonHTML(t) {
  const lesson=lessons[t.lesson]||lessons[0];
  return `<section class="card lesson-card"><div class="row between"><h2>对杀小课堂</h2><span class="pill warm">先理解，再试下</span></div><div class="lesson-steps" role="group" aria-label="对杀课程步骤">${lessons.map((l,i)=>`<button class="${i===t.lesson?'active':''}" data-action="training-lesson" data-step="${i}" aria-pressed="${i===t.lesson}"><span>${i+1}</span>${h(l.title)}</button>`).join('')}</div><h3>${h(lesson.title)}</h3><p class="lesson-text">${h(lesson.text)}</p><div class="question-card"><span>这一步，自己说说</span><p>${h(lesson.question)}</p></div>${t.lesson===2?`<div class="row">${btn('先考虑对方独有气','training-hypothesis','data-value="outside"','small secondary')}${btn('先比较公气','training-hypothesis','data-value="shared"','small secondary')}</div>${t.hypothesis?`<div class="note hypothesis">你的假设：${t.hypothesis==='outside'?'先紧对方的独有气':'先比较占住公气'}。现在到棋盘试一手，看看程序如何应对。这个选择本身还不能证明对杀胜负。</div>`:''}`:''}<div class="row lesson-navigation">${t.lesson>0?btn('上一步','training-lesson',`data-step="${t.lesson-1}"`,'small ghost'):''}${t.lesson<3?btn('继续下一步','training-lesson',`data-step="${t.lesson+1}"`,'small secondary'):''}</div></section>`;
}

function renderTrainingView() {
  const t=S.training;if(!t||S.page!=='training')return;
  const s=t.session,c=t.catalog,race=s?trainingLiberties(s):null,feedback=s?.feedback;
  const busy=t.pending?'disabled':'';
  $('#content').innerHTML=header('对杀，自己算过才会。','原创局部练习：你下一手，程序自动应手。先看气，再看次序。',`<a class="btn secondary small" href="#practice">基础题热身与错题本</a>`)+consentNotice()+
    `<div class="training-layout"><div class="stack"><section class="card training-config"><h2>选一个小目标</h2><div class="spacer"></div><div class="form-grid"><div class="field"><label for="training-topic">练习主题</label><select id="training-topic" ${busy}>${c.topics.map(topic=>`<option value="${h(topic.id)}" ${topic.id===t.topic?'selected':''}>${h(topic.label)}</option>`).join('')}</select></div><div class="field"><label for="training-level">练习难度</label><select id="training-level" ${busy}>${c.levels.map(level=>`<option value="${level.value}" ${level.value===t.level?'selected':''}>${h(level.label)}</option>`).join('')}</select></div></div><div class="row">${btn(t.pending?'正在准备，请稍等…':s?'换一道练习':'生成一道练习','training-generate',busy,'')}${s?btn('重做这道题','training-reset',busy,'secondary'):''}</div><p class="help-inline">${h(c.provenance||'本项目生成原创局部练习。')}${h(c.limits||'')}</p></section>
    ${t.error?`<div class="note warning" role="alert">${h(t.error)}${s?`<div class="spacer"></div>${btn('重新载入这道题','training-reload','','small secondary')}`:''}</div>`:''}
    ${s?`<section class="training-board-panel"><div class="row between"><div><span class="pill">${h(s.topic_label)} · ${h(s.level_label||s.level)}</span><h2 class="training-title">${h(s.title)}</h2></div><span class="pill ${s.status==='success'?'':s.status==='active'?'gray':'warm'}">${h(trainingStatus[s.status]||s.status)}</span></div><p class="subtitle">${h(s.prompt)}</p><div class="training-colors"><span><i class="stone-dot ${s.child_color==='W'?'white':''}"></i>你执${s.child_color==='B'?'黑':'白'} · 蓝框棋块要保住</span><span>橙框棋块是要提走的目标</span></div><div class="board-wrap"><canvas id="training-board" role="img" aria-label="${s.size}路局部对杀练习，孩子执${s.child_color==='B'?'黑':'白'}。点击浅色区域的空点试下。"></canvas></div><div class="board-meta"><span>已试下 ${s.moves.length} 手（含程序应手）</span><span>${s.status==='active'?(t.pending?'正在计算对手应手…':'轮到你试一手'):h(trainingStatus[s.status])}</span></div><div class="note training-restriction">${h(s.restriction)}<br>浅色只标出空点，不代表正确答案或一定合法；落子后由规则校验。题目成功只表示完成指定局部目标。</div><label class="check liberty-toggle"><input type="checkbox" id="training-liberties" ${t.showLiberties?'checked':''}><span>我先数过了，显示独有气和公气</span></label>${t.showLiberties?`<div class="liberty-counts"><div class="child-count"><strong>${race.childOnly.length}</strong><span>己方独有气 · 蓝点</span></div><div class="shared-count"><strong>${race.shared.length}</strong><span>双方公气 · 紫点</span></div><div class="opponent-count"><strong>${race.opponentOnly.length}</strong><span>对方独有气 · 橙点</span></div></div><p class="help-inline">这是当前两块目标棋的空点计数。遇到提子、连接、眼或劫，必须继续试下，不能只比较数字。</p>`:''}</section>`:`<section class="card">${empty('先理解一个小概念，再试一手','可以从左侧课程开始，也可以直接生成一题边下边学。',btn('开始第一题','training-generate',busy,''))}</section>`}
    ${t.recent.length?`<details class="card"><summary>继续或整理最近的练习</summary>${t.recent.slice(0,8).map(item=>`<div class="game-row training-session-row"><div class="game-details"><h3>${h(item.topic_label)} · ${h(item.level_label||item.level)}</h3><p>${h(trainingStatus[item.status])} · ${h(dateText(item.updated_at||item.created_at))}</p></div>${btn('继续','training-resume',`data-id="${h(item.id)}" ${busy}`,'small secondary')}${btn('删除','training-delete',`data-id="${h(item.id)}" ${busy}`,'small ghost')}</div>`).join('')}</details>`:''}</div>
    <aside class="stack">${trainingLessonHTML(t)}<section class="card">${voiceControlsHTML()}${feedback?`<div class="spacer"></div><div class="${s.status==='success'?'result-good':s.status==='active'?'note':'result-try'}" role="status"><h3>${h(feedback.message||trainingStatus[s.status])}</h3><p>${h(feedback.explanation||'')}</p>${feedback.opponent_move?`<p>程序应手：${colorName(feedback.opponent_move.color)} ${coordinateText(feedback.opponent_move,s.size)}。</p>`:''}</div>`:'<p class="help-inline">打开朗读后，程序会在你试下、对手应手之后讲解这一步的反馈。</p>'}</section><section class="note">${h(c.curriculum?.notice||'这些原创练习用于理解对杀的局部思考方法。')}<br>基础热身、局部练习和真实对局复盘要结合使用，完成题目数量不等于棋力等级。</section></aside></div>`;
  if(s){
    const liberties=t.showLiberties?[...race.childOnly.map(p=>({...p,kind:'child'})),...race.opponentOnly.map(p=>({...p,kind:'opponent'})),...race.shared.map(p=>({...p,kind:'shared'}))]:[];
    renderCanvas($('#training-board'),s.size,s.board,s.state?.last_move,[],(x,y)=>{attemptTraining(x,y).catch(error=>toast(error.message));},[],{allowedPoints:s.allowed_points,liberties,targets:[{...s.protected,kind:'child'},{...s.target,kind:'opponent'}]});
  }
  refreshVoiceUI();
}

function acceptTrainingSession(t,session) {
  t.session=session;t.pending=false;t.error='';
  t.recent=[session,...t.recent.filter(item=>item.id!==session.id)].slice(0,100);
  localStorage.setItem('go-coach-training-id',session.id);
  Voice.setContext(trainingContext(t));renderTrainingView();
}

async function generateTraining() {
  const t=S.training;if(!t||t.pending||S.page!=='training')return;
  const version=S.routeVersion,request=++t.request,speechEpoch=S.speechEpoch;
  t.pending=true;t.error='';Voice.setContext('training:changing:'+ ++S.positionEpoch);renderTrainingView();
  try{
    const session=await api('/training/sessions',{method:'POST',body:{topic:t.topic,level:t.level}});
    if(S.page!=='training'||S.training!==t||S.routeVersion!==version||t.request!==request)return;
    t.showLiberties=false;t.hypothesis='';acceptTrainingSession(t,session);
    if(speechEpoch===S.speechEpoch&&Voice.state().enabled)Voice.speak(session.prompt,trainingContext(t));
  }catch(error){if(S.page==='training'&&S.training===t&&version===S.routeVersion&&t.request===request){t.error=error.message;t.pending=false;renderTrainingView();throw error;}}
  finally{if(t.request===request)t.pending=false;}
}

async function resumeTraining(id) {
  const t=S.training;if(!t||t.pending||S.page!=='training')return;
  const version=S.routeVersion,request=++t.request;
  t.pending=true;t.error='';Voice.setContext('training:changing:'+ ++S.positionEpoch);renderTrainingView();
  try{
    const session=await api('/training/sessions/'+encodeURIComponent(id));
    if(S.page!=='training'||S.training!==t||S.routeVersion!==version||t.request!==request)return;
    if(session.id!==id)throw new Error('服务返回的练习不一致，请重试。');
    t.topic=session.topic;t.level=session.level;t.showLiberties=false;t.hypothesis='';acceptTrainingSession(t,session);
  }catch(error){if(S.page==='training'&&S.training===t&&version===S.routeVersion&&t.request===request){t.error=error.message;t.pending=false;renderTrainingView();throw error;}}
  finally{if(t.request===request)t.pending=false;}
}

async function changeTraining(operation,move={}) {
  const t=S.training,s=t?.session;if(!t||!s||S.page!=='training'||t.pending)return;
  const version=S.routeVersion,request=++t.request,revision=s.revision,speechEpoch=S.speechEpoch;
  t.pending=true;t.error='';Voice.setContext('training:changing:'+ ++S.positionEpoch);renderTrainingView();
  try{
    const session=await api(`/training/sessions/${s.id}/${operation}`,{method:'POST',body:{...move,expected_revision:revision}});
    if(S.page!=='training'||S.training!==t||S.routeVersion!==version||t.request!==request||t.session!==s)return;
    if(session.id!==s.id||session.revision!==revision+1)throw new Error('练习进度已经改变，请重新载入后再继续。');
    if(operation==='reset'){t.hypothesis='';t.showLiberties=false;}
    acceptTrainingSession(t,session);
    if(speechEpoch===S.speechEpoch&&Voice.state().enabled){const text=operation==='reset'?session.prompt:[session.feedback?.message,session.feedback?.explanation].filter(Boolean).join('。');if(text)Voice.speak(text,trainingContext(t));}
  }catch(error){if(S.page==='training'&&S.training===t&&version===S.routeVersion&&t.request===request){t.error=error.message;t.pending=false;renderTrainingView();throw error;}}
  finally{if(t.request===request)t.pending=false;}
}

async function attemptTraining(x,y) {
  const t=S.training,s=t?.session;if(!t||!s||t.pending||S.page!=='training')return;
  if(s.status!=='active')throw new Error('这次练习已经结束。可以重做这道题，或换一道练习。');
  if(s.to_play!==s.child_color)throw new Error('当前还没有轮到孩子，请重新载入练习进度。');
  if(!Number.isInteger(x)||!Number.isInteger(y)||s.board?.[y]?.[x]||!s.allowed_points.some(p=>p.x===x&&p.y===y))throw new Error('请选这道局部题内可以操作的空点。');
  await changeTraining('attempt',{x,y});
}

async function resetTraining(){await changeTraining('reset');}

async function renderPractice(version) {
  const [puzzles,practice]=await Promise.all([api('/puzzles'),api('/practice')]);
  if(version!==S.routeVersion)return;
  S.puzzles=puzzles.items;
  $('#content').innerHTML=header('把一个想法，练熟一点。','这里保留基础热身和错题本。完整局部对弈请到对杀课堂。',`<a class="btn" href="#training">进入对杀课堂</a>`)+consentNotice()+
    `<div class="section-title"><h2>今天，先用 8 道基础题热身</h2><span class="pill">原创基础题</span></div><div class="grid3">${puzzles.items.map((p,i)=>`<button class="card action-card" data-action="puzzle" data-id="${h(p.id)}"><span class="step">${String(i+1).padStart(2,'0')}</span><h3>${h(p.title)}</h3><p>${h(p.category)} · ${p.size} 路局部练习</p><span class="arrow">↗</span></button>`).join('')}</div><p class="help-inline">${h(puzzles.notice)}</p>
    <div class="section-title"><h2>我的错题本</h2><small>真正适合自己的题，来自自己的棋。</small></div><div class="card">${practice.items.length?practice.items.map(p=>`<div class="game-row"><div class="game-icon">想</div><div class="game-details"><h3>${h(p.game_title)} · 第 ${p.turn} 手后</h3><p>${h(p.note)}</p></div>${btn('再想一次','practice-game',`data-id="${h(p.game_id)}" data-turn="${p.turn}"`,'small secondary')}${btn('移除','remove-practice',`data-id="${h(p.id)}"`,'small ghost')}</div>`).join(''):empty('把值得重想的一手放进来','复盘时点击“加入错题本”。下次从这里再试一次。')}</div>`;
}

function showPuzzle(puzzle) {
  S.puzzle={...puzzle,result:null};
  drawPuzzle();
}

function drawPuzzle() {
  const p=S.puzzle;
  const result=p.result;
  modal(`<div class="row between"><span class="pill">${h(p.category)}</span>${btn('关闭','close-modal','','small ghost')}</div><div class="spacer"></div><h2>${h(p.title)}</h2><p class="subtitle">${h(p.prompt)}</p><div class="spacer"></div><div class="board-wrap"><canvas id="puzzle-board" aria-label="围棋练习题，点击选择落点"></canvas></div><div class="spacer"></div>${result?`<div class="${result.correct?'result-good':'result-try'}"><p>${h(result.message)}</p><small>${h(result.hint)}</small>${result.explanation&&!result.correct?`<p>${h(result.explanation)}</p>`:''}</div>`:'<div class="note">先用眼睛数一数，再点击你想下的位置。</div>'}`);
  const board=Array.from({length:p.size},()=>Array(p.size).fill(null));
  p.initial_stones.forEach(s=>board[s.y][s.x]=s.color);
  renderCanvas($('#puzzle-board'),p.size,board,null,[],async(x,y)=>{
    if(p.result?.correct){toast('这道题已经完成，可以关闭后换一道。');return;}
    if(p.pending)return;
    p.pending=true;
    try{const result=await api(`/puzzles/${p.id}/attempt`,{method:'POST',body:{x,y}});if(S.puzzle!==p||!$('#modal').open)return;p.result=result;drawPuzzle();}catch(error){if(S.puzzle===p&&$('#modal').open)toast(error.message);}finally{p.pending=false;}
  },result?.solution||[]);
}

async function renderGrowth(version) {
  const d=await api('/dashboard');
  if(version!==S.routeVersion)return;
  const max=Math.max(1,...d.focus.map(x=>x.count));
  $('#content').innerHTML=header('成长，看得见。','给家长的观察窗口。记录变化，不给孩子贴标签。')+
    `<div class="metrics">${[['已记录棋局',d.total_games,'盘'],['一起完成复盘',d.reviewed_games,'盘'],['练习尝试',(d.puzzle_attempts||0)+(d.training?.attempts||0),'次 · 含热身与对杀'],['记录内的胜率',d.winrate===null?'—':Math.round(d.winrate*100)+'%',d.winrate===null?'至少 5 盘明确胜负后显示':`样本 ${d.result_sample_size} 盘`]].map(([title,note,unit])=>`<div class="metric"><span class="muted">${title}</span><strong>${note}</strong><p>${unit}</p></div>`).join('')}</div><div class="note training-progress">对杀练习已完成 ${d.training?.completed||0} 次，涉及 ${d.training?.unique_completed||0} 种不同结构。重复做同题有助巩固，但不会算成新的题目结构。<a href="#training">继续练习 →</a></div><div class="spacer"></div>
    <div class="grid2"><div class="stack"><section class="card"><h2>最近值得一起练的事</h2>${d.focus.length?d.focus.map(f=>`<div class="chart-row"><span>${h(f.name)}</span><div class="bar"><i style="width:${f.count/max*100}%"></i></div><span>${f.count} 次</span></div>`).join(''):empty('还需要几盘真实棋谱','先导入最近 5—10 盘，再结合老师反馈看重复问题。')}<p class="help-inline">标签次数来自最近十盘已结束且已复盘的记录。抽样观察不能代表全局棋力。</p></section><section class="card"><h3>今天的陪伴建议</h3><p class="subtitle">${h(d.recommendation)}</p><div class="spacer"></div><div class="note">可以问：“你这一手想做什么？”<br>再问：“如果对方这样下呢？”<br>让孩子先说，不急着把答案讲完。</div><p class="help-inline">最近记录中连续输 ${d.streak} 盘；未知结果会中断统计。这不是对原因的诊断。</p></section></div>
    <section class="card"><h2>把远目标，拆成眼前的小能力</h2><div class="spacer"></div><div class="roadmap"><div class="roadmap-item"><h3>当前级位：先稳住基本习惯</h3><p>漏看打吃更少；落子前检查己方安全；能说出对手最后一手的直接作用。</p></div><div class="roadmap-item"><h3>接近初段：比较两种下法</h3><p>数气、基础死活、连接与断点；复盘时能重现关键变化。让老师核对实际水平。</p></div><div class="roadmap-item"><h3>业余 1—3 段目标：局部与全局一起看</h3><p>攻防方向、弃子、厚薄、收官次序。用自己的棋谱做专题复练。</p></div><div class="roadmap-item"><h3>业余 3—5 段目标：精细判断</h3><p>复杂战斗、形势判断、官子计算；结合强引擎、系统题库与合适的真人指导。</p></div></div><div class="spacer"></div><div class="note">平台级别不在这里直接换算成正式业余段位。软件提供学习工具，升段仍取决于训练、比赛和真实能力。</div></section></div>`;
}

async function renderSettings(version) {
  await refreshHealth();
  try{S.profile=await api('/profile');}catch{S.profile=null;}
  if(version!==S.routeVersion)return;
  const p=S.profile||{nickname:'小棋手',rank:'3k',daily_minutes:15,goal:'稳住节奏，学会自己想棋',guardian_consent:false};
  const engine=S.health?.engine;
  $('#content').innerHTML=header('把小棋盘，照顾好。','连接、家庭设置和数据，都由家长掌握。')+
    `<div class="grid2"><div class="stack"><section class="card"><h2>家庭服务连接</h2><div class="spacer"></div><form data-form="connection"><div class="field"><label for="family-token">家庭访问密钥</label><input id="family-token" name="token" type="password" autocomplete="off" placeholder="本机开发模式可以留空" value="${h(localStorage.getItem('go-coach-token')||'')}"><small>只连接当前网址的后端。公网部署必须使用自己的密钥。</small></div><button type="submit" class="btn">保存并检查连接</button></form><div class="spacer"></div><div class="note">服务：${S.health?'已连接':'未连接'}<br>分析：${h(engine?.message||'请先启动后端服务。')}<br>版本：${h(S.health?.version||'—')}</div></section>
    <section class="card"><h2>孩子的学习节奏</h2><div class="spacer"></div><form data-form="profile"><div class="field"><label for="nickname">昵称</label><input id="nickname" name="nickname" value="${h(p.nickname)}" maxlength="40" required><small>使用昵称即可，不需要姓名、学校或手机号。</small></div><div class="form-grid"><div class="field"><label for="rank">提示难度参考</label><select id="rank" name="rank">${Object.entries(rankLabels).map(([k,v])=>`<option value="${k}" ${p.rank===k?'selected':''}>${v}</option>`).join('')}</select></div><div class="field"><label for="daily_minutes">每天计划（分钟）</label><input id="daily_minutes" name="daily_minutes" type="number" min="5" max="60" value="${p.daily_minutes}" required></div></div><div class="field"><label for="goal">最近的小目标</label><input id="goal" name="goal" value="${h(p.goal)}" maxlength="200"></div><label class="check"><input name="guardian_consent" type="checkbox" ${p.guardian_consent?'checked':''}><span>我是家长，已阅读右侧隐私说明，同意将昵称、棋谱与学习记录保存在自有服务中。</span></label><button type="submit" class="btn">保存家庭设置</button></form></section></div>
    <div class="stack"><section class="card privacy"><h2>隐私与使用说明</h2><p>本项目面向一个家庭使用。服务只保存昵称、棋谱、复盘、练习和手动填写的感受。使用自己的服务时，数据存放在自己的数据库。</p><p>围棋深入分析在所配置的 KataGo 进程中进行。没有默认的广告、统计 SDK，也不要求九九围棋账号。不会读取聊天、通讯录、相册或其他 App 的棋盘。</p><p>朗读由浏览器和操作系统提供中文声音。部分声音可能在线合成，界面会标明本机或在线声音。可选语音输入仅在点击开始后申请麦克风，浏览器的识别服务可能联网处理声音；本项目不录制或保存音频文件。识别文字必须由你确认后才能用于落子。</p><p>网页访问密钥保存在这个浏览器中。不要在公共电脑上保存；完成后可清除连接密钥。部署者应妥善保护服务器和备份。</p><p>实时辅导先讲解变化、提出问题，候选手由家长或孩子主动打开。也可以选择独立练习记谱，结束后再复盘。随着孩子恢复信心，可以关闭自动讲解、减少提示，逐步独立完成对局。</p><p>对杀课堂生成原创局部题，孩子试下一手后由程序自动应手；原有 8 道基础题保留为热身。题目成功表示完成指定局部目标，不代表全盘胜负或完整五段课程。即时讲解只解释可核实的局部现象；对手意图是推测，KataGo 评估也属于有限搜索。</p><p>删除家庭数据会同时清除棋谱、错题、对杀训练、热身记录、昵称与家长同意记录。已经自行导出的备份需要自己删除。</p></section><section class="card"><h2>数据自己保管</h2><p class="subtitle">建议定期导出备份。删除前再确认一次。</p><div class="spacer"></div><div class="stack">${btn('导出全部家庭数据','export-data','','full secondary')}${btn('清除这个浏览器的密钥','clear-token','','full secondary')}${btn('删除全部家庭数据','delete-data','','full danger')}</div></section></div></div>`;
}

function download(name,content,type='application/json;charset=utf-8') {
  const url=URL.createObjectURL(new Blob([content],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');if(!button||button.disabled)return;
  const action=button.dataset.action;
  if(button.tagName==='BUTTON')event.preventDefault();
  const originalMarkup=button.innerHTML;
  button.disabled=true;
  try{
    if(action==='navigate')go(button.dataset.page);
    else if(action==='close-modal')closeModal();
    else if(action==='live-modal')liveModal();
    else if(action==='live-start-text')await startLive(button.closest('form'),false);
    else if(action==='create-modal')createModal();
    else if(action==='import-modal')importModal();
    else if(action==='filter'){S.filter=button.dataset.filter;await renderGames(S.routeVersion);}
    else if(action==='open-game')go('board/'+button.dataset.id);
    else if(action==='demo'){const g=await api('/games/import',{method:'POST',body:{sgf:DEMO_SGF,mode:'review',player_color:'B'}});go('board/'+g.id);}
    else if(action==='jump')await loadTurn(Number(button.dataset.turn));
    else if(action==='play'){
      const b=S.board;
      if(!b||S.page!=='board'||button.dataset.context!==liveContext(b)||button.dataset.color!==b.game.state.next_player)throw new Error('局面已经改变，请重新核对这一手。');
      const pass=button.dataset.x==='pass'&&button.dataset.y==='pass';
      const move={color:button.dataset.color,x:pass?null:Number(button.dataset.x),y:pass?null:Number(button.dataset.y)};
      closeModal();await changeGame('moves',{...move,expected_moves:b.game.moves.length});
    }
    else if(action==='pass')confirmMove({color:S.board.game.state.next_player,x:null,y:null},'停一手按钮');
    else if(action==='undo'){if(confirm('撤销棋谱最后一手？'))await changeGame('undo',{expected_moves:S.board.game.moves.length});}
    else if(action==='finish-modal')finishModal();
    else if(action==='coach'||action==='coach-deep'){
      await requestCoach(S.board,button.dataset.stage||'question',action==='coach-deep');
    }else if(action==='voice-toggle'){
      ++S.speechEpoch;
      if(Voice.state().enabled)Voice.disable();
      else{Voice.setContext(currentVoiceContext());if(Voice.enable())speakCurrent();}
      refreshVoiceUI();
    }else if(action==='voice-repeat'){++S.speechEpoch;speakCurrent();refreshVoiceUI();}
    else if(action==='voice-stop'){++S.speechEpoch;Voice.stop();refreshVoiceUI();}
    else if(action==='voice-test'){
      ++S.speechEpoch;
      Voice.setContext(currentVoiceContext());Voice.enable();Voice.speak('我们先看这块棋还有几口气，再想一想对手这步棋改变了什么。',currentVoiceContext());refreshVoiceUI();
    }else if(action==='voice-refresh'){Voice.refreshVoices();refreshVoiceUI();}
    else if(action==='dictate-move')startDictation('move');
    else if(action==='dictate-answer')startDictation('answer');
    else if(action==='dictate-start')startDictation(button.dataset.kind,true);
    else if(action==='voice-confirm')await acceptTranscript();
    else if(action==='analyze'){
      const board=S.board;
      if(board.mutating)throw new Error('棋谱正在保存，请稍等再分析。');
      if(board.autoAsking){toast('思考问题正在准备中，请稍等。');return;}
      button.textContent='正在观察局面…';
      await analyzeBoard(board,button.dataset.reveal==='true');
    }else if(action==='review'){
      modal(`<h2>这盘棋，怎么复盘？</h2><p class="subtitle">完整复盘逐一检查己方着法。分析完成后，仍然先看三处重点。</p><div class="spacer"></div><div class="stack">${btn('快速复盘 · 最多 12 手','review-start','data-scope="quick"','full')}${btn('完整复盘 · 全部己方着法','review-start','data-scope="full"','full secondary')}</div><div class="spacer"></div><div class="note">完整复盘可能较慢，可以离开棋盘页面，也可以随时停止。未接通 KataGo 时只检查局部规则现象，不能确定全局最重要的失误。</div><div class="dialog-actions">${btn('再看看','close-modal')}</div>`);
    }else if(action==='review-start'){
      const board=S.board,id=board.game.id,version=S.routeVersion;closeModal();
      const job=await api(`/games/${id}/review`,{method:'POST',body:{scope:button.dataset.scope,max_positions:12}});
      S.jobs.set(id,job);
      if(S.page==='board'&&S.board===board&&version===S.routeVersion){board.job=job;renderBoard();pollJob(job);}
    }else if(action==='cancel-review'){
      const board=S.board,job=board.job,version=S.routeVersion;
      if(!job)return;
      const current=await api(`/jobs/${job.id||job.job_id}/cancel`,{method:'POST',body:{}});
      S.jobs.set(job.game_id,current);
      if(S.page==='board'&&S.board===board&&version===S.routeVersion){board.job=current;renderBoard();pollJob(current);}
    }else if(action==='save-practice'){
      await api('/practice',{method:'POST',body:{game_id:S.board.game.id,turn:Number(button.dataset.turn),note:'先自己说出一个想法，再从这里试下。'}});toast('已加入错题本。下次先自己想，再看提示。');
    }else if(action==='fork'){
      const board=S.board,version=S.routeVersion;
      const game=await api(`/games/${board.game.id}/fork`,{method:'POST',body:{turn:board.turn,title:board.game.title+' · 试下'}});
      if(S.page==='board'&&S.board===board&&version===S.routeVersion)go('board/'+game.id);else toast('试下棋局已经创建，可以在棋谱页打开。');
    }else if(action==='variation'||action==='live-variation'){
      const board=S.board,turn=board.turn,version=S.routeVersion,c=(action==='live-variation'?board.coach:board.analysis)?.candidates?.[Number(button.dataset.index)];
      if(board.mutating||!c?.pv?.length)throw new Error('当前没有可演示的变化，请先取得当前局面的提示。');
      stopPositionWork(board);const request=board.coachRequest;
      const variation=await api(`/games/${board.game.id}/variation`,{method:'POST',body:{turn,coordinates:c.pv.slice(0,20)}});
      if(S.page==='board'&&S.board===board&&version===S.routeVersion&&board.turn===turn&&board.coachRequest===request){board.variation=variation;board.variationIndex=0;Voice.setContext('variation:'+liveContext(board));renderBoard();}
    }else if(action==='pv-step'){Voice.stop();S.board.variationIndex=Math.max(0,Math.min(S.board.variation.states.length-1,S.board.variationIndex+Number(button.dataset.delta)));renderBoard();}
    else if(action==='end-variation'){S.board.variation=null;Voice.setContext(liveContext(S.board));renderBoard();}
    else if(action==='ai-move'){button.textContent='引擎正在思考…';await changeGame('ai-move',{expected_moves:S.board.game.moves.length});}
    else if(action==='export-sgf'){
      const id=S.board.game.id;
      const token=localStorage.getItem('go-coach-token')||'';
      const r=await fetch(API+`/games/${id}/sgf`,{headers:token?{Authorization:'Bearer '+token}:{}});
      if(!r.ok)throw new Error('导出失败，请检查连接。');
      download('棋谱_'+id.slice(0,8)+'.sgf',await r.text(),'application/x-go-sgf;charset=utf-8');
    }else if(action==='training-generate')await generateTraining();
    else if(action==='training-reset')await resetTraining();
    else if(action==='training-resume')await resumeTraining(button.dataset.id);
    else if(action==='training-reload'&&S.training?.session)await resumeTraining(S.training.session.id);
    else if(action==='training-lesson'){S.training.lesson=Number(button.dataset.step);renderTrainingView();}
    else if(action==='training-hypothesis'){S.training.hypothesis=button.dataset.value;renderTrainingView();}
    else if(action==='training-delete'){
      if(confirm('删除这次练习记录？可以稍后生成新的练习。')){
        const t=S.training,id=button.dataset.id,version=S.routeVersion;
        await api('/training/sessions/'+encodeURIComponent(id),{method:'DELETE'});
        if(S.training===t&&S.page==='training'&&version===S.routeVersion){t.recent=t.recent.filter(s=>s.id!==id);if(t.session?.id===id){t.session=null;Voice.setContext(trainingContext(t));localStorage.removeItem('go-coach-training-id');}renderTrainingView();}
      }
    }else if(action==='puzzle')showPuzzle(S.puzzles.find(p=>p.id===button.dataset.id));
    else if(action==='practice-game')go('board/'+button.dataset.id+'?turn='+button.dataset.turn);
    else if(action==='remove-practice'){if(confirm('从错题本移除？原棋谱会保留。')){await api('/practice/'+button.dataset.id,{method:'DELETE'});await renderPractice(S.routeVersion);}}
    else if(action==='export-data'){download('弈伴_家庭数据_'+new Date().toISOString().slice(0,10)+'.json',JSON.stringify(await api('/export'),null,2));toast('家庭数据已导出，请妥善保管。');}
    else if(action==='clear-token'){localStorage.removeItem('go-coach-token');S.profile=null;await renderSettings(S.routeVersion);toast('已清除此浏览器保存的密钥。');}
    else if(action==='delete-data'){
      if(prompt('这会永久删除服务器中的全部家庭棋谱、练习与设置。建议先导出备份。输入“删除”确认：')==='删除'){
        await api('/data',{method:'DELETE',body:{confirm:'DELETE'}});S.profile=null;S.board=null;S.jobs.clear();await renderSettings(S.routeVersion);toast('家庭数据已经删除。');
      }
    }
  }catch(error){toast(error.message);if(error.status===403){closeModal();go('settings');}}
  finally{if(button.isConnected){button.disabled=false;button.innerHTML=originalMarkup;}if(action.startsWith('voice-'))refreshVoiceUI();}
});

document.addEventListener('submit',async event=>{
  const form=event.target.closest('[data-form]');if(!form)return;event.preventDefault();
  const submit=form.querySelector('[type="submit"]');if(submit.disabled)return;submit.disabled=true;
  const data=Object.fromEntries(new FormData(form));
  try{
    if(form.dataset.form==='live-create')await startLive(form,true);
    else if(form.dataset.form==='coordinate'){
      const b=S.board;const {move}=Coordinates.parse(data.coordinate,{size:b.game.size,expectedColor:b.game.state.next_player});
      b.coordinateDraft=data.coordinate;confirmMove(move,'坐标输入');
    }else if(form.dataset.form==='coach-answer'){
      const text=(data.answer||'').trim();if(!text)throw new Error('先写下一点自己的想法，或者直接点上方提示按钮。');
      const b=S.board;b.answerDraft=text;b.answerText=text;await requestCoach(b,'hint');
    }else if(form.dataset.form==='create'){
      data.size=Number(data.size);data.komi=Number(data.komi);
      const game=await api('/games',{method:'POST',body:data});closeModal();go('board/'+game.id);
    }else if(form.dataset.form==='import'){
      const game=await api('/games/import',{method:'POST',body:{...data,mode:'review'}});closeModal();go('board/'+game.id);
    }else if(form.dataset.form==='finish'){closeModal();await changeGame('finish',data);toast('这盘棋已保存。休息一会儿，再挑一处看。');}
    else if(form.dataset.form==='connection'){
      localStorage.setItem('go-coach-token',data.token.trim());S.profile=null;
      await api('/profile');await renderSettings(S.routeVersion);toast('连接成功。');
    }else if(form.dataset.form==='profile'){
      data.daily_minutes=Number(data.daily_minutes);data.guardian_consent=Boolean(data.guardian_consent);
      S.profile=await api('/profile',{method:'PUT',body:data});toast('家庭设置已保存。');
    }
  }catch(error){toast(error.message);if(error.status===403){closeModal();go('settings');}}
  finally{submit.disabled=false;}
});

document.addEventListener('change',async event=>{
  if(event.target.id==='auto-coach'){
    S.autoCoach=event.target.checked;localStorage.setItem('go-coach-auto-coach',String(S.autoCoach));
    if(S.board&&S.page==='board'){
      if(!S.autoCoach){stopPositionWork(S.board);renderBoard();}
      else try{await requestCoach(S.board,'question');}catch(error){toast(error.message);}
    }
  }
  if(event.target.id==='deep-coach'){S.deepCoach=event.target.checked;localStorage.setItem('go-coach-deep-coach',String(S.deepCoach));}
  if(event.target.id==='voice-choice')Voice.setVoice(event.target.value);
  if(event.target.id==='voice-rate')Voice.setRate(Number(event.target.value));
  if(event.target.id==='training-topic'&&S.training){S.training.topic=event.target.value;}
  if(event.target.id==='training-level'&&S.training){S.training.level=Number(event.target.value);}
  if(event.target.id==='training-liberties'&&S.training){S.training.showLiberties=event.target.checked;renderTrainingView();}
  if(event.target.id==='turn-slider'){try{await loadTurn(Number(event.target.value));}catch(error){toast(error.message);}}
  if(event.target.id==='sgf-file'){
    const file=event.target.files?.[0];if(!file)return;
    if(file.size>262144){toast('棋谱超过 256 KB，请选择单局 SGF。');event.target.value='';return;}
    try{const bytes=await file.arrayBuffer();const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);$('#sgf-text').value=text;toast('文件已读取，请确认执棋颜色后导入。');}
    catch{toast('无法按 UTF-8 读取。请先将原棋谱另存为 UTF-8，再导入。');}
  }
});

document.addEventListener('input',event=>{
  if(event.target.id==='voice-transcript')updateTranscriptPreview();
  if(event.target.id==='coordinate-input'&&S.board)S.board.coordinateDraft=event.target.value;
  if(event.target.id==='coach-answer'&&S.board)S.board.answerDraft=event.target.value;
});

$('#modal').addEventListener('click',event=>{if(event.target===$('#modal'))closeModal();});
$('#modal').addEventListener('cancel',()=>{S.puzzle=null;S.voiceDraft=null;Voice.stopListening();});
window.addEventListener('hashchange',route);
window.addEventListener('beforeunload',()=>{clearTimeout(S.jobTimer);Voice.disable();});
Voice.subscribe(refreshVoiceUI);
refreshHealth();
route();
