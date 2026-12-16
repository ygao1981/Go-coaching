const api = require('../../utils/api');
const view = require('../../utils/presentation');
const SIZE_OPTIONS = [19, 13, 9];
const RULE_OPTIONS = ['chinese', 'japanese', 'aga'];
const MODE_OPTIONS = ['teaching', 'review', 'record'];

Page({
  data: {
    loading: true, saving: false, error: '', formError: '', games: [], shownGames: [], filter: 'all',
    panel: '', title: '', sizeIndex: 0, sizeLabels: ['19 路', '13 路', '9 路'],
    ruleIndex: 0, ruleLabels: ['中国规则（位置重复限制）', '日本规则（简单劫）', 'AGA 规则'],
    modeIndex: 0, modeLabels: ['陪伴辅导 · 同步记谱与逐手提问', '回看复盘 · 补录历史对局', '独立练习记谱 · 自己下，结束后看'],
    colorIndex: 0, colorLabels: ['黑棋', '白棋'], komi: '7.5',
    sgfText: '', sgfFilename: '', importColorIndex: 0, privacyVisible: false
  },
  onLoad() {
    this._privacyHandler = resolve => { this._privacyResolve = resolve; this.setData({ privacyVisible: true }); };
  },
  onShow() {
    if (wx.onNeedPrivacyAuthorization) wx.onNeedPrivacyAuthorization(this._privacyHandler);
    const requestedMode = getApp().globalData.newGameMode;
    if (MODE_OPTIONS.includes(requestedMode)) {
      this.setData({ panel: 'create', modeIndex: MODE_OPTIONS.indexOf(requestedMode), sizeIndex: 0, formError: '' });
      getApp().globalData.newGameMode = null;
    } else if (getApp().globalData.newGamePanel === 'import') {
      this.setData({ panel: 'import', formError: '' });
    }
    getApp().globalData.newGamePanel = null;
    this.load();
  },
  onHide() {
    if (wx.offNeedPrivacyAuthorization) wx.offNeedPrivacyAuthorization(this._privacyHandler);
    if (this._privacyResolve) this.rejectPrivacy();
  },
  onUnload() { this.onHide(); },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()); },
  async load() {
    this.setData({ loading: true, error: '' });
    try { const result = await api.request('/games'); this.setData({ games: (result.items || []).map(view.gameView) }); this.filterGames(); }
    catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ loading: false }); }
  },
  filterGames() {
    this.setData({ shownGames: this.data.games.filter(game => this.data.filter === 'all' || game.status === this.data.filter) });
  },
  setFilter(event) { this.setData({ filter: event.currentTarget.dataset.value }); this.filterGames(); },
  openPanel(event) { this.setData({ panel: event.currentTarget.dataset.panel, formError: '' }); },
  closePanel() { this.setData({ panel: '', formError: '' }); },
  input(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
  select(event) { this.setData({ [event.currentTarget.dataset.field]: Number(event.detail.value) }); },
  async createGame() {
    if (this.data.saving) return;
    this.setData({ saving: true, formError: '' });
    try {
      if (!(await api.ensureConsent())) return;
      const mode = MODE_OPTIONS[this.data.modeIndex];
      const komi = Number(this.data.komi);
      if (this.data.komi.trim() === '' || !Number.isFinite(komi) || komi < -100 || komi > 100) throw new Error('请填写有效贴目（-100 到 100 目）。中国规则常见贴 7.5 目，请以实际对局为准。');
      if (!Number.isInteger(komi * 2)) throw new Error('贴目请填整数或半目。若平台写的是 3.75 子，请先确认应填 7.5 目，不能直接按 3.75 目导入。');
      const game = await api.request('/games', { method: 'POST', data: {
        title: this.data.title.trim() || (new Date().getMonth() + 1) + '月' + new Date().getDate() + '日的棋谱',
        size: SIZE_OPTIONS[this.data.sizeIndex], rules: RULE_OPTIONS[this.data.ruleIndex], komi, mode,
        player_color: this.data.colorIndex === 0 ? 'B' : 'W', black_name: '', white_name: ''
      } });
      this.setData({ panel: '', title: '' });
      wx.navigateTo({ url: '/pages/board/index?id=' + encodeURIComponent(game.id) });
    } catch (error) { this.setData({ formError: error.message }); }
    finally { this.setData({ saving: false }); }
  },
  async chooseFile() {
    this.setData({ formError: '' });
    try {
      if (!(await api.ensureConsent())) return;
      if (wx.requirePrivacyAuthorize) await new Promise((resolve, reject) => wx.requirePrivacyAuthorize({
        success: resolve, fail: () => reject(new Error('尚未同意文件导入权限。你仍可以把 SGF 文本粘贴到下面。'))
      }));
      const result = await new Promise((resolve, reject) => wx.chooseMessageFile({
        count: 1, type: 'file', extension: ['sgf'], success: resolve,
        fail: error => /cancel/i.test(error.errMsg || '') ? resolve(null) : reject(new Error('未能选择文件。可先把 SGF 发到微信文件传输助手，再重新选择。'))
      }));
      if (!result) return;
      const file = result.tempFiles[0];
      if (file.size > 262144) throw new Error('棋谱文件超过 256 KB，请选择单盘 SGF 文件。');
      const content = await new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
        filePath: file.path, encoding: 'utf8', success: result => resolve(result.data),
        fail: () => reject(new Error('无法读取这个文件，请确认它是 UTF-8 编码的 SGF 文本。'))
      }));
      this.setData({ sgfText: String(content).replace(/^\uFEFF/, ''), sgfFilename: file.name || '已选择 SGF' });
    } catch (error) { this.setData({ formError: error.message }); }
  },
  agreePrivacy() {
    if (this._privacyResolve) this._privacyResolve({ buttonId: 'agree-privacy', event: 'agree' });
    this._privacyResolve = null; this.setData({ privacyVisible: false });
  },
  rejectPrivacy() {
    if (this._privacyResolve) this._privacyResolve({ event: 'disagree' });
    this._privacyResolve = null; this.setData({ privacyVisible: false });
  },
  openPrivacy() { wx.navigateTo({ url: '/pages/privacy/index' }); },
  async importGame() {
    if (this.data.saving) return;
    this.setData({ saving: true, formError: '' });
    try {
      if (!(await api.ensureConsent())) return;
      const sgf = this.data.sgfText.trim().replace(/^\uFEFF/, '');
      if (!sgf.startsWith('(')) throw new Error('请先选择 SGF 文件，或粘贴以“(;”开头的完整棋谱文本。');
      if (sgf.length > 262144) throw new Error('棋谱文本过长，请只导入一盘棋。');
      const game = await api.request('/games/import', { method: 'POST', data: {
        sgf, mode: 'review', player_color: this.data.importColorIndex === 0 ? 'B' : 'W'
      } });
      this.setData({ panel: '', sgfText: '', sgfFilename: '' });
      wx.navigateTo({ url: '/pages/board/index?id=' + encodeURIComponent(game.id) });
    } catch (error) { this.setData({ formError: error.message }); }
    finally { this.setData({ saving: false }); }
  },
  openBoard(event) { wx.navigateTo({ url: '/pages/board/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) }); },
  openSettings() { wx.switchTab({ url: '/pages/settings/index' }); },
  async deleteGame(event) {
    if (!(await api.confirm('删除后，这盘棋及其复盘记录将无法恢复。需要保留时，请先在棋盘页导出 SGF。', '删除这盘棋？'))) return;
    try { await api.request('/games/' + encodeURIComponent(event.currentTarget.dataset.id), { method: 'DELETE' }); await this.load(); }
    catch (error) { this.setData({ error: error.message }); }
  }
});
