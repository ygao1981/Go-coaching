const api = require('../../utils/api');
const view = require('../../utils/presentation');
const JOBS_KEY = 'go-coaching.review-jobs';
const AUTO_QUESTIONS_KEY = 'go-coaching.auto-questions';
const RESULT_VALUES = ['', 'B+R', 'W+R', '0', 'custom'];
const MOOD_VALUES = ['calm', 'happy', 'frustrated', 'tired'];

Page({
  data: {
    id: '', game: null, state: null, turn: 0, total: 0, loading: true, busy: false, error: '',
    recordOnly: false, canPlay: false, pending: null, markers: [],
    analysis: null, analysisLoading: false, revealed: false, autoQuestions: false, analysisAutomatic: false,
    report: null, reportItems: [], reportExpanded: false, reviewLoading: false, reviewProgress: '', cancelRequested: false,
    previewActive: false, previewIndex: 0, previewTotal: 0, previewNotice: '', previewLoading: false,
    finishVisible: false, resultIndex: 0, resultLabels: ['暂不填写结果', '黑棋中盘胜（白棋认输）', '白棋中盘胜（黑棋认输）', '和棋', '按实际结果填写'],
    resultCustom: '', reflection: '', moodIndex: 0, moodLabels: ['平静', '开心', '有点失落', '有点累'], note: ''
  },
  onLoad(options) {
    this._initialTurn = options.turn === undefined ? undefined : Math.max(0, Number(options.turn) || 0);
    let autoQuestions = false;
    try { autoQuestions = wx.getStorageSync(AUTO_QUESTIONS_KEY) === true; } catch (_) { /* Default is off. */ }
    this.setData({ id: options.id || '', autoQuestions });
  },
  onShow() {
    this._visible = true;
    const turn = this.data.game ? this.data.turn : this._initialTurn;
    this.load(turn).then(() => this.resumeJob());
  },
  onHide() { this._visible = false; clearTimeout(this._pollTimer); },
  onUnload() { this._unloaded = true; this.onHide(); },
  async load(turn) {
    const version = (this._loadVersion || 0) + 1; this._loadVersion = version;
    this._analysisVersion = (this._analysisVersion || 0) + 1;
    this.setData({ loading: true, error: '', pending: null, previewActive: false, analysisLoading: false });
    try {
      const path = '/games/' + encodeURIComponent(this.data.id) + (Number.isInteger(turn) ? '?turn=' + turn : '');
      const game = await api.request(path);
      if (version !== this._loadVersion || this._unloaded) return;
      this.applyGame(game);
    } catch (error) {
      if (version === this._loadVersion && !this._unloaded) {
        this.setData({ error: error.message });
        if (error.status === 404) this.setData({ game: null, state: null, canPlay: false });
      }
    }
    finally { if (version === this._loadVersion && !this._unloaded) this.setData({ loading: false }); }
  },
  applyGame(game) {
    this._analysisVersion = (this._analysisVersion || 0) + 1;
    const state = game.state; const turn = state.move_number; const total = (game.moves || []).length;
    const report = view.reportView(game.review);
    const recordOnly = game.mode === 'record' && game.status === 'active';
    this._previewStates = [];
    this.setData({
      game: view.gameView(game), state, turn, total, recordOnly,
      canPlay: game.status === 'active' && turn === total && !this.data.reviewLoading,
      pending: null, markers: [], analysis: null, analysisLoading: false, analysisAutomatic: false, revealed: false, previewActive: false,
      report, reportItems: report ? report.items.slice(0, this.data.reportExpanded ? report.items.length : 3) : [],
      warnings: (game.warnings || []).map(item => view.textOf(item)),
      nextPlayerLabel: state.next_player === 'B' ? '黑棋' : '白棋',
      lastMoveLabel: state.last_move ? view.coordinate(state.last_move.x, state.last_move.y, game.size) : '初始局面'
    });
  },
  onPoint(event) {
    if (!this.data.canPlay || this.data.previewActive || this.data.busy) return;
    const { x, y } = event.detail;
    if (this.data.state.board[y][x]) { wx.showToast({ title: '这里已经有棋子', icon: 'none' }); return; }
    this.setData({ pending: { x, y, color: this.data.state.next_player, label: view.coordinate(x, y, this.data.game.size) } });
  },
  cancelPending() { this.setData({ pending: null }); },
  async placePending() {
    if (!this.data.pending || !this.data.canPlay || this.data.busy) return;
    await this.move(this.data.pending.x, this.data.pending.y);
  },
  async pass() {
    if (!this.data.canPlay || this.data.busy) return;
    if (!(await api.confirm('记录当前一方停一手。程序会切换到另一方；是否终局仍由你确认。', '停一手？'))) return;
    await this.move(null, null);
  },
  async move(x, y) {
    const playedColor = this.data.state.next_player;
    let savedGame = null;
    this.setData({ busy: true, error: '' });
    try {
      const game = await api.request('/games/' + this.data.id + '/moves', { method: 'POST', data: {
        color: playedColor, x, y, expected_moves: this.data.total
      } });
      this.applyGame(game);
      savedGame = game;
    } catch (error) {
      if (error.status === 409) await this.load();
      this.setData({ error: error.message });
    } finally { this.setData({ busy: false }); }
    if (savedGame && savedGame.mode === 'teaching' && savedGame.status === 'active' &&
      playedColor !== savedGame.player_color && this.data.autoQuestions && this._visible !== false && !this._unloaded) {
      await this.requestAnalysis(false, true);
    }
  },
  async undo() {
    if (!this.data.canPlay || this.data.busy || !this.data.total) return;
    if (!(await api.confirm('将删除末手记录。同步平板记谱时，可用它纠正录错的一手。', '撤销末手？'))) return;
    this.setData({ busy: true, error: '' });
    try { this.applyGame(await api.request('/games/' + this.data.id + '/undo', { method: 'POST', data: { expected_moves: this.data.total } })); }
    catch (error) { if (error.status === 409) await this.load(); this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  async step(event) {
    if (this.data.loading || this.data.busy) return;
    const action = event.currentTarget.dataset.step;
    let turn = this.data.turn;
    if (action === 'first') turn = 0;
    else if (action === 'last') turn = this.data.total;
    else turn += Number(action);
    await this.load(Math.max(0, Math.min(this.data.total, turn)));
  },
  onSlider(event) { if (!this.data.busy) this.load(Number(event.detail.value)); },
  toggleAutoQuestions(event) {
    if (!this.data.game || this.data.game.mode !== 'teaching') return;
    const enabled = event.detail.value === true;
    wx.setStorageSync(AUTO_QUESTIONS_KEY, enabled);
    this.setData({ autoQuestions: enabled });
    if (!enabled && this.data.analysisAutomatic) {
      this._analysisVersion = (this._analysisVersion || 0) + 1;
      this.setData({ analysis: null, analysisLoading: false, analysisAutomatic: false, revealed: false, markers: [] });
    }
  },
  ask(event) {
    return this.requestAnalysis(event.currentTarget.dataset.reveal === 'true', false);
  },
  async requestAnalysis(reveal, automatic = false) {
    if (this.data.analysisLoading || this.data.recordOnly || this.data.previewActive) return;
    if (automatic && (!this.data.autoQuestions || !this.data.game || this.data.game.mode !== 'teaching')) return;
    if (automatic) reveal = false;
    const turn = this.data.turn; const version = (this._analysisVersion || 0) + 1; this._analysisVersion = version;
    this.setData({ analysisLoading: true, analysisAutomatic: automatic, error: '' });
    try {
      const response = await api.request('/games/' + this.data.id + '/analysis', { method: 'POST', data: { turn, reveal }, timeout: 90000 });
      if (this.data.turn !== turn || version !== this._analysisVersion || this._unloaded || (automatic && !this.data.autoQuestions)) return;
      const analysis = view.analysisView(response, this.data.game.size);
      const markers = reveal ? analysis.candidates.filter(c => c.move && c.move.x !== null && c.move.y !== null).map(c => ({ x: c.move.x, y: c.move.y, label: c.label })) : [];
      this.setData({ analysis, revealed: reveal, markers });
    } catch (error) {
      if (!this._unloaded && version === this._analysisVersion && (!automatic || this.data.autoQuestions)) this.setData({ error: error.message });
    }
    finally { if (!this._unloaded && version === this._analysisVersion) this.setData({ analysisLoading: false }); }
  },
  async preview(event) {
    if (this.data.previewLoading || this.data.recordOnly) return;
    const candidate = this.data.analysis.candidates[Number(event.currentTarget.dataset.index)];
    if (!candidate) return;
    let coordinates = (candidate.pv || []).filter(item => typeof item === 'string').slice(0, 16);
    if (!coordinates.length && candidate.coordinate) coordinates = [candidate.coordinate];
    if (!coordinates.length) return;
    const turn = this.data.turn; const loadVersion = this._loadVersion;
    this.setData({ previewLoading: true, error: '' });
    try {
      const result = await api.request('/games/' + this.data.id + '/variation', { method: 'POST', data: { turn: this.data.turn, coordinates } });
      if (this._unloaded || turn !== this.data.turn || loadVersion !== this._loadVersion) return;
      this._previewStates = result.states;
      this.setData({ previewActive: true, previewIndex: 0, previewTotal: result.states.length - 1, previewNotice: result.notice, pending: null, markers: [], state: result.states[0] });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ previewLoading: false }); }
  },
  previewStep(event) {
    const index = Math.max(0, Math.min(this.data.previewTotal, this.data.previewIndex + Number(event.currentTarget.dataset.step)));
    this.setData({ previewIndex: index, state: this._previewStates[index] });
  },
  closePreview() {
    const markers = this.data.analysis && this.data.revealed ? this.data.analysis.candidates.filter(c => c.move && c.move.x !== null).map(c => ({ x: c.move.x, y: c.move.y, label: c.label })) : [];
    this.setData({ previewActive: false, state: this.data.game.state, markers });
  },
  async fork() {
    if (this.data.recordOnly || this.data.busy) return;
    if (!(await api.confirm('从当前局面创建一盘独立的试下棋谱。你可以尝试别的下法，原棋谱会保留。', '从这里试下？'))) return;
    this.setData({ busy: true, error: '' });
    try {
      if (!(await api.ensureConsent())) return;
      const game = await api.request('/games/' + this.data.id + '/fork', { method: 'POST', data: { turn: this.data.turn, title: '第 ' + this.data.turn + ' 手 · 换一种下法' } });
      wx.redirectTo({ url: '/pages/board/index?id=' + encodeURIComponent(game.id) });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  async aiMove() {
    if (!this.data.canPlay || this.data.game.mode !== 'teaching' || this.data.busy || this.data.previewActive) return;
    if (!(await api.confirm('请 KataGo 在这份练习棋谱中下一手。如果正在同步平板对局，请按平板真实落子记录；尝试其他应手可先点“从这里试下”。', '让 AI 在练习棋谱落子？'))) return;
    this.setData({ busy: true, error: '' });
    try { this.applyGame(await api.request('/games/' + this.data.id + '/ai-move', { method: 'POST', data: { expected_moves: this.data.total }, timeout: 90000 })); }
    catch (error) { if (error.status === 409) await this.load(); this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  input(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
  select(event) { this.setData({ [event.currentTarget.dataset.field]: Number(event.detail.value) }); },
  toggleFinish() { this.setData({ finishVisible: !this.data.finishVisible, error: '' }); },
  async finish() {
    if (this.data.busy) return;
    let result = RESULT_VALUES[this.data.resultIndex];
    if (result === 'custom') result = this.data.resultCustom.trim();
    if (result && !/^(?:[BW]\+(?:R|T|F|[0-9]+(?:\.[05])?)|0|Draw|Void|Unknown)$/.test(result)) {
      this.setData({ error: '请填写 B+R、W+R、B+3.5、W+3.5、0，或选择暂不填写。B 是黑棋，W 是白棋。' }); return;
    }
    if (!(await api.confirm('请确认对局已经结束，或者已按回放补录完毕。保存后，这盘棋不再新增落子，可以整理整盘复盘。', '结束并保存？'))) return;
    this.setData({ busy: true, error: '' });
    try {
      this.applyGame(await api.request('/games/' + this.data.id + '/finish', { method: 'POST', data: { result, reflection: this.data.reflection, mood: MOOD_VALUES[this.data.moodIndex] } }));
      this.setData({ finishVisible: false }); wx.showToast({ title: '已保存，慢慢复盘', icon: 'none' });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  async savePractice() {
    if (this.data.recordOnly || this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      if (!(await api.ensureConsent())) return;
      await api.request('/practice', { method: 'POST', data: { game_id: this.data.id, turn: this.data.turn, note: this.data.note.trim() || '先找对手的威胁，再想两个应对办法。' } });
      wx.showToast({ title: '已加入回练本', icon: 'success' });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  storedJobs() { try { return wx.getStorageSync(JOBS_KEY) || {}; } catch (_) { return {}; } },
  saveJob(id) {
    const jobs = this.storedJobs();
    if (id) jobs[this.data.id] = id; else delete jobs[this.data.id];
    wx.setStorageSync(JOBS_KEY, jobs);
  },
  resumeJob() {
    const job = this.storedJobs()[this.data.id];
    if (job) { this._jobId = job; this.setData({ reviewLoading: true, canPlay: false }); this.pollJob(); }
  },
  async startReview() {
    if (this.data.recordOnly || this.data.busy) return;
    if (this._jobId && this.data.reviewLoading) { this.pollJob(); return; }
    const choice = await new Promise(resolve => wx.showActionSheet({
      itemList: ['快速复盘 · 最多 12 个己方局面', '完整复盘 · 全部己方着法（较慢）'],
      success: result => resolve(result.tapIndex), fail: () => resolve(-1)
    }));
    if (choice === -1) return;
    this.setData({ reviewLoading: true, canPlay: false, cancelRequested: false, reviewProgress: '正在排队…', error: '' });
    try {
      const result = await api.request('/games/' + this.data.id + '/review', { method: 'POST', data: { max_positions: 12, scope: choice === 1 ? 'full' : 'quick' } });
      this._jobId = result.job_id || result.id; this.saveJob(this._jobId);
      this.pollJob();
    } catch (error) { this.setData({ reviewLoading: false, error: error.message, canPlay: this.data.game.status === 'active' && this.data.turn === this.data.total }); }
  },
  async cancelReview() {
    if (!this._jobId || this.data.cancelRequested) return;
    this.setData({ cancelRequested: true, error: '' });
    try {
      await api.request('/jobs/' + encodeURIComponent(this._jobId) + '/cancel', { method: 'POST' });
      this.setData({ reviewProgress: '已请求取消，当前局面处理结束后停止。' });
      this.pollJob();
    } catch (error) { this.setData({ cancelRequested: false, error: error.message }); }
  },
  async pollJob() {
    clearTimeout(this._pollTimer);
    if (!this._jobId || !this._visible || this._polling) return;
    this._polling = true;
    try {
      const job = await api.request('/jobs/' + encodeURIComponent(this._jobId));
      if (this._unloaded) return;
      if (job.status === 'done') {
        const report = view.reportView(job.report);
        this.saveJob(null); this._jobId = null;
        this.setData({ report, reportItems: report ? report.items.slice(0, 3) : [], reportExpanded: false, reviewLoading: false, reviewProgress: '', canPlay: this.data.game.status === 'active' && this.data.turn === this.data.total });
      } else if (job.status === 'cancelled') {
        this.saveJob(null); this._jobId = null;
        this.setData({ reviewLoading: false, cancelRequested: false, reviewProgress: '', canPlay: this.data.game.status === 'active' && this.data.turn === this.data.total });
        wx.showToast({ title: '本次复盘已取消', icon: 'none' });
      } else if (job.status === 'failed') {
        this.saveJob(null); this._jobId = null;
        this.setData({ reviewLoading: false, error: view.textOf(job.error, '这次复盘没有完成，请稍后重试。'), canPlay: this.data.game.status === 'active' && this.data.turn === this.data.total });
      } else {
        this.setData({ reviewProgress: this.data.cancelRequested ? '已请求取消，当前局面处理结束后停止。' : job.status === 'queued' ? '正在排队…' : '正在整理 ' + job.progress + ' / ' + job.total + ' 个局面' });
        if (this._visible) this._pollTimer = setTimeout(() => this.pollJob(), 2000);
      }
    } catch (error) {
      if (error.status === 404) { this.saveJob(null); this._jobId = null; if (!this._unloaded) this.setData({ reviewLoading: false }); }
      if (!this._unloaded) this.setData({ error: error.message + (this._jobId ? ' 复盘任务仍保留，重新打开此页可继续查看。' : '') });
      if (this._visible && this._jobId) this._pollTimer = setTimeout(() => this.pollJob(), 6000);
    } finally { this._polling = false; }
  },
  expandReport() {
    const expanded = !this.data.reportExpanded;
    this.setData({ reportExpanded: expanded, reportItems: this.data.report.items.slice(0, expanded ? this.data.report.items.length : 3) });
  },
  reportPoint(event) { this.load(Number(event.currentTarget.dataset.turn)).then(() => wx.pageScrollTo({ scrollTop: 0, duration: 200 })); },
  async exportGame() {
    this.setData({ error: '' });
    try {
      const choice = await new Promise(resolve => wx.showActionSheet({ itemList: ['复制 SGF 文本', '导出并发送 SGF 文件'], success: result => resolve(result.tapIndex), fail: () => resolve(-1) }));
      if (choice === -1) return;
      const text = await api.request('/games/' + this.data.id + '/sgf', { raw: true });
      if (choice === 0) await api.copyText(text);
      else await api.writeFileAndShare('game_' + this.data.id + '.sgf', text);
    } catch (error) { this.setData({ error: error.message }); }
  },
  openSettings() { wx.switchTab({ url: '/pages/settings/index' }); }
});
