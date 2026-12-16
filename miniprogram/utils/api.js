const CONFIG_KEY = 'go-coaching.connection';
const DEFAULT_SERVER = 'http://127.0.0.1:8000';

function normalizeServer(input) {
  const value = String(input || '').trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  const match = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([0-9]{1,5}))?$/i.exec(value);
  if (!match || (match[3] && (Number(match[3]) < 1 || Number(match[3]) > 65535))) {
    throw new Error('请输入服务器根地址，例如 https://go.example.cn，不要带路径、账号或查询参数。');
  }
  const local = /^(?:localhost|127(?:\.[0-9]{1,3}){3}|10(?:\.[0-9]{1,3}){3}|192\.168(?:\.[0-9]{1,3}){2}|172\.(?:1[6-9]|2[0-9]|3[01])(?:\.[0-9]{1,3}){2}|\[::1\])$/i.test(match[2]);
  if (match[1].toLowerCase() === 'http' && !local) throw new Error('公网服务器请使用 HTTPS 地址。只有本机或局域网开发调试可以使用 HTTP。');
  return value;
}

function getConfig() {
  let stored = {};
  try { stored = wx.getStorageSync(CONFIG_KEY) || {}; } catch (_) { /* Empty storage is allowed. */ }
  return { server: stored.server || DEFAULT_SERVER, token: stored.token || '' };
}

function saveConfig(server, token) {
  const config = { server: normalizeServer(server), token: String(token || '').trim() };
  wx.setStorageSync(CONFIG_KEY, config);
  return config;
}

function errorMessage(response) {
  const detail = response.data && response.data.detail;
  if (response.statusCode === 401) return '家庭访问密钥不正确或尚未填写，请到“设置”检查。';
  if (response.statusCode === 422 && Array.isArray(detail)) {
    const message = detail.map(item => item.msg || '').find(item => /[\u3400-\u9fff]/.test(item));
    return message ? message.replace(/^Value error,\s*/, '') : '提交的内容不符合要求，请检查棋盘大小、贴目和填写的文本。';
  }
  if (typeof detail === 'string') return detail;
  if (response.statusCode === 409) return '棋谱已在另一个页面发生变化。请重新载入，再试一次。';
  if (response.statusCode === 404) return '这条记录已不存在，请刷新列表。';
  if (response.statusCode === 429) return '分析服务正忙，请稍等片刻再试。';
  return '服务暂时无法完成这次操作，请稍后重试。';
}

function request(path, options = {}) {
  const config = options.config || getConfig();
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' };
    if (config.token) headers.Authorization = 'Bearer ' + config.token;
    wx.request({
      url: config.server + '/api/v1' + path,
      method: options.method || 'GET',
      data: options.data,
      header: headers,
      timeout: options.timeout || 60000,
      dataType: options.raw ? 'other' : 'json',
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data);
          return;
        }
        const error = new Error(errorMessage(response));
        error.status = response.statusCode;
        reject(error);
      },
      fail() {
        reject(new Error('无法连接分析服务。请检查服务器是否启动、地址与合法域名是否配置，以及当前网络。'));
      }
    });
  });
}

function confirm(content, title = '请确认') {
  return new Promise(resolve => wx.showModal({
    title, content, confirmText: '确认', cancelText: '取消',
    success: result => resolve(!!result.confirm), fail: () => resolve(false)
  }));
}

async function ensureConsent() {
  const profile = await request('/profile');
  getApp().globalData.profile = profile;
  if (profile.guardian_consent) return true;
  const go = await confirm('请先由家长阅读隐私说明，并在设置中同意保存孩子的棋谱和学习记录。', '需要家长设置');
  if (go) wx.switchTab({ url: '/pages/settings/index' });
  return false;
}

function writeFileAndShare(name, contents) {
  return new Promise((resolve, reject) => {
    const safeName = name.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const path = wx.env.USER_DATA_PATH + '/' + safeName;
    wx.getFileSystemManager().writeFile({
      filePath: path, data: contents, encoding: 'utf8',
      success() {
        if (!wx.shareFileMessage) {
          reject(new Error('当前微信版本不支持发送文件，请使用“复制文本”，或升级微信。'));
          return;
        }
        wx.shareFileMessage({
          filePath: path, fileName: safeName,
          success: () => resolve(),
          fail: result => {
            if (/cancel/i.test(result.errMsg || '')) resolve();
            else reject(new Error('文件已生成，但未能打开微信发送页面。可改用复制文本。'));
          }
        });
      },
      fail: () => reject(new Error('文件保存失败，请检查设备可用空间。'))
    });
  });
}

function copyText(text) {
  return new Promise((resolve, reject) => wx.setClipboardData({
    data: String(text), success: resolve, fail: () => reject(new Error('未能复制文本，请重试。'))
  }));
}

module.exports = { DEFAULT_SERVER, normalizeServer, getConfig, saveConfig, request, confirm, ensureConsent, writeFileAndShare, copyText };
