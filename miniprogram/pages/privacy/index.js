Page({
  openOfficial() {
    if (!wx.openPrivacyContract) { wx.showToast({ title: '请升级微信后查看正式隐私指引', icon: 'none' }); return; }
    wx.openPrivacyContract({ fail: () => wx.showModal({ title: '正式隐私指引尚不可用', content: '开发体验版可能尚未配置微信隐私保护指引。正式发布前，应由运营者完成该配置。当前可先阅读本页的数据说明。', showCancel: false }) });
  }
});
