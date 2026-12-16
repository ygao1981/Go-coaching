const api = require('../../utils/api');
const view = require('../../utils/presentation');

Page({
  data: { loading: true, error: '', dashboard: null, profile: null, focus: [], moods: [], winrateLabel: '—', recent: [],
    stages: [
      { title: '三级到一级附近', detail: '少漏看叫吃，检查断点，形成落子前数气的习惯。' },
      { title: '一级到初段附近', detail: '练基本死活，判断轻重，比较局部收益与全盘方向。' },
      { title: '初段到三段附近', detail: '计算攻防变化，寻找关键次序，复盘中盘选择。' },
      { title: '三段到五段附近', detail: '加强复杂计算、官子效率和稳定性，结合有经验老师的指导。' }
    ]
  },
  onShow() { this.load(); },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()); },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const [dashboard, profile] = await Promise.all([api.request('/dashboard'), api.request('/profile')]);
      const focus = (dashboard.focus || []).map(item => ({ title: view.textOf(item), count: item.count || 0 }));
      const moodNames = { calm: '平静', happy: '开心', frustrated: '失落', tired: '有点累' };
      const moods = Object.keys(dashboard.moods || {}).map(key => ({ label: moodNames[key] || '未填写', count: dashboard.moods[key] }));
      this.setData({ dashboard, profile, focus, moods, rankLabel: view.rankText(profile.rank),
        recommendation: view.textOf(dashboard.recommendation),
        winrateLabel: dashboard.winrate == null ? '—' : Math.round(dashboard.winrate * 100) + '%',
        recent: (dashboard.recent_games || []).slice(0, 5).map(view.gameView)
      });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ loading: false }); }
  },
  openSettings() { wx.switchTab({ url: '/pages/settings/index' }); },
  openPractice() { wx.switchTab({ url: '/pages/practice/index' }); },
  openBoard(event) { wx.navigateTo({ url: '/pages/board/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) }); }
});
