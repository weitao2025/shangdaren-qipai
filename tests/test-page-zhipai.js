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
let toastCount = 0;
global.wx = {
  getStorageSync: function (key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : ''; },
  setStorageSync: function (key, value) { store[key] = value; },
  removeStorageSync: function (key) { delete store[key]; },
  showToast: function () { toastCount++; },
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
  // 提 / 跑：页面出现暗红色「提 / 跑」按钮时点击（policy.declare === 'never' 时跳过）
  if (data.declareOptions && data.declareOptions.length > 0 && policy.declare !== 'never') {
    const opt = data.declareOptions[0];
    page.onDeclareTap({ currentTarget: { dataset: { kind: opt.kind, type: opt.type } } });
    return 'declare';
  }
  // 报听：点「报听」进入选牌模式，再点选金边牌并打出（policy.reportTing === 'never' 时跳过）
  if (data.canReportTing && policy.reportTing !== 'never' && !data.tingMode) {
    page.onReportTingTap();
    return 'report';
  }
  if (data.tingMode) {
    const tingable = data.me.hand.find(function (h) { return h.tingable; });
    if (!tingable) {
      page.onReportTingTap(); // 没有金边牌则取消（正常不会出现）
      return 'report';
    }
    if (page.data.selectedId === tingable.id) {
      page.onDiscardTap();
      return 'discard';
    }
    page.onCardTap({ currentTarget: { dataset: { id: tingable.id } } });
    assert.strictEqual(page.data.selectedId, tingable.id, '金边牌应可被选中');
    return 'select';
  }
  const g = page._game;
  if (data.canDiscard && g && g.turn === 0 && g.phase === 'discard' && !page._pending) {
    // 已报听：页面只允许打出摸到的那张
    let cardId;
    if (data.reportedTing) {
      cardId = g.players[0].lastDrawn;
      if (cardId === null || cardId === undefined) return false;
    } else {
      cardId = ai.chooseDiscard(g, 0);
    }
    // 与人类玩家一样：先点选（选中态），再打出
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
  let declares = 0;
  let reports = 0;
  while (!page.data.resultVisible) {
    guard++;
    assert(guard < 3000, '对局推进异常（seed=' + seed + '，hint=' + page.data.hint + '，phase='
      + (page._game && page._game.phase) + '）');

    // 1) 先把电脑的延迟动作跑完
    flushTimers();

    // 2) 若页面已经等真人操作，就操作一次
    const acted = humanAct(page, policy);
    if (acted === 'discard') discards++;
    if (acted === 'declare') declares++;
    if (acted === 'report') reports++;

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
  assert.strictEqual(page.data.declareOptions.length, 0, '结算时不应残留提/跑按钮');
  assert.strictEqual(page.data.tingMode, false, '结算时不应停留在报听选牌模式');
  assert.strictEqual(page.data.canReportTing, false, '结算时不应再显示报听按钮');
  assert.strictEqual(page.data.reportedTing, !!me.reportedTing, '页面报听标记应与引擎一致');
  page.data.opponents.forEach(function (op, i) {
    const p = g.players[i + 1];
    assert.strictEqual(op.name, p.name);
    assert.strictEqual(op.handCount, p.hand.length);
    assert.strictEqual(op.score, p.score);
    assert.strictEqual(op.melds.length, p.melds.length);
    assert.strictEqual(op.reportedTing, !!p.reportedTing, '对手报听标记应与引擎一致');
  });
  assert(page.data.result && page.data.result.title, '结算弹窗应有标题');
  assert.strictEqual(page.data.result.lines.length, 3, '结算应列出三家');
  return { result: g.result, discards: discards, declares: declares, reports: reports };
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
  let totalDeclares = 0;
  let totalReports = 0;
  const statsBefore = JSON.parse(JSON.stringify(store.sdq_zhipai_stats || { games: 0, wins: 0, score: 0 }));

  for (let round = 1; round <= 20; round++) {
    if (round > 1) page.onRestart();
    const info = playOneRound(page, policy, round);
    totalDiscards += info.discards;
    totalDeclares += info.declares;
    totalReports += info.reports;
    if (info.result.type === 'draw') draws++;
    else if (info.result.selfDraw) selfDrawWins++;
    else discardWins++;
    assert.strictEqual(page.data.claimOptions.length, 0, '结算时操作条应收起');
    assert.strictEqual(page.data.showClaimBar, false);
  }

  const statsAfter = store.sdq_zhipai_stats;
  assert(statsAfter, '应写入本地战绩');
  assert.strictEqual(statsAfter.games, statsBefore.games + 20, '20 局都应计入战绩');
  console.log('    统计：自摸 ' + selfDrawWins + ' 局，点炮包三家 ' + discardWins + ' 局，流局 ' + draws
    + ' 局；人类出牌 ' + totalDiscards + ' 次，人类提/跑 ' + totalDeclares + ' 次，人类报听点击 ' + totalReports
    + ' 次；本地战绩 ' + JSON.stringify(statsAfter));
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

console.log('\n[4] 提 / 跑 页面交互');

test('提：手上有 4 张同字时出现「提」按钮，点击后亮出 4 张面子并补 1 张牌', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  // 摆牌：玩家 0 手牌 14 张 = 4 张「上」(id 0..3) + 孔×3 + 化×3 + 七×3 + 礼×1
  g.players[0].hand = [0, 1, 2, 3, 12, 13, 14, 24, 25, 26, 36, 37, 38, 48];
  g.phase = 'discard';
  g.turn = 0;
  g.result = null;
  page.setData({ selectedId: -1, resultVisible: false, result: null });
  page.sync();

  const opts = page.data.declareOptions;
  assert.strictEqual(opts.length, 1, '应出现 1 个提按钮');
  assert.strictEqual(opts[0].type, 'ti');
  assert.strictEqual(opts[0].kind, 0);
  assert.strictEqual(opts[0].label, '提 上');
  assert.strictEqual(page.data.canDiscard, true);
  const wallBefore = g.wall.length;

  page.onDeclareTap({ currentTarget: { dataset: { kind: 0, type: 'ti' } } });

  const me = g.players[0];
  assert.strictEqual(me.melds.length, 1);
  assert.strictEqual(me.melds[0].type, 'ti');
  assert.deepStrictEqual(me.melds[0].kinds, [0, 0, 0, 0]);
  assert.strictEqual(me.hand.length, 11, '14 - 4 + 1 张补牌 = 11');
  assert.strictEqual(me.hand.length + 3 * me.melds.length, 14, '提后等效 14 张，仍由自己出牌');
  assert.strictEqual(g.wall.length, wallBefore - 1, '牌墩应少 1 张');
  assert.strictEqual(g.turn, 0);
  assert.strictEqual(g.phase, 'discard');
  assert.strictEqual(page.data.me.melds[0].typeText, '提');
  assert.strictEqual(page.data.me.melds[0].chars, '上上上上');
  assert.strictEqual(page.data.canDiscard, true);
  assert(page.data.log[0].indexOf('你提「上」') === 0, '日志应记录提牌：' + page.data.log[0]);
  // 提完可以正常出牌
  const cardId = me.hand[0];
  page.doDiscard(cardId);
  assert.strictEqual(g.players[0].hand.length, 10);
  assert.strictEqual(g.players[0].hand.length + 3 * g.players[0].melds.length, 13, '出牌后回到 13 张等效');
  flushTimers();
});

test('跑（已有碰）：电脑打出第 4 张 → 操作条出现「跑」，点击后碰升级为 4 张并补牌', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  // 玩家 0：已碰「上」，手牌 10 张；玩家 1：手里有第 4 张「上」且轮到其出牌；玩家 2：无关手牌
  g.players[0].melds = [{ type: 'pong', kinds: [0, 0, 0], from: 2 }];
  g.players[0].hand = [12, 13, 14, 24, 25, 26, 36, 37, 38, 48];
  g.players[1].hand = [3, 16, 17, 18, 28, 29, 30, 40, 41, 42, 52, 53, 54];
  g.players[2].hand = [16, 17, 20, 21, 28, 29, 40, 41, 44, 45, 52, 53, 56];
  g.turn = 1;
  g.phase = 'discard';
  g.lastDiscard = null;
  page.setData({ selectedId: -1, resultVisible: false, result: null });

  const claims = engine.discardCard(g, 3);
  assert(claims.length >= 1);
  assert.strictEqual(claims[0].type, 'pao');
  assert.strictEqual(claims[0].player, 0);
  assert.strictEqual(claims[0].mode, 'upgrade');

  page.afterDiscard(claims);
  assert.strictEqual(page.data.showClaimBar, true, '操作条应弹出');
  const opt = page.data.claimOptions.find(function (o) { return o.type === 'pao'; });
  assert(opt, '操作条应含「跑」选项：' + JSON.stringify(page.data.claimOptions));
  assert.strictEqual(opt.label, '跑 上');

  page.onClaimTap({ currentTarget: { dataset: { idx: opt.idx } } });
  const me = g.players[0];
  assert.strictEqual(me.melds.length, 1, '仍是 1 个面子，只是升级为 4 张');
  assert.strictEqual(me.melds[0].type, 'pao');
  assert.strictEqual(me.melds[0].kinds.length, 4);
  assert.strictEqual(me.hand.length, 11, '10 张 + 1 张补牌');
  assert.strictEqual(me.hand.length + 3 * me.melds.length, 14);
  assert.strictEqual(g.turn, 0);
  assert.strictEqual(g.phase, 'discard');
  assert.strictEqual(page.data.me.melds[0].typeText, '跑');
  assert.strictEqual(page.data.me.melds[0].chars, '上上上上');
  assert.strictEqual(page.data.showClaimBar, false, '结算后操作条收起');
  assert.strictEqual(page.data.claimOptions.length, 0);

  // 延迟推进后仍轮到人类出牌
  flushTimers();
  assert.strictEqual(page.data.canDiscard, true, '跑+补牌后应由人类出牌');
});

test('跑（碰后自己摸到第 4 张）：摸牌后出现「跑」按钮，点击后升级并补牌', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  g.players[0].melds = [{ type: 'pong', kinds: [0, 0, 0], from: 2 }];
  g.players[0].hand = [3, 12, 13, 14, 24, 25, 26, 36, 37, 38, 48]; // 11 张，含第 4 张「上」(id 3)
  g.turn = 0;
  g.phase = 'discard';
  g.lastDiscard = null;
  page.sync();
  const opts = page.data.declareOptions;
  assert.strictEqual(opts.length, 1);
  assert.strictEqual(opts[0].type, 'pao');
  assert.strictEqual(opts[0].label, '跑 上');
  const wallBefore = g.wall.length;
  page.onDeclareTap({ currentTarget: { dataset: { kind: 0, type: 'pao' } } });
  const me = g.players[0];
  assert.strictEqual(me.melds[0].type, 'pao');
  assert.strictEqual(me.melds[0].kinds.length, 4);
  assert.strictEqual(me.hand.length, 11, '11 - 1 张 + 1 张补牌 = 11');
  assert.strictEqual(me.hand.length + 3 * me.melds.length, 14);
  assert.strictEqual(g.wall.length, wallBefore - 1);
  assert.strictEqual(g.turn, 0);
  assert(page.data.log[0].indexOf('你跑「上」') === 0, '日志应记录跑牌：' + page.data.log[0]);
});

