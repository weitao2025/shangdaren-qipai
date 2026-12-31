/**
 * 上大人字牌引擎单测 + AI 全场对局模拟
 * 运行：node tests/test-zhipai.js
 */

const assert = require('assert');
const engine = require('../utils/zhipai-engine.js');
const ai = require('../utils/zhipai-ai.js');

/* 可复现的伪随机数（mulberry32） */
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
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

/** 由计数数组构造一个玩家 */
function playerFromCounts(counts, index) {
  const hand = [];
  for (let k = 0; k < counts.length; k++) {
    for (let n = 0; n < counts[k]; n++) hand.push(k * engine.COPIES + n);
  }
  return { index: index, name: 'P' + index, isHuman: index === 0, hand: hand, melds: [], score: 0 };
}

/** 由字序号列表构造计数数组 */
function countsOf(list) {
  return engine.countsFromKinds(list);
}

/** 取某玩家手牌中指定字序号的一张牌 id */
function cardOfKind(state, playerIdx, kind) {
  const found = state.players[playerIdx].hand.find(function (id) {
    return engine.cardKind(id) === kind;
  });
  assert(found !== undefined, '玩家 ' + playerIdx + ' 手里没有字「' + engine.charOf(kind) + '」');
  return found;
}

/** 造一个最小可用 state（手工指定三家手牌，入参为字序号列表） */
function makeState(handsByKind) {
  const players = handsByKind.map(function (kinds, i) {
    return playerFromCounts(countsOf(kinds), i);
  });
  return {
    players: players,
    wall: [],
    dealer: 0,
    turn: 0,
    phase: 'discard',
    lastDiscard: null,
    result: null,
    humanIndex: 0
  };
}

/**
 * 校验整局不变量：
 *  - 牌墩 + 手牌 id 互不重复；
 *  - 每种字在「牌墩 + 手牌 + 已亮面子」中最多 4 张；
 *  - 每家「手牌 + 3 × 面子数」= 13，轮到其出牌或已自摸胡牌时为 14；
 *  - 面子必须是合法刻子或组内顺子；
 *  - 三家积分之和恒为 0。
 */
function assertInvariants(state) {
  const seen = new Set();
  const kindCount = new Array(engine.KIND_COUNT).fill(0);

  function addCard(id) {
    assert(!seen.has(id), '出现重复牌 id=' + id);
    seen.add(id);
    kindCount[engine.cardKind(id)] += 1;
  }

  state.wall.forEach(addCard);

  let scoreSum = 0;
  state.players.forEach(function (p) {
    scoreSum += p.score;
    p.hand.forEach(addCard);
    p.melds.forEach(function (m) {
      const kinds = m.kinds.slice().sort(function (a, b) { return a - b; });
      assert.strictEqual(kinds.length, 3, '面子必须 3 张');
      const isPong = kinds[0] === kinds[1] && kinds[1] === kinds[2];
      const base = Math.floor(kinds[0] / 3) * 3;
      const isChow = kinds[1] === kinds[0] + 1 && kinds[2] === kinds[1] + 1
        && kinds[0] >= base && kinds[2] < base + 3;
      assert(isPong || isChow, '非法面子 ' + JSON.stringify(m));
      kinds.forEach(function (k) { kindCount[k] += 1; });
    });
    assert(p.melds.length <= 4, '面子数不能超过 4');

    let expected = 13;
    if (state.phase === 'discard' && state.turn === p.index) expected = 14;
    if (state.phase === 'over' && state.result && state.result.type === 'win'
      && state.result.selfDraw && state.result.winner === p.index) expected = 14;
    assert.strictEqual(p.hand.length + 3 * p.melds.length, expected,
      p.name + ' 手牌+面子应为 ' + expected + ' 张，实际 ' + (p.hand.length + 3 * p.melds.length));
  });

  kindCount.forEach(function (c, k) {
    assert(c <= engine.COPIES, '字「' + engine.charOf(k) + '」出现 ' + c + ' 张，超过 ' + engine.COPIES + ' 张');
  });
  assert.strictEqual(scoreSum, 0, '三家积分之和必须为 0');
}

