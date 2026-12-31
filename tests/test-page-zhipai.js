/**
 * 字牌牌桌页 · 无头流程测试（不依赖微信开发者工具）
 * ------------------------------------------------------------
 * 思路：在 Node 里伪造 Page / wx / 定时器，加载真实的 pages/zhipai/zhipai.js，
 * 由「模拟真人」按与页面相同的交互入口（doDiscard / onClaimTap / onClaimPass /
 * onSelfWinTap）操作，跑完整对局，校验：
 *   - 每局都能正常走到结算弹窗（不卡死、不抛异常、定时器不叠加）；
 *   - 页面状态与引擎状态一致（手牌数、提示文案、操作条显隐）；
 *   - 战绩被正确写入本地存储。
 * 运行：node tests/test-page-zhipai.js
 */

const assert = require('assert');

/* ---------- 伪造运行环境 ---------- */
let pageConfig = null;
global.Page = function (cfg) { pageConfig = cfg; };

const store = {};
global.wx = {
  getStorageSync: function (key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : ''; },
  setStorageSync: function (key, value) { store[key] = value; },
  removeStorageSync: function (key) { delete store[key]; },
  showToast: function () {},
  navigateTo: function () {},
  navigateBack: function () {},
  reLaunch: function () {},
  showModal: function () {}
};
global.getCurrentPages = function () { return [{}]; };

/* 假定时器：页面调用 later() 只入队，由测试主动 flush，保证时序可控 */
const timers = new Map();
let timerSeq = 1;
global.setTimeout = function (fn, ms) {
  const id = timerSeq++;
  timers.set(id, { fn: fn, ms: ms });
  return id;
};
global.clearTimeout = function (id) {
  timers.delete(id);
};

require('../pages/zhipai/zhipai.js');
const engine = require('../utils/zhipai-engine.js');
const ai = require('../utils/zhipai-ai.js');

function makePage() {
  const page = pageConfig;
  page.data = JSON.parse(JSON.stringify(pageConfig.data));
  page.setData = function (patch) {
    const keys = Object.keys(patch);
    for (let i = 0; i < keys.length; i++) page.data[keys[i]] = patch[keys[i]];
  };
  return page;
}

function flushTimers() {
  let ran = 0;
  while (timers.size > 0) {
    const batch = Array.from(timers.entries());
    timers.clear();
    for (let i = 0; i < batch.length; i++) {
      batch[i][1].fn();
      ran++;
    }
    assert(ran < 5000, '定时器链异常，疑似死循环');
  }
  return ran;
}

/** 模拟真人依据页面按钮操作（与用户点击路径一致）
 *  @returns false | 'claim' | 'selfwin' | 'discard' */
function humanAct(page, policy) {
  const data = page.data;
  if (data.resultVisible) return false;
  if (data.showClaimBar && page._pending) {
    const opts = data.claimOptions;
    assert(opts.length > 0, '操作条出现时应有可选项');
    // policy.claim: 'greedy' 胡 > 碰 > 吃；'pass' 一律过
    if (policy.claim === 'pass') {
      page.onClaimPass();
      return 'claim';
    }
    const pick = opts.find(function (o) { return o.type === 'win'; })
      || opts.find(function (o) { return o.type === 'pong'; })
      || opts[0];
    page.onClaimTap({ currentTarget: { dataset: { idx: pick.idx } } });
    return 'claim';
  }
  if (data.canSelfWin && policy.selfWin) {
    page.onSelfWinTap();
    return 'selfwin';
  }
  const g = page._game;
  if (data.canDiscard && g && g.turn === 0 && g.phase === 'discard' && !page._pending) {
    // 与人类玩家一样：先点选（选中态），再打出
    const cardId = ai.chooseDiscard(g, 0);
    page.onCardTap({ currentTarget: { dataset: { id: cardId } } });
    if (page.data.selectedId !== cardId) {
      // 若此前已选中同一张牌，第一次点击即已打出
      return 'discard';
    }
    assert(page.data.selectedId === cardId, '点击手牌后应进入选中态');
    page.onDiscardTap();
    return 'discard';
  }
  return false;
}

