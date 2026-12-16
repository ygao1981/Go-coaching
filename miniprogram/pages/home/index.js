const api = require('../../utils/api');
const view = require('../../utils/presentation');

Page({
  data: { loading: true, error: '', profile: null, dashboard: null, recent: [], engineLabel: '', recommendation: '' },
  onShow() { this.load(); },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()); },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const [health, profile, dashboard] = await Promise.all([api.request('/health'), api.request('/profile'), api.request('/dashboard')]);
      getApp().globalData.profile = profile;
      this.setData({
        health, profile, dashboard,
        rankLabel: view.rankText(profile.rank),
        recent: (dashboard.recent_games || []).slice(0, 2).map(view.gameView),
        engineLabel: view.engineText(health.engine),
        recommendation: view.textOf(dashboard.recommendation, '今天选一盘旧棋，只复盘三个地方。把一处想明白，就有收获。')
      });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ loading: false }); }
  },
  openGames() { wx.switchTab({ url: '/pages/games/index' }); },
  openCompanion() { getApp().globalData.newGameMode = 'teaching'; getApp().globalData.newGamePanel = null; wx.switchTab({ url: '/pages/games/index' }); },
  openReview() { getApp().globalData.newGameMode = 'review'; getApp().globalData.newGamePanel = null; wx.switchTab({ url: '/pages/games/index' }); },
  openImport() { getApp().globalData.newGameMode = null; getApp().globalData.newGamePanel = 'import'; wx.switchTab({ url: '/pages/games/index' }); },
  openPractice() { wx.switchTab({ url: '/pages/practice/index' }); },
  openSettings() { wx.switchTab({ url: '/pages/settings/index' }); },
  openBoard(event) { wx.navigateTo({ url: '/pages/board/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) }); }
});