console.log('\n[1] 牌组与发牌');

test('24 字 × 4 张 = 96 张牌，字表正确', function () {
  assert.strictEqual(engine.KIND_COUNT, 24);
  assert.strictEqual(engine.TOTAL_CARDS, 96);
  assert.strictEqual(engine.CHARS.join(''), '上大人孔乙己化三千七十士尔小生八九子佳作仁可知礼');
  assert.strictEqual(engine.charOf(0), '上');
  assert.strictEqual(engine.charOf(23), '礼');
});

test('开局：庄家 14 张、闲家 13 张、牌墩 56 张，96 张牌互不重复', function () {
  const state = engine.createGame({ rng: makeRng(2026) });
  assert.strictEqual(state.players[0].hand.length, 14);
  assert.strictEqual(state.players[1].hand.length, 13);
  assert.strictEqual(state.players[2].hand.length, 13);
  assert.strictEqual(state.wall.length, 56);
  const all = new Set();
  state.players.forEach(function (p) { p.hand.forEach(function (id) { all.add(id); }); });
  state.wall.forEach(function (id) { all.add(id); });
  assert.strictEqual(all.size, 96);
  assert.strictEqual(state.turn, 0);
  assert.strictEqual(state.phase, 'discard');
  assert.strictEqual(state.humanIndex, 0);
  state.players.forEach(function (p, i) {
    const expected = i === 0 ? 14 : 13; // 庄家 14 张
    assert.strictEqual(p.hand.length + p.melds.length * 3, expected);
  });
  // 每种字恰好 4 张
  const counts = new Array(24).fill(0);
  all.forEach(function (id) { counts[engine.cardKind(id)] += 1; });
  counts.forEach(function (c) { assert.strictEqual(c, 4); });
});

console.log('\n[2] 胡牌判定');

test('4 刻子 + 对将 成胡', function () {
  const counts = countsOf([0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 9, 9, 12, 12]);
  assert.strictEqual(engine.isWinningCounts(counts, 4), true);
});

test('4 顺子 + 对将 成胡', function () {
  const counts = countsOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12]);
  assert.strictEqual(engine.isWinningCounts(counts, 4), true);
});

test('刻子与顺子混合 成胡', function () {
  const counts = countsOf([0, 1, 2, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 12]);
  assert.strictEqual(engine.isWinningCounts(counts, 4), true);
});

test('顺子不能跨组：人孔乙 不算顺子', function () {
  const counts = countsOf([1, 2, 3, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 12]);
  assert.strictEqual(engine.isWinningCounts(counts, 4), false);
});

test('缺对将 / 牌数不符 不能胡', function () {
  assert.strictEqual(engine.isWinningCounts(countsOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), 4), false);
  assert.strictEqual(engine.isWinningCounts(countsOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 4), false);
});

test('已亮 2 个面子时，手牌 8 张（2 面子 + 将）可胡', function () {
  const counts = countsOf([12, 13, 14, 15, 16, 17, 18, 18]);
  assert.strictEqual(engine.canWinWith(counts, 2), true);
  assert.strictEqual(engine.canWinWith(counts, 1), false);
});

test('听牌计算：单吊「礼」', function () {
  const state = makeState([
    [0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12],
    [1, 1, 2, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10],
    [11, 11, 13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 19]
  ]);
  state.players[0].melds = [];
  const ting = engine.tingKinds(state, 0);
  assert.deepStrictEqual(ting, [12]);
});

test('听牌计算：两面听（如 上大 缺 人；或 大 人 缺 上）', function () {
  // 手牌：上 大 (0,1) + 3 刻子 + 2 刻子 + 将 = 13 张，听 人(2)
  const state = makeState([
    [0, 1, 3, 3, 3, 6, 6, 6, 9, 9, 9, 12, 12],
    [2, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 18, 19, 20]
  ]);
  assert.deepStrictEqual(engine.tingKinds(state, 0), [2]);
});

console.log('\n[3] 吃 / 碰 / 胡 响应');