/** 跑一局，返回统计 */
function playOneRound(page, policy, seed) {
  let guard = 0;
  let discards = 0;
  while (!page.data.resultVisible) {
    guard++;
    assert(guard < 3000, '对局推进异常（seed=' + seed + '，hint=' + page.data.hint + '，phase='
      + (page._game && page._game.phase) + '）');

    // 1) 先把电脑的延迟动作跑完
    flushTimers();

    // 2) 若页面已经等真人操作，就操作一次
    const acted = humanAct(page, policy);
    if (acted === 'discard') discards++;

    // 3) 若既没有定时器也没有可操作项且未结算 → 状态机卡死
    if (!acted && timers.size === 0 && !page.data.resultVisible) {
      const g = page._game;
      assert.fail('状态机卡死：phase=' + (g && g.phase) + ', turn=' + (g && g.turn)
        + ', pending=' + !!page._pending + ', hint=' + page.data.hint);
    }
  }
  const g = page._game;
  assert(g && g.phase === 'over', '结算弹窗出现时引擎应处于 over');
  assert(g.result, '结算时必须有 result');

  // 页面展示与引擎一致
  const me = g.players[0];
  assert.strictEqual(page.data.me.hand.length, me.hand.length, '页面手牌数应等于引擎手牌数');
  assert.strictEqual(page.data.me.melds.length, me.melds.length, '页面面子数应等于引擎面子数');
  assert.strictEqual(page.data.me.score, me.score, '页面积分应等于引擎积分');
  assert.strictEqual(page.data.wallCount, g.wall.length, '页面牌墩数应等于引擎牌墩数');
  page.data.opponents.forEach(function (op, i) {
    const p = g.players[i + 1];
    assert.strictEqual(op.name, p.name);
    assert.strictEqual(op.handCount, p.hand.length);
    assert.strictEqual(op.score, p.score);
    assert.strictEqual(op.melds.length, p.melds.length);
  });
  assert(page.data.result && page.data.result.title, '结算弹窗应有标题');
  assert.strictEqual(page.data.result.lines.length, 3, '结算应列出三家');
  return { result: g.result, discards: discards };
}

/* ---------- 开始测试 ---------- */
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

console.log('\n[1] 页面初始化与流程推进');

test('onLoad 后：人类为庄家 14 张、两位电脑各 13 张、牌墩 56，页面已同步', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  assert(page._game, '应已开局');
  assert.strictEqual(page._game.players[0].hand.length, 14);
  assert.strictEqual(page.data.me.hand.length, 14);
  assert.strictEqual(page.data.opponents.length, 2);
  assert.strictEqual(page.data.opponents[0].handCount, 13);
  assert.strictEqual(page.data.opponents[1].handCount, 13);
  assert.strictEqual(page.data.wallCount, 56);
  assert.strictEqual(page.data.canDiscard, true, '庄家开局应可直接出牌');
  assert.strictEqual(page.data.hint, '轮到你出牌');
  assert.strictEqual(page._game.phase, 'discard');
});

test('出牌后流程自动推进：电脑行动、轮转回人类或结算', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  const cardId = ai.chooseDiscard(g, 0);
  page.onCardTap({ currentTarget: { dataset: { id: cardId } } });
  assert.strictEqual(page.data.selectedId, cardId, '首次点击进入选中态');
  assert.strictEqual(g.players[0].hand.length, 14, '仅点击未出牌，手牌不变');
  page.onCardTap({ currentTarget: { dataset: { id: cardId } } });
  assert.strictEqual(page._game.players[0].hand.length, 13, '再次点击同一张牌即打出');
  assert.strictEqual(page.data.selectedId, -1, '打出后清除选中态');
});

