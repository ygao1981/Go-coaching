const api = require('../../utils/api');
const view = require('../../utils/presentation');

Page({
  data: { tab: 'puzzles', loading: true, error: '', puzzles: [], practice: [] },
  onShow() { this.load(); },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()); },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const [puzzles, practice] = await Promise.all([api.request('/puzzles'), api.request('/practice')]);
      this.setData({ puzzles: puzzles.items || [], practice: (practice.items || []).map(item => Object.assign({}, item, { dateLabel: view.dateText(item.created_at) })) });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ loading: false }); }
  },
  setTab(event) { this.setData({ tab: event.currentTarget.dataset.tab }); },
  openPuzzle(event) { wx.navigateTo({ url: '/pages/puzzle/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) }); },
  openPractice(event) {
    const item = this.data.practice.find(row => row.id === event.currentTarget.dataset.id);
    if (item) wx.navigateTo({ url: '/pages/board/index?id=' + encodeURIComponent(item.game_id) + '&turn=' + item.turn });
  },
  async remove(event) {
    if (!(await api.confirm('这条局面提醒会从回练本移除，原棋谱仍然保留。', '移除这条提醒？'))) return;
    try { await api.request('/practice/' + encodeURIComponent(event.currentTarget.dataset.id), { method: 'DELETE' }); this.load(); }
    catch (error) { this.setData({ error: error.message }); }
  },
  openGames() { wx.switchTab({ url: '/pages/games/index' }); },
  openSettings() { wx.switchTab({ url: '/pages/settings/index' }); }
});
