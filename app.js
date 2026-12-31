/**
 * 上大人的棋牌 · 小程序入口
 * 纯离线单机：不联网、不登录、不采集任何用户信息，所有战绩仅保存在本机缓存。
 */

const storage = require('./utils/storage.js');

App({
  globalData: {
    appName: '上大人的棋牌',
    version: '1.1.0',
    nickname: '牌友'
  },

  onLaunch() {
    this.globalData.nickname = storage.getNickname();
  }
});