test('响应排序：胡 > 碰 > 吃，吃只有下家可以', function () {
  // 玩家 2 打出 上(0)；玩家 1 有 2 张上可碰；玩家 0（下家）有 大人 可吃
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 0, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 2;
  const claims = engine.getClaims(state, 2, cardOfKind(state, 2, 0));
  assert.strictEqual(claims.length, 2, '应为 1 个碰 + 1 个吃');
  assert.strictEqual(claims[0].type, 'pong');
  assert.strictEqual(claims[0].player, 1);
  assert.strictEqual(claims[1].type, 'chow');
  assert.strictEqual(claims[1].player, 0);
  assert.deepStrictEqual(claims[1].cards, [1, 2]);
});

test('非下家不能吃', function () {
  // 玩家 0 打出 上(0)；玩家 1 是下家但没有 大/人；玩家 2 有 大人 但不能吃
  const state = makeState([
    [0, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11, 12],
    [3, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19],
    [1, 2, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22]
  ]);
  state.turn = 0;
  const claims = engine.getClaims(state, 0, cardOfKind(state, 0, 0));
  assert.strictEqual(claims.filter(function (c) { return c.type === 'chow'; }).length, 0);
});

test('成胡的响应排在最前（玩家 0 点炮给玩家 1）', function () {
  // 玩家 0 打出 上(0)；玩家 1 手牌 13 张 + 上 = 上上 + 孔刻 + 化三千 + 十刻 + 佳刻 成胡
  const state = makeState([
    [0, 2, 5, 7, 8, 11, 13, 14, 16, 17, 19, 20, 21, 22],
    [0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 18, 18, 18],
    [1, 1, 4, 4, 5, 5, 10, 10, 12, 12, 15, 15, 23]
  ]);
  state.turn = 0;
  const claims = engine.discardCard(state, cardOfKind(state, 0, 0));
  assert.strictEqual(claims[0].type, 'win');
  assert.strictEqual(claims[0].player, 1);
  const chosen = engine.resolveClaims(state, claims, claims.map(function (c, i) {
    return c.type === 'win' ? i : -1;
  }).filter(function (i) { return i >= 0; }));
  assert(chosen && chosen.type === 'win');
  assert.strictEqual(state.phase, 'over');
  assert.strictEqual(state.result.type, 'win');
  assert.strictEqual(state.result.winner, 1);
  assert.strictEqual(state.result.from, 0);
  assert.deepStrictEqual(state.result.deltas, [-3, 3, 0]);
  assert.strictEqual(state.players[1].score, 3);
  assert.strictEqual(state.players[0].score, -3);
});

test('碰后：亮出一个面子，轮到自己出牌，手牌减 2', function () {
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 0, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 2;
  const claims = engine.discardCard(state, cardOfKind(state, 2, 0));
  const pongIdx = claims.findIndex(function (c) { return c.type === 'pong'; });
  assert(pongIdx >= 0);
  engine.resolveClaims(state, claims, [pongIdx]);
  const p1 = state.players[1];
  assert.strictEqual(p1.melds.length, 1);
  assert.strictEqual(p1.melds[0].type, 'pong');
  assert.deepStrictEqual(p1.melds[0].kinds, [0, 0, 0]);
  assert.strictEqual(p1.hand.length, 11);
  assert.strictEqual(p1.hand.length + 3 * p1.melds.length, 14, '碰后尚未出牌，等效 14 张');
  assert.strictEqual(state.turn, 1);
  assert.strictEqual(state.phase, 'discard');
});