test('点选另一张牌会切换选中，不会误打出', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const hand = page._game.players[0].hand;
  const a = hand[0];
  const b = hand[hand.length - 1];
  page.onCardTap({ currentTarget: { dataset: { id: a } } });
  page.onCardTap({ currentTarget: { dataset: { id: b } } });
  assert.strictEqual(page.data.selectedId, b);
  assert.strictEqual(page._game.players[0].hand.length, 14);
});

test('对局中重复点击/重复出牌不会造成脏状态', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  const cardId = ai.chooseDiscard(g, 0);
  page.doDiscard(cardId);
  const afterFirst = g.players[0].hand.length;
  page.doDiscard(g.players[0].hand[0]); // 锁定期内再次出牌应被忽略
  assert.strictEqual(g.players[0].hand.length, afterFirst, '锁定期不应二次出牌');
  flushTimers(); // 推进一步，不应抛错
});

console.log('\n[2] 整局模拟（20 局「见牌就要」策略）');

test('20 局完整对局：全部正常结算、页面与引擎状态一致、定时器不叠加', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const policy = { claim: 'greedy', selfWin: true };
  let selfDrawWins = 0;
  let discardWins = 0;
  let draws = 0;
  let totalDiscards = 0;
  const statsBefore = JSON.parse(JSON.stringify(store.sdq_zhipai_stats || { games: 0, wins: 0, score: 0 }));

  for (let round = 1; round <= 20; round++) {
    if (round > 1) page.onRestart();
    const info = playOneRound(page, policy, round);
    totalDiscards += info.discards;
    if (info.result.type === 'draw') draws++;
    else if (info.result.selfDraw) selfDrawWins++;
    else discardWins++;
    assert.strictEqual(page.data.claimOptions.length, 0, '结算时操作条应收起');
    assert.strictEqual(page.data.showClaimBar, false);
  }

  const statsAfter = store.sdq_zhipai_stats;
  assert(statsAfter, '应写入本地战绩');
  assert.strictEqual(statsAfter.games, statsBefore.games + 20, '20 局都应计入战绩');
  console.log('    统计：自摸 ' + selfDrawWins + ' 局，点炮 ' + discardWins + ' 局，流局 ' + draws
    + ' 局；人类出牌 ' + totalDiscards + ' 次；本地战绩 ' + JSON.stringify(statsAfter));
});

console.log('\n[3] 整局模拟（10 局「一律过牌」策略）');

test('10 局全部过牌：不碰不吃也能正常打完并结算', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const policy = { claim: 'pass', selfWin: true };
  for (let round = 1; round <= 10; round++) {
    if (round > 1) page.onRestart();
    playOneRound(page, policy, 1000 + round);
  }
  assert.strictEqual(page._game.players[0].melds.length >= 0, true);
  console.log('    统计：10 局结束，最后一局人类面子数 ' + page._game.players[0].melds.length
    + '，最终积分 ' + page._game.players[0].score);
});

console.log('\n[4] 生命周期');

test('onUnload 后不再触发任何延迟回调', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  page.doDiscard(ai.chooseDiscard(g, 0)); // 会产生延迟推进定时器
  assert(timers.size > 0, '出牌后应有延迟推进定时器');
  page.onUnload();
  assert.strictEqual(timers.size, 0, 'onUnload 应清空所有定时器');
  assert.strictEqual(page._game, null);
});

test('返回大厅：有上一页时 navigateBack', function () {
  let called = null;
  const prevNav = global.wx.navigateBack;
  const prevPages = global.getCurrentPages;
  global.wx.navigateBack = function (opt) { called = opt; };
  global.getCurrentPages = function () { return [{}, {}]; };
  const page = makePage();
  page.onLoad();
  page.onBackHall();
  global.wx.navigateBack = prevNav;
  global.getCurrentPages = prevPages;
  assert.deepStrictEqual(called, { delta: 1 });
});

if (process.exitCode) {
  console.error('\n页面流程测试存在失败项');
} else {
  console.log('\n页面流程测试全部通过（' + passed + ' 项）');
}
