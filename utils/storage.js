/**
 * 本地存储封装（战绩、昵称等，纯本地，不上传任何服务器）
 * 所有 key 统一加前缀，避免与其他数据冲突；读写异常时降级为默认值，不让页面崩。
 */

const PREFIX = 'sdq_';

function get(key, fallback) {
  try {
    const value = wx.getStorageSync(PREFIX + key);
    if (value === '' || value === undefined || value === null) return fallback;
    return value;
  } catch (e) {
    return fallback;
  }
}

function set(key, value) {
  try {
    wx.setStorageSync(PREFIX + key, value);
    return true;
  } catch (e) {
    return false;
  }
}

/** 字牌战绩：{ games, wins, score }  score 为纯娱乐累计积分 */
function getZhipaiStats() {
  const stats = get('zhipai_stats', null);
  if (!stats || typeof stats !== 'object') {
    return { games: 0, wins: 0, score: 0 };
  }
  return {
    games: stats.games || 0,
    wins: stats.wins || 0,
    score: stats.score || 0
  };
}

function saveZhipaiStats(stats) {
  return set('zhipai_stats', {
    games: stats.games || 0,
    wins: stats.wins || 0,
    score: stats.score || 0
  });
}

/** 五子棋战绩：{ games, wins, loses } */
function getGomokuStats() {
  const stats = get('gomoku_stats', null);
  if (!stats || typeof stats !== 'object') {
    return { games: 0, wins: 0, loses: 0 };
  }
  return {
    games: stats.games || 0,
    wins: stats.wins || 0,
    loses: stats.loses || 0
  };
}

function saveGomokuStats(stats) {
  return set('gomoku_stats', {
    games: stats.games || 0,
    wins: stats.wins || 0,
    loses: stats.loses || 0
  });
}

/** 昵称（仅存本地） */
function getNickname() {
  return get('nickname', '牌友');
}

function saveNickname(name) {
  return set('nickname', String(name || '').slice(0, 12) || '牌友');
}

/** 清空全部本地战绩 */
function clearAll() {
  try {
    wx.removeStorageSync(PREFIX + 'zhipai_stats');
    wx.removeStorageSync(PREFIX + 'gomoku_stats');
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  get: get,
  set: set,
  getZhipaiStats: getZhipaiStats,
  saveZhipaiStats: saveZhipaiStats,
  getGomokuStats: getGomokuStats,
  saveGomokuStats: saveGomokuStats,
  getNickname: getNickname,
  saveNickname: saveNickname,
  clearAll: clearAll
};
