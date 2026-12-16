const api = require('../../utils/api');
const view = require('../../utils/presentation');
const RANKS = ['beginner', '10k', '5k', '3k', '1k', '1d', '3d', '5d'];
const MINUTES = [5, 10, 15, 20, 30, 45, 60];

Page({
  data: {
    server: '', token: '', showToken: false, loading: false, saving: false, error: '', message: '', health: null, profileLoaded: false,
    nickname: '小棋手', rankIndex: 3, rankLabels: ['入门', '10级', '5级', '3级', '1级', '1段', '3段', '5段'],
    minuteIndex: 2, minuteValues: MINUTES, minuteLabels: ['5 分钟', '10 分钟', '15 分钟', '20 分钟', '30 分钟', '45 分钟', '60 分钟'],
    goal: '稳住节奏，学会自己想棋', guardianConsent: false, engineLabel: '', engineMessage: ''
  },
  onShow() {
    const config = api.getConfig();
    const signature = config.server + '\n' + config.token;
    if (this._configSignature === signature) return;
    this._configSignature = signature;
    this.setData({ server: config.server, token: config.token }); this.load();
  },
  input(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
  select(event) { this.setData({ [event.currentTarget.dataset.field]: Number(event.detail.value) }); },
  consentChange(event) { this.setData({ guardianConsent: event.detail.value.includes('agree') }); },
  toggleToken() { this.setData({ showToken: !this.data.showToken }); },
  async load() {
    this.setData({ loading: true, error: '', profileLoaded: false });
    try {
      const [health, profile] = await Promise.all([api.request('/health'), api.request('/profile')]);
      getApp().globalData.profile = profile;
      const rankIndex = RANKS.indexOf(profile.rank);
      const minuteValues = MINUTES.includes(profile.daily_minutes) ? MINUTES.slice() : [...MINUTES, profile.daily_minutes].sort((a, b) => a - b);
      const minuteIndex = minuteValues.indexOf(profile.daily_minutes);
      this.setData({
        health, nickname: profile.nickname, rankIndex: rankIndex >= 0 ? rankIndex : 3,
        minuteIndex: minuteIndex >= 0 ? minuteIndex : 2, minuteValues, minuteLabels: minuteValues.map(n => n + ' 分钟'), goal: profile.goal, guardianConsent: !!profile.guardian_consent,
        profileLoaded: true, engineLabel: view.engineText(health.engine),
        engineMessage: view.textOf(health.engine && health.engine.message, '尚未提供引擎状态。')
      });
    } catch (error) { this.setData({ error: error.message, health: null }); }
    finally { this.setData({ loading: false }); }
  },
  async saveConnection() {
    if (this.data.loading) return;
    this.setData({ error: '', message: '' });
    try {
      const config = api.saveConfig(this.data.server, this.data.token);
      this._configSignature = config.server + '\n' + config.token;
      this.setData({ server: config.server });
      getApp().globalData.profile = null;
      await this.load();
      if (!this.data.error) this.setData({ message: '连接成功。请继续确认下面的学习档案和隐私选项。' });
    } catch (error) { this.setData({ error: error.message }); }
  },
  async saveProfile() {
    if (this.data.saving || !this.data.profileLoaded) return;
    this.setData({ saving: true, error: '', message: '' });
    try {
      const nickname = this.data.nickname.trim();
      if (!nickname) throw new Error('请填写一个昵称，不必使用孩子的真实姓名。');
      const profile = await api.request('/profile', { method: 'PUT', data: {
        nickname, rank: RANKS[this.data.rankIndex], daily_minutes: this.data.minuteValues[this.data.minuteIndex],
        goal: this.data.goal.trim(), guardian_consent: this.data.guardianConsent
      } });
      getApp().globalData.profile = profile;
      this.setData({ message: this.data.guardianConsent ? '学习档案已保存，可以开始录谱和练习。' : '设置已保存。尚未同意保存学习数据，新增棋谱和练习将暂停。' });
      wx.showToast({ title: '设置已保存', icon: 'success' });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ saving: false }); }
  },
  openPrivacy() { wx.navigateTo({ url: '/pages/privacy/index' }); },
  async exportData() {
    if (this.data.saving) return;
    if (!(await api.confirm('导出文件包含孩子的棋谱、昵称和练习记录。请由家长保存，并确认发送对象。', '导出家庭学习数据？'))) return;
    this.setData({ saving: true, error: '' });
    try {
      const data = await api.request('/export');
      const text = JSON.stringify(data, null, 2);
      const choice = await new Promise(resolve => wx.showActionSheet({ itemList: ['导出并发送 JSON 文件', '复制 JSON 文本'], success: result => resolve(result.tapIndex), fail: () => resolve(-1) }));
      if (choice === 0) await api.writeFileAndShare('go_coaching_family_' + new Date().toISOString().slice(0, 10) + '.json', text);
      else if (choice === 1) await api.copyText(text);
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ saving: false }); }
  },
  async clearData() {
    if (this.data.saving) return;
    if (!(await api.confirm('这会清空当前家庭服务器上的所有棋谱、复盘、练习和学习档案。操作无法撤销。请先导出需要保留的数据。', '清空全部学习数据？'))) return;
    const typed = await new Promise(resolve => wx.showModal({
      title: '再次确认清空', content: '请输入 DELETE，确认清空当前家庭服务器。', editable: true, placeholderText: 'DELETE', confirmText: '清空数据', confirmColor: '#9A4637',
      success: result => resolve(result.confirm ? result.content : ''), fail: () => resolve('')
    }));
    if (typed !== 'DELETE') { wx.showToast({ title: '已取消清空', icon: 'none' }); return; }
    this.setData({ saving: true, error: '' });
    try {
      await api.request('/data', { method: 'DELETE', data: { confirm: 'DELETE' } });
      wx.removeStorageSync('go-coaching.review-jobs'); getApp().globalData.profile = null;
      await this.load();
      this.setData({ message: '服务器中的学习数据已清空。你曾导出或发送的文件，需要在相应位置自行删除。' });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ saving: false }); }
  },
  async forgetKey() {
    if (!(await api.confirm('只清除此设备保存的访问密钥，服务器上的棋谱仍保留。下次需要重新填写密钥。', '忘记本机访问密钥？'))) return;
    api.saveConfig(api.getConfig().server, '');
    this._configSignature = null;
    getApp().globalData.profile = null;
    this.setData({ token: '', profileLoaded: false, health: null, message: '本机访问密钥已清除。' });
  }
});
