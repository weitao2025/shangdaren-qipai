const storage = require('../../utils/storage.js');

Page({
  data: {
    nickname: '牌友',
    avatar: '牌',
    zhipai: { games: 0, wins: 0, score: 0, winRate: '—' },
    gomoku: { games: 0, wins: 0, loses: 0, winRate: '—' }
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const z = storage.getZhipaiStats();
    const g = storage.getGomokuStats();
    const nickname = storage.getNickname();
    this.setData({
      nickname: nickname,
      avatar: nickname.slice(0, 1) || '牌',
      zhipai: {
        games: z.games,
        wins: z.wins,
        score: z.score,
        winRate: z.games > 0 ? Math.round((z.wins * 100) / z.games) + '%' : '—'
      },
      gomoku: {
        games: g.games,
        wins: g.wins,
        loses: g.loses,
        winRate: g.games > 0 ? Math.round((g.wins * 100) / g.games) + '%' : '—'
      }
    });
  },

  onEditNickname() {
    const that = this;
    wx.showModal({
      title: '修改昵称',
      editable: true,
      placeholderText: '最多 12 个字，仅保存在本机',
      content: this.data.nickname,
      confirmText: '保存',
      success(res) {
        if (res.confirm) {
          storage.saveNickname((res.content || '').trim());
          that.refresh();
        }
      }
    });
  },

  onClearStats() {
    const that = this;
    wx.showModal({
      title: '清空本地战绩',
      content: '只清除本机缓存里的胜局与积分记录，不可恢复。',
      confirmText: '清空',
      confirmColor: '#b3261e',
      success(res) {
        if (res.confirm) {
          storage.clearAll();
          that.refresh();
          wx.showToast({ title: '已清空', icon: 'none' });
        }
      }
    });
  },

  goZhipai() {
    wx.navigateTo({ url: '/pages/zhipai/zhipai' });
  },

  goGomoku() {
    wx.navigateTo({ url: '/pages/gomoku/gomoku' });
  },

  goRules(e) {
    const game = e.currentTarget.dataset.game || 'all';
    wx.navigateTo({ url: '/pages/rules/rules?game=' + game });
  },

  onShareAppMessage() {
    return {
      title: '上大人的棋牌 · 纯娱乐单机字牌与五子棋',
      path: '/pages/index/index'
    };
  }
});