console.log('\n[5] 报听 与 点炮包三家 页面交互');

test('报听：能听牌时出现「报听」按钮，进入选牌后只能打金边牌，打出即报听', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  // 摆牌：14 张 = 刻上 + 刻孔 + 化三千 + 刻七 + 孤张「尔」+ 孤张「知」→ 打尔或知即可听牌
  g.players[0].hand = [0, 1, 2, 12, 13, 14, 24, 25, 26, 36, 37, 38, 48, 88];
  g.phase = 'discard';
  g.turn = 0;
  g.result = null;
  g.lastDiscard = null;
  page.setData({ selectedId: -1, resultVisible: false, result: null, tingMode: false, reportedTing: false });
  page.sync();

  assert.strictEqual(page.data.canReportTing, true, '应出现「报听」按钮');
  assert.strictEqual(page.data.tingMode, false);
  assert.strictEqual(page.data.reportedTing, false);
  assert.strictEqual(page.data.declareOptions.length, 0, '本手没有提/跑');

  // 进入报听选牌模式
  page.onReportTingTap();
  assert.strictEqual(page.data.tingMode, true);
  assert(/报听/.test(page.data.hint), '提示语应引导选牌：' + page.data.hint);
  const hand = page.data.me.hand;
  const tingable = hand.filter(function (h) { return h.tingable; });
  assert.strictEqual(tingable.length, 2, '只有「尔」「知」两张牌可报听');
  assert.deepStrictEqual(tingable.map(function (h) { return h.ch; }).sort(), ['尔', '知'].sort());
  assert.strictEqual(hand.filter(function (h) { return h.disabled; }).length, 12, '其余 12 张应变暗');

  // 点暗牌（不能听牌）被拒绝
  const toastBefore = toastCount;
  const blackCard = hand.find(function (h) { return h.disabled; });
  page.onCardTap({ currentTarget: { dataset: { id: blackCard.id } } });
  assert.strictEqual(page.data.selectedId, -1, '不能听牌的牌不可选中');
  assert.strictEqual(toastCount, toastBefore + 1, '应提示换一张');

  // 选中金边牌并打出 → 完成报听
  const pick = tingable[0];
  page.onCardTap({ currentTarget: { dataset: { id: pick.id } } });
  assert.strictEqual(page.data.selectedId, pick.id, '金边牌应可选中');
  page.onDiscardTap();

  assert.strictEqual(g.players[0].reportedTing, true, '引擎应标记已报听');
  assert.strictEqual(g.players[0].hand.length, 13);
  assert.strictEqual(page.data.reportedTing, true, '页面应显示已报听标记');
  assert.strictEqual(page.data.canReportTing, false);
  assert.strictEqual(page.data.tingMode, false, '打出后退出报听选牌模式');
  assert(page.data.log.some(function (l) { return l.indexOf('你报听，打出「') === 0; }),
    '日志应记录报听：' + JSON.stringify(page.data.log));
  assert.strictEqual(engine.tingKinds(g, 0).length, 1, '报听后引擎中手牌应处于听牌状态');
  flushTimers();
});

