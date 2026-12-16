const $ = (selector, root = document) => root.querySelector(selector);
const h = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const S = { health: null, profile: null, board: null, puzzle: null, filter: 'all', page: '', routeVersion: 0, jobTimer: null, resizeObserver: null, jobs: new Map(), autoQuestions: localStorage.getItem('go-coach-auto-questions') === 'true' };
const API = '/api/v1';
const icons = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-8h6v8"/>',
  games: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  practice: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  growth: '<path d="M4 20V4M4 20h16M8 15l4-5 4 2 4-7"/>',
  settings: '<path d="M5 5h14v14H5z"/><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/><circle cx="12" cy="12" r="3"/>'
};
const navItems = [['home','今天'],['games','棋谱'],['practice','练习'],['growth','成长'],['settings','设置']];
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

function closeModal() { $('#modal').close(); S.puzzle = null; }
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
  const raw = location.hash.slice(1) || 'home';
  const [path, query=''] = raw.split('?');
  const [page, id] = path.split('/');
  S.page = page;
  $('#navigation').innerHTML = navItems.map(([key,label]) => `<a class="nav-item ${(page===key || page==='board' && key==='games') ? 'active':''}" href="#${key}" ${page===key ? 'aria-current="page"':''}><svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg><span>${label}</span></a>`).join('');
  $('#content').innerHTML = '<div class="loading">稍等，我们把棋盘摆好…</div>';
  try {
    if (!S.profile && page !== 'settings') S.profile = await api('/profile');
    const render = {home:renderHome,games:renderGames,practice:renderPractice,growth:renderGrowth,settings:renderSettings}[page];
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
  $('#content').innerHTML = header(`${name}，慢慢来。`,'今天学会一个想法，就是进步。',`<span class="date">${new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})}</span>`) + consentNotice() +
    `<section class="hero"><div class="hero-copy"><span class="pill">今天的小目标</span><h2>先看清一口气，<br>再走好下一步。</h2><p>${h(d.recommendation)}</p>${btn('开始今天的练习','navigate','data-page="practice"','')}</div>${artBoard()}</section>
    <div class="section-title"><h2>按自己的节奏来</h2><small>每次 10—15 分钟就好</small></div>
    <div class="grid3"><a class="card action-card" href="#practice"><span class="step">01</span><h3>先热热手</h3><p>做两道数气题。先想一想，再落子。</p><span class="arrow">↗</span></a><button class="card action-card" data-action="create-modal"><span class="step">02</span><h3>一起下一盘棋</h3><p>孩子在平板下棋，家长用手机或电脑逐手记谱。</p><span class="arrow">↗</span></button><a class="card action-card" href="#games"><span class="step">03</span><h3>发现一处新问题</h3><p>电脑导出棋谱后导入这里，挑一处重新想想。</p><span class="arrow">↗</span></a></div>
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
  S.board = {game,turn:game.state.move_number,analysis:null,variation:null,variationIndex:0,report:game.review,job:S.jobs.get(id)||(same?S.board.job:null),turnRequest:0,mutating:false};
  renderBoard();
  if(S.board.job) pollJob(S.board.job);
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

function reportHTML(report) {
  if (!report) return `<p class="muted" style="font-size:12px">先从自己的着法中抽样复盘。一次只挑三处看，不用把每手都讲完。</p><div class="spacer"></div>${btn('开始本局复盘','review','','full secondary')}`;
  return `<p class="muted" style="font-size:12px">${h(report.summary)}</p>${(report.items||[]).slice(0,3).map(item=>`<div class="key-move"><div class="row between"><h3>${h(item.title)}</h3>${item.loss!==null?`<span class="pill warm">估计失分 ${Number(item.loss).toFixed(1)} 目</span>`:'<span class="pill gray">局部观察</span>'}</div><p>${h(item.detail)}</p><div class="row">${btn('回到落子前','jump',`data-turn="${Math.max(0,item.turn-1)}"`,'small ghost')}${btn('加入错题','save-practice',`data-turn="${Math.max(0,item.turn-1)}"`,'small ghost')}</div></div>`).join('')}<p class="help-inline">${h(report.coverage?.description || '')}</p>${(report.warnings||[]).map(w=>`<p class="help-inline">${h(w)}</p>`).join('')}${report.items?.length>3?`<details class="help-inline"><summary>查看其余 ${report.items.length-3} 处</summary>${report.items.slice(3).map(item=>`<div class="row between"><span>第 ${item.turn} 手 · ${h(item.coordinate)}</span>${btn('查看','jump',`data-turn="${Math.max(0,item.turn-1)}"`,'small ghost')}</div>`).join('')}</details>`:''}<div class="spacer"></div>${btn('重新选择复盘范围','review','','full secondary')}`;
}

function jobHTML(job) {
  const stopping = job.status === 'cancelling' || job.cancel_requested;
  return `<div class="note">${stopping?'正在停止复盘，当前局面完成后结束。':`正在整理复盘，${job.progress||0}/${job.total||'?'} 处已完成。可以先看其他棋谱。`}</div><div class="spacer"></div>${stopping?'':btn('停止这次复盘','cancel-review','','small secondary')}`;
}

function renderBoard() {
  const b = S.board;
  if (!b || S.page!=='board') return;
  const g = b.game;
  const active = g.status==='active';
  const tail = b.turn===g.moves.length;
  const record = g.mode==='record'&&active;
  const preview = b.variation;
  const state = preview ? preview.states[b.variationIndex] : g.state;
  $('#content').innerHTML = header(g.title,`${g.size} 路 · ${modeLabels[g.mode]} · 孩子执${g.player_color==='B'?'黑':'白'}`,`<a class="btn ghost small" href="#games">← 棋谱</a>${btn('导出棋谱','export-sgf','','small secondary')}`)+
    `<div class="board-layout"><section class="board-panel"><div class="row between" style="margin-bottom:12px"><span class="pill ${record?'gray':''}">${preview?'变化预览':state.next_player==='B'?'轮到黑棋':'轮到白棋'}</span><small>${active?'记录中':'已结束'} · ${h(rulesLabels[g.rules])}</small></div><div class="board-wrap"><canvas id="board" role="img" aria-label="${g.size}路围棋棋盘，第${b.turn}手。点击交叉点录入落子。"></canvas></div>
    <div class="board-meta"><span>黑提子 ${state.captures?.B||0} · 白提子 ${state.captures?.W||0}</span><span>贴 ${h(g.komi)} 目</span></div>
    ${preview?`<div class="note">${h(preview.notice)}</div><div class="board-toolbar">${btn('上一步变化','pv-step','data-delta="-1"','small secondary')}<span class="move-position">变化 ${b.variationIndex}/${preview.states.length-1}</span>${btn('下一步变化','pv-step','data-delta="1"','small secondary')}</div>${btn('返回实战棋谱','end-variation','','full secondary')}`:`<input class="range" type="range" id="turn-slider" aria-label="跳转棋谱手数" min="0" max="${g.moves.length}" value="${b.turn}"><div class="board-toolbar"><div class="nav-buttons">${btn('«','jump','data-turn="0"','small secondary')}${btn('‹','jump',`data-turn="${Math.max(0,b.turn-1)}"`,'small secondary')}</div><span class="move-position">第 ${b.turn} / ${g.moves.length} 手</span><div class="nav-buttons">${btn('›','jump',`data-turn="${Math.min(g.moves.length,b.turn+1)}"`,'small secondary')}${btn('»','jump',`data-turn="${g.moves.length}"`,'small secondary')}</div></div>
    <div class="row">${active&&tail?btn('停一手','pass','','small secondary')+btn('撤销末手','undo','','small secondary')+btn('结束这盘棋','finish-modal','','small secondary'):''}${!record?btn('从这里试下','fork','','small secondary')+btn('加入错题本','save-practice',`data-turn="${b.turn}"`,'small ghost'):''}${active&&tail&&g.mode==='teaching'?btn('请引擎走一步','ai-move','','small ghost'):''}</div>`}
    <p class="help-inline">${preview?'引擎预计的变化仅供比较。':active&&tail?'点击交叉点后确认落子。录入前请核对颜色。':'正在回看棋谱。点击“从这里试下”可以尝试另一种下法。'}</p>${g.warnings?.length?`<div class="note warning">${h(g.warnings.join(' '))}</div>`:''}</section>
    <aside class="stack"><section class="card"><div class="coach-header"><h2>${record?'先独立完成这一盘':'一起想一想'}</h2><span class="pill gray">${h(rankLabels[S.profile?.rank]||'逐步思考')}</span></div>${g.mode==='teaching'?`<label class="check"><input id="auto-questions" type="checkbox" ${S.autoQuestions?'checked':''}><span>对手落子后，先给我思考问题</span></label><p class="help-inline">家长手工录入对手落子后生效。候选手仍需主动打开；随时可以关闭自动问题。</p><div class="spacer"></div>`:''}${b.autoAsking?'<div class="note">正在根据刚才这手准备思考问题…</div><div class="spacer"></div>':''}${record?`<p class="coach-text">这里帮你记住棋谱。等这盘结束，我们再一起找新发现。</p><ol class="questions"><li>先检查自己棋块的安全。</li><li>给自己几秒钟，再决定。</li><li>每一步都可以认真想，不必急着追回等级。</li></ol>`:analysisHTML(b.analysis,g)}</section>
    ${record?'':`<section class="card"><div class="coach-header"><h3>这盘棋，重点看三处</h3></div><div id="review-content">${b.job?jobHTML(b.job):reportHTML(b.report)}</div></section>`}
    <section class="note">${S.health?.engine.available?'已连接分析引擎。先听孩子说出理由，再逐层打开提示。':'当前可用基础教学：数气、提子、连接与合法性检查。接通 KataGo 后可获得全局候选和评估。'}</section></aside></div>`;
  renderCanvas($('#board'),g.size,state.board,state.last_move,b.analysis?.candidates || [],(x,y)=>boardClick(x,y));
}

function renderCanvas(canvas,size,board,lastMove,candidates,onPoint,solutions=[]) {
  function draw() {
    const width = canvas.getBoundingClientRect().width || 500;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(width*dpr);
    canvas.height = Math.round(width*dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr,dpr);
    const pad = width * .065, cell = (width-2*pad)/(size-1), radius = cell * .46;
    ctx.fillStyle='#e4c695'; ctx.fillRect(0,0,width,width);
    const gradient=ctx.createLinearGradient(0,0,width,width);gradient.addColorStop(0,'#fff2cb35');gradient.addColorStop(1,'#af7d3018');ctx.fillStyle=gradient;ctx.fillRect(0,0,width,width);
    ctx.strokeStyle='#685a3eaa';ctx.lineWidth=.65;
    for(let i=0;i<size;i++){const p=pad+i*cell;ctx.beginPath();ctx.moveTo(pad,p);ctx.lineTo(width-pad,p);ctx.moveTo(p,pad);ctx.lineTo(p,width-pad);ctx.stroke();}
    const stars = size===19?[3,9,15]:size===13?[3,6,9]:[2,4,6];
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
  const point='ABCDEFGHJKLMNOPQRST'[x]+(g.size-y);
  modal(`<h2>落在 ${point}？</h2><p class="subtitle">当前是${g.state.next_player==='B'?'黑':'白'}棋。先确认颜色和落点。</p><div class="dialog-actions">${btn('再想一想','close-modal')}${btn('确认落子','play',`data-x="${x}" data-y="${y}"`,'')}</div>`);
}

async function loadTurn(turn) {
  const board=S.board,id=board.game.id,version=S.routeVersion;
  if(board.mutating){toast('棋谱正在保存，请稍等再跳转。');return;}
  const request=++board.turnRequest;
  const game=await api(`/games/${id}?turn=${turn}`);
  if(S.page!=='board'||S.board!==board||version!==S.routeVersion||request!==board.turnRequest)return;
  S.board={...board,game,turn:game.state.move_number,analysis:null,variation:null,autoAsking:false};renderBoard();
}

async function changeGame(path, body) {
  const board=S.board,id=board.game.id,version=S.routeVersion;
  if(board.mutating)throw new Error('上一项操作还没有完成，请稍等。');
  board.mutating=true;
  ++board.turnRequest;
  try {
    const game=await api(`/games/${id}/${path}`,{method:'POST',body});
    if(S.page!=='board'||S.board!==board||version!==S.routeVersion)return;
    S.board={...board,game,turn:game.moves.length,analysis:null,variation:null,report:game.review,mutating:false,autoAsking:false};renderBoard();
    if(path==='moves'&&game.mode==='teaching'&&game.status==='active'&&body.color!==game.player_color&&S.autoQuestions){
      const current=S.board;current.autoAsking=true;renderBoard();
      try{await analyzeBoard(current,false);}catch(error){if(S.page==='board'&&S.board===current&&version===S.routeVersion)toast('这手已保存，思考问题暂未生成：'+error.message);}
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

async function renderPractice(version) {
  const [puzzles,practice]=await Promise.all([api('/puzzles'),api('/practice')]);
  if(version!==S.routeVersion)return;
  S.puzzles=puzzles.items;
  $('#content').innerHTML=header('把一个想法，练熟一点。','先试一手，再看提示。做错也可以重新想。')+consentNotice()+
    `<div class="section-title"><h2>今天，先练基本功</h2><span class="pill">原创基础题</span></div><div class="grid3">${puzzles.items.map((p,i)=>`<button class="card action-card" data-action="puzzle" data-id="${h(p.id)}"><span class="step">${String(i+1).padStart(2,'0')}</span><h3>${h(p.title)}</h3><p>${h(p.category)} · ${p.size} 路局部练习</p><span class="arrow">↗</span></button>`).join('')}</div><p class="help-inline">${h(puzzles.notice)}</p>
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
    `<div class="metrics">${[['已记录棋局',d.total_games,'盘'],['一起完成复盘',d.reviewed_games,'盘'],['练习尝试',d.puzzle_attempts,'次'],['记录内的胜率',d.winrate===null?'—':Math.round(d.winrate*100)+'%',d.winrate===null?'至少 5 盘明确胜负后显示':`样本 ${d.result_sample_size} 盘`]].map(([title,note,unit])=>`<div class="metric"><span class="muted">${title}</span><strong>${note}</strong><p>${unit}</p></div>`).join('')}</div>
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
    <div class="stack"><section class="card privacy"><h2>隐私与使用说明</h2><p>本项目面向一个家庭使用。服务只保存昵称、棋谱、复盘、练习和手动填写的感受。使用自己的服务时，数据存放在自己的数据库。</p><p>分析在所配置的 KataGo 进程中进行。没有默认的广告、统计 SDK，也不要求九九围棋账号。不会上传聊天、通讯录、相册或其他 App 的数据。</p><p>网页访问密钥保存在这个浏览器中。不要在公共电脑上保存；完成后可清除连接密钥。部署者应妥善保护服务器和备份。</p><p>陪伴辅导先给思考问题，候选手由家长或孩子主动打开。也可以选择独立练习记谱，结束后再复盘。随着孩子恢复信心，可以关闭自动问题、减少提示，最后独立完成对局。</p><p>基础教学只解释可核实的局部现象；对手意图是推测，引擎评估也有局限。8 道内置题是基础训练，不是完整的五段课程。</p><p>删除家庭数据会同时清除棋谱、错题、练习、昵称与家长同意记录。已经自行导出的备份需要自己删除。</p></section><section class="card"><h2>数据自己保管</h2><p class="subtitle">建议定期导出备份。删除前再确认一次。</p><div class="spacer"></div><div class="stack">${btn('导出全部家庭数据','export-data','','full secondary')}${btn('清除这个浏览器的密钥','clear-token','','full secondary')}${btn('删除全部家庭数据','delete-data','','full danger')}</div></section></div></div>`;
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
    else if(action==='create-modal')createModal();
    else if(action==='import-modal')importModal();
    else if(action==='filter'){S.filter=button.dataset.filter;await renderGames(S.routeVersion);}
    else if(action==='open-game')go('board/'+button.dataset.id);
    else if(action==='demo'){const g=await api('/games/import',{method:'POST',body:{sgf:DEMO_SGF,mode:'review',player_color:'B'}});go('board/'+g.id);}
    else if(action==='jump')await loadTurn(Number(button.dataset.turn));
    else if(action==='play'){closeModal();await changeGame('moves',{color:S.board.game.state.next_player,x:Number(button.dataset.x),y:Number(button.dataset.y),expected_moves:S.board.game.moves.length});}
    else if(action==='pass'){if(confirm('确认停一手？这一步会写入棋谱。'))await changeGame('moves',{color:S.board.game.state.next_player,x:null,y:null,expected_moves:S.board.game.moves.length});}
    else if(action==='undo'){if(confirm('撤销棋谱最后一手？'))await changeGame('undo',{expected_moves:S.board.game.moves.length});}
    else if(action==='finish-modal')finishModal();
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
    }else if(action==='variation'){
      const board=S.board,turn=board.turn,version=S.routeVersion,c=board.analysis.candidates[Number(button.dataset.index)];
      const variation=await api(`/games/${board.game.id}/variation`,{method:'POST',body:{turn,coordinates:c.pv.slice(0,20)}});
      if(S.page==='board'&&S.board===board&&version===S.routeVersion&&board.turn===turn){board.variation=variation;board.variationIndex=0;renderBoard();}
    }else if(action==='pv-step'){S.board.variationIndex=Math.max(0,Math.min(S.board.variation.states.length-1,S.board.variationIndex+Number(button.dataset.delta)));renderBoard();}
    else if(action==='end-variation'){S.board.variation=null;renderBoard();}
    else if(action==='ai-move'){button.textContent='引擎正在思考…';await changeGame('ai-move',{expected_moves:S.board.game.moves.length});}
    else if(action==='export-sgf'){
      const id=S.board.game.id;
      const token=localStorage.getItem('go-coach-token')||'';
      const r=await fetch(API+`/games/${id}/sgf`,{headers:token?{Authorization:'Bearer '+token}:{}});
      if(!r.ok)throw new Error('导出失败，请检查连接。');
      download('棋谱_'+id.slice(0,8)+'.sgf',await r.text(),'application/x-go-sgf;charset=utf-8');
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
  finally{if(button.isConnected){button.disabled=false;button.innerHTML=originalMarkup;}}
});

