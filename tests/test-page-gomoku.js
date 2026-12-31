/**
 * 五子棋对局页 · 无头流程测试（不依赖微信开发者工具）
 * ------------------------------------------------------------
 * 伪造 Page / wx / canvas / 触摸事件，加载真实的 pages/gomoku/gomoku.js，
 * 验证：落子坐标换算、AI 回合推进、重复落子拦截、悔棋、胜负结算、重新开始、卸载清理。
 * 运行：node tests/test-page-gomoku.js
 */

const assert = require('assert');

let pageConfig = null;
global.Page = function (cfg) { pageConfig = cfg; };

const store = {};
function makeCtx() {
  const noop = function () {};
  return {
    scale: noop, clearRect: noop, fillRect: noop, beginPath: noop, moveTo: noop, lineTo: noop,
    stroke: noop, strokeRect: noop, arc: noop, fill: noop, save: noop, restore: noop,
    createLinearGradient: function () { return { addColorStop: noop }; },
    createRadialGradient: function () { return { addColorStop: noop }; },
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
    shadowColor: '', shadowBlur: 0, shadowOffsetY: 0
  };
}
const fakeCanvas = {
  width: 0,
  height: 0,
  getContext: function () { return makeCtx(); }
};

let toastCount = 0;
global.wx = {
  getStorageSync: function (key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : ''; },
  setStorageSync: function (key, value) { store[key] = value; },
  removeStorageSync: function (key) { delete store[key]; },
  showToast: function () { toastCount++; },
  navigateTo: function () {},
  navigateBack: function () {},
  reLaunch: function () {},
  getWindowInfo: function () { return { pixelRatio: 2 }; },
  createSelectorQuery: function () {
    let mode = '';
    let rectCb = null;
    const q = {
      in: function () { return q; },
      select: function () { return q; },
      fields: function () { mode = 'fields'; return q; },
      boundingClientRect: function (cb) { mode = 'rect'; rectCb = cb; return q; },
      exec: function (cb) {
        if (mode === 'fields') {
          if (cb) cb([{ node: fakeCanvas, width: 640, height: 640 }]);
        } else {
          if (rectCb) rectCb({ left: 0, top: 0, width: 640, height: 640 });
          if (cb) cb([]);
        }
      }
    };
    return q;
  }
};
global.getCurrentPages = function () { return [{}, {}]; };

/* 假定时器 */
const timers = new Map();
let timerSeq = 1;
global.setTimeout = function (fn, ms) {
  const id = timerSeq++;
  timers.set(id, { fn: fn, ms: ms });
  return id;
};
global.clearTimeout = function (id) { timers.delete(id); };

require('../pages/gomoku/gomoku.js');
const gomoku = require('../utils/gomoku.js');

function flushTimers() {
  let guard = 0;
  while (timers.size > 0) {
    const batch = Array.from(timers.entries());
    timers.clear();
    batch.forEach(function (entry) { entry[1].fn(); });
    guard++;
    assert(guard < 100, '定时器链异常');
  }
}

let page = null;
function freshPage() {
  timers.clear();
  page = pageConfig;
  page.data = JSON.parse(JSON.stringify(pageConfig.data));
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (k) { page.data[k] = patch[k]; });
  };
  page.onReady();
  return page;
}