test('吃后：亮出顺子，轮到自己出牌', function () {
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [3, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 2;
  const claims = engine.discardCard(state, cardOfKind(state, 2, 0));
  const chowIdx = claims.findIndex(function (c) { return c.type === 'chow'; });
  assert(chowIdx >= 0);
  engine.resolveClaims(state, claims, [chowIdx]);
  const p0 = state.players[0];
  assert.strictEqual(p0.melds.length, 1);
  assert.strictEqual(p0.melds[0].type, 'chow');
  assert.deepStrictEqual(p0.melds[0].kinds, [0, 1, 2]);
  assert.strictEqual(p0.hand.length, 11);
  assert.strictEqual(state.turn, 0);
  assert.strictEqual(state.phase, 'discard');
});

test('无人要牌：轮到下家摸牌', function () {
  const state = makeState([
    [0, 1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [3, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 0;
  const claims = engine.discardCard(state, cardOfKind(state, 0, 0));
  // 玩家 1（下家）没有 大/人 → 无吃；玩家 2 只有 1 张上 → 无碰；无人成胡
  assert.strictEqual(claims.length, 0, '应无人可响应');
  engine.resolveClaims(state, claims, []);
  assert.strictEqual(state.phase, 'draw');
  assert.strictEqual(state.turn, 1);
  assert.strictEqual(state.players[0].hand.length, 13);
});

test('自摸计分：赢家 +6，其余各 -3，三家合计为 0', function () {
  const state = makeState([
    [0, 1, 2, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  assert(engine.canSelfWin(state, 0));
  engine.selfWin(state, 0);
  assert.deepStrictEqual(state.result.deltas, [6, -3, -3]);
  assert.strictEqual(state.phase, 'over');
});

test('流局：牌墩为空、无法摸牌', function () {
  const state = makeState([
    [0, 1, 2, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.phase = 'draw';
  state.turn = 1;
  const card = engine.drawForCurrent(state);
  assert.strictEqual(card, null);
  assert.strictEqual(state.phase, 'over');
  assert.strictEqual(state.result.type, 'draw');
  assert.deepStrictEqual(state.result.deltas, [0, 0, 0]);
});

console.log('\n[4] AI 行为');

test('AI 出牌：优先打掉孤张', function () {
  const state = makeState([
    [0, 0, 3, 3, 6, 6, 9, 9, 12, 12, 15, 15, 23],
    [1, 1, 2, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10],
    [11, 11, 13, 13, 14, 14, 16, 16, 17, 17, 18, 19, 20]
  ]);
  let isolated = 0;
  for (let i = 0; i < 20; i++) {
    const id = ai.chooseDiscard(state, 0);
    if (engine.cardKind(id) === 23) isolated++;
    assert(state.players[0].hand.indexOf(id) >= 0, '必须打出手里的牌');
  }
  assert.strictEqual(isolated, 20, '孤张「礼」应总是被优先打出');
});

test('AI 决策：能胡必胡、对子可碰', function () {
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 0, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 2;
  const claims = engine.discardCard(state, cardOfKind(state, 2, 0));
  const opts1 = claims.filter(function (c) { return c.player === 1; });
  const chosen1 = ai.chooseClaim(state, 1, opts1);
  assert(chosen1 && chosen1.type === 'pong', 'AI 有一对「上」时应碰');
  // 胡优先
  const winFirst = ai.chooseClaim(state, 1, [
    { player: 1, type: 'pong', kind: 0 },
    { player: 1, type: 'win', kind: 0 }
  ]);
  assert.strictEqual(winFirst.type, 'win');
});

test('AI 局势评估：成胡手牌分数高于散牌', function () {
  const winCounts = countsOf([0, 1, 2, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 12]);
  const junkCounts = countsOf([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 1, 5]);
  assert(ai.evalCounts(winCounts) > ai.evalCounts(junkCounts));
});

console.log('\n[5] 全场模拟（三家均由 AI 决策）');

function resolveWithAI(state, claims) {
  const byPlayer = {};
  claims.forEach(function (c, i) {
    if (!byPlayer[c.player]) byPlayer[c.player] = [];
    byPlayer[c.player].push(i);
  });
  const accepted = [];
  Object.keys(byPlayer).forEach(function (pid) {
    const idxs = byPlayer[pid];
    const opts = idxs.map(function (i) { return claims[i]; });
    const chosen = ai.chooseClaim(state, Number(pid), opts);
    if (chosen) {
      const pos = opts.indexOf(chosen);
      if (pos >= 0) accepted.push(idxs[pos]);
    }
  });
  return engine.resolveClaims(state, claims, accepted);
}

function simulateOne(seed) {
  const state = engine.createGame({ names: ['A', 'B', 'C'], rng: makeRng(seed) });
  let steps = 0;
  const events = { discards: 0, pongs: 0, chows: 0, wins: 0, draws: 0 };
  while (state.phase !== 'over') {
    steps++;
    assert(steps < 4000, '对局步数异常，可能死循环（seed=' + seed + '）');
    if (state.phase === 'draw') {
      const p = state.turn;
      const before = state.players[p].hand.length;
      const card = engine.drawForCurrent(state);
      if (state.phase === 'over') break;
      assert(card !== null, 'draw 阶段应摸到牌');
      assert.strictEqual(state.players[p].hand.length, before + 1);
      if (engine.canSelfWin(state, p)) {
        engine.selfWin(state, p);
        events.wins++;
        break;
      }
      const id = ai.chooseDiscard(state, p);
      const claims = engine.discardCard(state, id);
      assert(claims !== null, '出牌应成功');
      events.discards++;
      const chosen = resolveWithAI(state, claims);
      if (chosen && chosen.type === 'pong') events.pongs++;
      if (chosen && chosen.type === 'chow') events.chows++;
      if (chosen && chosen.type === 'win') events.wins++;
    } else {
      const id = ai.chooseDiscard(state, state.turn);
      const claims = engine.discardCard(state, id);
      assert(claims !== null);
      events.discards++;
      const chosen = resolveWithAI(state, claims);
      if (chosen && chosen.type === 'pong') events.pongs++;
      if (chosen && chosen.type === 'chow') events.chows++;
      if (chosen && chosen.type === 'win') events.wins++;
    }
    // 每个小步之后校验不变量
    assertInvariants(state);
  }
  if (state.result.type === 'draw') events.draws++;
  assertInvariants(state);
  return { state: state, events: events };
}

test('150 局随机种子对局全部正常终局，且牌数/积分不变量始终成立', function () {
  let winBySelf = 0;
  let winByDiscard = 0;
  let draws = 0;
  let pongs = 0;
  let chows = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const r = simulateOne(seed);
    const res = r.state.result;
    assert(res, '必须有结果');
    assert.strictEqual(res.deltas.reduce(function (a, b) { return a + b; }, 0), 0, '积分总和应为 0');
    if (res.type === 'draw') {
      draws++;
    } else if (res.selfDraw) {
      winBySelf++;
      const winner = r.state.players[res.winner];
      assert(engine.canWinWith(engine.handCounts(winner), winner.melds.length), '自摸者手牌必须成胡');
      assert.deepStrictEqual(res.deltas.slice().sort(), [-3, -3, 6]);
    } else {
      winByDiscard++;
      // 点炮胡：赢家手牌 + 点炮牌 应成胡
      const winner = r.state.players[res.winner];
      const last = r.state.lastDiscard;
      assert(last && last.player === res.from, '点炮者应为出牌者');
      const counts = engine.handCounts(winner);
      counts[engine.cardKind(last.card)] += 1;
      assert(engine.canWinWith(counts, winner.melds.length), '点炮胡：赢家手牌+点炮牌必须成胡');
      assert.deepStrictEqual(res.deltas.slice().sort(), [-3, 0, 3]);
    }
    pongs += r.events.pongs;
    chows += r.events.chows;
  }
  console.log('    统计：自摸 ' + winBySelf + ' 局，点炮 ' + winByDiscard + ' 局，流局 ' + draws
    + ' 局；碰 ' + pongs + ' 次，吃 ' + chows + ' 次');
  assert(winBySelf + winByDiscard > 100, '150 局中应有大部分分出胜负（实际胡牌 ' + (winBySelf + winByDiscard) + ' 局）');
  assert(pongs > 0, '模拟中应出现过碰');
});

if (process.exitCode) {
  console.error('\n字牌测试存在失败项');
} else {
  console.log('\n字牌全部测试通过（' + passed + ' 项）');
}