document.addEventListener('submit',async event=>{
  const form=event.target.closest('[data-form]');if(!form)return;event.preventDefault();
  const submit=form.querySelector('[type="submit"]');if(submit.disabled)return;submit.disabled=true;
  const data=Object.fromEntries(new FormData(form));
  try{
    if(form.dataset.form==='create'){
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
  if(event.target.id==='auto-questions'){
    S.autoQuestions=event.target.checked;localStorage.setItem('go-coach-auto-questions',String(S.autoQuestions));
    if(!S.autoQuestions&&S.board?.autoAsking){S.board.analysisRequest=(S.board.analysisRequest||0)+1;S.board.autoAsking=false;renderBoard();}
  }
  if(event.target.id==='turn-slider'){try{await loadTurn(Number(event.target.value));}catch(error){toast(error.message);}}
  if(event.target.id==='sgf-file'){
    const file=event.target.files?.[0];if(!file)return;
    if(file.size>262144){toast('棋谱超过 256 KB，请选择单局 SGF。');event.target.value='';return;}
    try{const bytes=await file.arrayBuffer();const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);$('#sgf-text').value=text;toast('文件已读取，请确认执棋颜色后导入。');}
    catch{toast('无法按 UTF-8 读取。请先将原棋谱另存为 UTF-8，再导入。');}
  }
});

$('#modal').addEventListener('click',event=>{if(event.target===$('#modal'))closeModal();});
$('#modal').addEventListener('cancel',()=>{S.puzzle=null;});
window.addEventListener('hashchange',route);
window.addEventListener('beforeunload',()=>clearTimeout(S.jobTimer));
refreshHealth();
route();