/** 把棋盘坐标换算成触摸点（与页面几何一致） */
function touchAt(r, c) {
  const geo = page.geo;
  return {
    touches: [{
      clientX: geo.padding + c * geo.cell,
      clientY: geo.padding + r * geo.cell
    }]
  };
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    console.error('  ✗ ' + name);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

console.log('\n[1] 初始化与落子');

test('onReady 初始化画布、几何与空棋盘，状态文案正确', function () {
  freshPage();
  assert(page.canvas, '应取得 canvas 节点');
  assert(page.ctx, '应取得 2d 上下文');
  assert.strictEqual(fakeCanvas.width, 1280, 'canvas 宽应按 dpr 放大');
  assert.strictEqual(page.geo.width, 640);
  assert(page.geo.cell > 0, '格距应大于 0');
  assert.strictEqual(page.moves.length, 0);
  assert.strictEqual(page.over, false);
  assert.strictEqual(page.data.resultVisible, false);
  assert(/你执黑先行/.test(page.data.statusText), '状态文案应为先行提示：' + page.data.statusText);
});

test('点击空交叉点落黑子，随后 AI 自动应一手白子', function () {
  freshPage();
  page.onBoardTouch(touchAt(7, 7));
  assert.strictEqual(page.board[gomoku.idx(7, 7)], gomoku.BLACK, '人类应落黑子');
  assert.strictEqual(page.moves.length, 1);
  assert.strictEqual(page.data.thinking, true, 'AI 思考中');
  assert.strictEqual(page.data.statusText, '电脑思考中…');
  assert(timers.size > 0, '应安排 AI 落子定时器');

  flushTimers();
  assert.strictEqual(page.moves.length, 2, 'AI 应落一手');
  assert.strictEqual(page.moves[1].p, gomoku.WHITE);
  assert.strictEqual(page.board[gomoku.idx(page.moves[1].r, page.moves[1].c)], gomoku.WHITE);
  assert.strictEqual(page.data.thinking, false);
  assert.strictEqual(page.data.canUndo, true);
  assert(/轮到你落子/.test(page.data.statusText));
});

test('点击已有棋子的点不会落子，只弹提示', function () {
  freshPage();
  page.onBoardTouch(touchAt(7, 7));
  flushTimers();
  const movesBefore = page.moves.length;
  const toastBefore = toastCount;
  page.onBoardTouch(touchAt(7, 7));
  assert.strictEqual(page.moves.length, movesBefore, '不应新增落子');
  assert.strictEqual(toastCount, toastBefore + 1, '应弹一次提示');
});

test('点击离交叉点太远（格子正中，距最近交叉点 0.707 格）不落子', function () {
  freshPage();
  const geo = page.geo;
  page.onBoardTouch({
    touches: [{
      clientX: geo.padding + geo.cell * 7.5,
      clientY: geo.padding + geo.cell * 7.5
    }]
  });
  assert.strictEqual(page.moves.length, 0, '距离超过阈值不应落子');
  assert.strictEqual(timers.size, 0);
});

test('AI 思考期间点击棋盘无效', function () {
  freshPage();
  page.onBoardTouch(touchAt(7, 7));
  const before = page.moves.length;
  page.onBoardTouch(touchAt(7, 8));
  assert.strictEqual(page.moves.length, before, 'AI 思考中不应接受人类落子');
  flushTimers();
});

console.log('\n[2] 悔棋 / 重开 / 结算');

test('悔棋：撤销电脑与我各一手，棋盘恢复', function () {
  freshPage();
  page.onBoardTouch(touchAt(7, 7));
  flushTimers();
  assert.strictEqual(page.moves.length, 2);
  page.onUndoTap();
  assert.strictEqual(page.moves.length, 0, '应撤销 2 手');
  assert.strictEqual(page.board[gomoku.idx(7, 7)], gomoku.EMPTY);
  assert.strictEqual(page.data.canUndo, false);
  assert(/已悔棋/.test(page.data.statusText));
});

test('开局尚未落子时悔棋只提示，不改棋盘', function () {
  freshPage();
  const toastBefore = toastCount;
  page.onUndoTap();
  assert.strictEqual(page.moves.length, 0);
  assert.strictEqual(toastCount, toastBefore + 1);
});

test('人类成五：弹出胜利结算并写入战绩', function () {
  freshPage();
  // 预置：黑棋已有 (7,3)(7,4)(7,5)(7,6) 四连，白棋在别处
  page._placeStone(7, 3, gomoku.BLACK);
  page._placeStone(7, 4, gomoku.BLACK);
  page._placeStone(7, 5, gomoku.BLACK);
  page._placeStone(7, 6, gomoku.BLACK);
  page._placeStone(2, 2, gomoku.WHITE);
  page._placeStone(3, 3, gomoku.WHITE);
  const statsBefore = store.sdq_gomoku_stats || { games: 0, wins: 0, loses: 0 };

  page.onBoardTouch(touchAt(7, 7));
  assert.strictEqual(page.over, true, '应判胜');
  assert(page.winLine && page.winLine.length === 5, '应记录成五连线');
  assert.strictEqual(page.data.resultVisible, true);
  assert.strictEqual(page.data.resultTitle, '你赢了！');
  assert.strictEqual(page.data.resultWin, true);
  const statsAfter = store.sdq_gomoku_stats;
  assert.strictEqual(statsAfter.games, statsBefore.games + 1);
  assert.strictEqual(statsAfter.wins, statsBefore.wins + 1);
  assert.strictEqual(timers.size, 0, '胜负已分不应再安排 AI 落子');

  // 结束后不可再落子
  const movesAfter = page.moves.length;
  page.onBoardTouch(touchAt(0, 0));
  assert.strictEqual(page.moves.length, movesAfter);
});

test('电脑成五：弹出失败结算', function () {
  freshPage();
  // 白棋 (5,5)-(5,8) 四连且两端 (5,4)(5,9) 空，黑棋无威胁 → AI 必成五
  page._placeStone(5, 5, gomoku.WHITE);
  page._placeStone(5, 6, gomoku.WHITE);
  page._placeStone(5, 7, gomoku.WHITE);
  page._placeStone(5, 8, gomoku.WHITE);
  page._placeStone(0, 0, gomoku.BLACK);
  page._placeStone(14, 14, gomoku.BLACK);
  const statsBefore = store.sdq_gomoku_stats || { games: 0, wins: 0, loses: 0 };

  page.onBoardTouch(touchAt(12, 12)); // 人类落一手无关棋
  flushTimers();                      // AI 应直接成五
  assert.strictEqual(page.over, true);
  assert.strictEqual(page.data.resultVisible, true);
  assert.strictEqual(page.data.resultTitle, '电脑赢了');
  assert.strictEqual(page.data.resultWin, false);
  const statsAfter = store.sdq_gomoku_stats;
  assert.strictEqual(statsAfter.games, statsBefore.games + 1);
  assert.strictEqual(statsAfter.loses, statsBefore.loses + 1);
});

test('重新开始：清空棋盘、状态复位、可正常继续对局', function () {
  freshPage();
  page.onBoardTouch(touchAt(7, 7));
  flushTimers();
  page.onRestartTap();
  assert.strictEqual(page.moves.length, 0);
  assert.strictEqual(page.over, false);
  assert.strictEqual(page.data.resultVisible, false);
  assert.strictEqual(page.data.canUndo, false);
  assert(/新的一局/.test(page.data.statusText));
  let occupied = 0;
  page.board.forEach(function (v) { if (v !== gomoku.EMPTY) occupied++; });
  assert.strictEqual(occupied, 0, '棋盘应清空');

  page.onBoardTouch(touchAt(7, 8));
  flushTimers();
  assert.strictEqual(page.moves.length, 2, '重开后可正常对弈');
});

test('onUnload：清空 AI 定时器并释放画布引用', function () {
  freshPage();
  page.onBoardTouch(touchAt(7, 7));
  assert(timers.size > 0);
  page.onUnload();
  assert.strictEqual(timers.size, 0, '应清理定时器');
  assert.strictEqual(page.canvas, null);
  assert.strictEqual(page.ctx, null);
});

if (process.exitCode) {
  console.error('\n五子棋页面测试存在失败项');
} else {
  console.log('\n五子棋页面测试全部通过（' + passed + ' 项）');
}