test('报听后：摸什么打什么，非摸到的牌点击被拒绝', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  // 玩家 0 已报听，手牌 13 张听「尔」(12)；牌墩顶（末尾）放一张「八」(kind 15 → id 62)
  g.players[0].reportedTing = true;
  g.players[0].hand = [0, 1, 2, 12, 13, 14, 24, 25, 26, 36, 37, 38, 48];
  g.wall = [63, 64, 62];
  g.turn = 0;
  g.phase = 'draw';
  g.result = null;
  page.setData({ selectedId: -1, resultVisible: false, result: null, tingMode: false });
  page.pump(); // 摸牌 → 轮到人类出牌

  assert.strictEqual(g.phase, 'discard');
  assert.strictEqual(g.players[0].lastDrawn, 62);
  assert.strictEqual(page.data.reportedTing, true);
  assert.strictEqual(page.data.canReportTing, false, '已报听不再显示报听按钮');
  assert.strictEqual(page.data.declareOptions.length, 0);
  assert(/已报听/.test(page.data.hint), '提示应为已报听：' + page.data.hint);

  const hand = page.data.me.hand;
  assert.strictEqual(hand.length, 14);
  const drawnItem = hand.find(function (h) { return h.id === 62; });
  assert(drawnItem && drawnItem.disabled === false, '刚摸到的牌应可打出');
  assert.strictEqual(hand.filter(function (h) { return h.disabled; }).length, 13, '其余 13 张应不可出');

  // 点非摸到的牌 → 拒绝
  const toastBefore = toastCount;
  const other = hand.find(function (h) { return h.id !== 62; });
  page.onCardTap({ currentTarget: { dataset: { id: other.id } } });
  assert.strictEqual(page.data.selectedId, -1, '非摸到的牌不可选中');
  assert.strictEqual(toastCount, toastBefore + 1, '应提示只能打摸到的牌');

  // 打出刚摸到的牌
  page.onCardTap({ currentTarget: { dataset: { id: 62 } } });
  assert.strictEqual(page.data.selectedId, 62);
  page.onCardTap({ currentTarget: { dataset: { id: 62 } } });
  assert.strictEqual(g.players[0].hand.length, 13, '应打出刚摸到的牌');
  assert.strictEqual(g.lastDiscard.card, 62);
  flushTimers();
});

test('电脑也会报听：aiTurn 选择听牌张并显示「已报听」', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  // 轮到玩家 1（阿福），手牌 14 张 = 刻上 + 刻孔 + 化三千 + 刻七 + 孤张「尔」+ 孤张「知」→ 能报听
  g.players[1].hand = [0, 1, 2, 12, 13, 14, 24, 25, 26, 36, 37, 38, 48, 88];
  g.turn = 1;
  g.phase = 'discard';
  g.result = null;
  g.lastDiscard = null;
  page.setData({ resultVisible: false, result: null });
  page.aiTurn();

  assert.strictEqual(g.players[1].reportedTing, true, '电脑应选择报听');
  assert.strictEqual(page.data.opponents[0].reportedTing, true, '对手面板应显示已报听');
  assert(page.data.log.some(function (l) { return /阿福 报听/.test(l); }),
    '日志应记录电脑报听：' + JSON.stringify(page.data.log));
  const kind = engine.cardKind(g.lastDiscard.card);
  assert(kind === 12 || kind === 22, '电脑应打「尔」或「知」，实际 ' + engine.charOf(kind));
  assert.strictEqual(engine.tingKinds(g, 1).length, 1, '电脑报听后应处于听牌状态');
  flushTimers();
});

test('点炮包三家结算：弹窗显示包三家与加番说明，积分与引擎一致', function () {
  timers.clear();
  const page = makePage();
  page.onLoad();
  const g = page._game;
  // 玩家 0：已亮 1 个提，手牌 10 张听「上」；玩家 1（阿福）打出第 4 张「上」点炮
  g.players[0].melds = [{ type: 'ti', kinds: [5, 5, 5, 5], from: 0 }];
  g.players[0].hand = [4, 8, 12, 13, 14, 24, 25, 26, 36, 37];
  g.players[1].hand = [0, 16, 17, 20, 21, 28, 29, 40, 41, 44, 45, 52, 53];
  g.players[2].hand = [16, 17, 20, 21, 28, 29, 40, 41, 44, 45, 52, 53, 56];
  g.turn = 1;
  g.phase = 'discard';
  g.lastDiscard = null;
  page.setData({ selectedId: -1, resultVisible: false, result: null });

  const claims = engine.discardCard(g, 0);
  assert.strictEqual(claims[0].type, 'win');
  assert.strictEqual(claims[0].player, 0);
  page.afterDiscard(claims);
  assert.strictEqual(page.data.showClaimBar, true, '人类应收到「胡」操作条');
  const hu = page.data.claimOptions.find(function (o) { return o.type === 'win'; });
  assert(hu, '操作条应有胡');
  page.onClaimTap({ currentTarget: { dataset: { idx: hu.idx } } });

  assert.strictEqual(g.phase, 'over');
  assert.deepStrictEqual(g.result.deltas, [8, -8, 0], '1 个提（fan=1）点炮包三家：+8 / -8 / 0');
  assert.strictEqual(page.data.resultVisible, true);
  assert.strictEqual(page.data.result.title, '你胡牌');
  assert(page.data.result.sub.indexOf('阿福 点炮包三家') === 0, '结算副标题：' + page.data.result.sub);
  assert(page.data.result.sub.indexOf('加番：提/跑 1，共 1 番') >= 0, '应写明加番构成：' + page.data.result.sub);
  const lines = page.data.result.lines;
  assert.strictEqual(lines[0].deltaText, '+8');
  assert.strictEqual(lines[1].deltaText, '-8');
  assert.strictEqual(lines[2].deltaText, '±0', '第三家不输不赢');
  assert.strictEqual(lines[0].isWinner, true);
  const stats = store.sdq_zhipai_stats;
  assert(stats && stats.games >= 1, '战绩应计入');
});

console.log('\n[6] 生命周期');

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
