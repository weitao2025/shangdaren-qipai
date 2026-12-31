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
      if (m.type === 'chow') {
        assert.strictEqual(kinds.length, 3, '吃面子必须 3 张');
        const base = Math.floor(kinds[0] / 3) * 3;
        assert(kinds[1] === kinds[0] + 1 && kinds[2] === kinds[1] + 1
          && kinds[0] >= base && kinds[2] < base + 3, '非法顺子面子 ' + JSON.stringify(m));
      } else if (m.type === 'pong') {
        assert.strictEqual(kinds.length, 3, '碰面子必须 3 张');
        assert(kinds[0] === kinds[1] && kinds[1] === kinds[2], '碰必须同字 ' + JSON.stringify(m));
      } else if (m.type === 'ti' || m.type === 'pao') {
        assert.strictEqual(kinds.length, 4, '提/跑面子必须 4 张');
        assert(kinds[0] === kinds[1] && kinds[1] === kinds[2] && kinds[2] === kinds[3],
          '提/跑必须 4 张同字 ' + JSON.stringify(m));
      } else {
        assert.fail('未知面子类型 ' + JSON.stringify(m));
      }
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
  assert.deepStrictEqual(state.result.deltas, [-6, 6, 0], '点炮包三家：赢家 +6、点炮者 -6、另一家 0');
  assert.strictEqual(state.players[1].score, 6);
  assert.strictEqual(state.players[0].score, -6);
  assert.strictEqual(state.players[2].score, 0);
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

console.log('\n[4] 提 / 跑（4 张同字）');

test('提：手上有 4 张同字，声明后亮出 4 张面子并补 1 张牌，仍是自己出牌', function () {
  const state = makeState([
    [0, 0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12], // 14 张：4 上 + 3 孔 + 化三千 + 3 七 + 礼
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.wall = [60, 61, 62];

  const options = engine.selfDeclareOptions(state, 0);
  assert.deepStrictEqual(options, [{ type: 'ti', kind: 0 }], '手牌 4 张上应只给出「提」选项');

  const card = engine.declareSelf(state, 0, 0, 'ti');
  assert.strictEqual(card, 62, '应补到牌墩顶那张牌');
  const p0 = state.players[0];
  assert.strictEqual(p0.melds.length, 1);
  assert.strictEqual(p0.melds[0].type, 'ti');
  assert.deepStrictEqual(p0.melds[0].kinds, [0, 0, 0, 0]);
  assert.strictEqual(p0.hand.length, 11, '14 - 4 张亮出 + 1 张补牌 = 11');
  assert.strictEqual(p0.hand.length + 3 * p0.melds.length, 14, '提+补牌后等效 14 张，可出牌');
  assert.strictEqual(state.turn, 0);
  assert.strictEqual(state.phase, 'discard');
  assert.strictEqual(state.wall.length, 2);
  // 补到牌后可以继续出牌
  const claims = engine.discardCard(state, p0.hand[0]);
  assert(claims !== null);
  assert.strictEqual(p0.hand.length, 10);
  assert.strictEqual(p0.hand.length + 3 * p0.melds.length, 13, '出牌后回到 13 张等效');
});

test('提：补牌时牌墩为空 → 流局', function () {
  const state = makeState([
    [0, 0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.wall = [];
  const card = engine.declareSelf(state, 0, 0, 'ti');
  assert.strictEqual(card, null);
  assert.strictEqual(state.phase, 'over');
  assert.strictEqual(state.result.type, 'draw');
  assert.deepStrictEqual(state.result.deltas, [0, 0, 0]);
});

test('提：不满足条件（不足 4 张 / 不是自己回合）时拒绝且不改状态', function () {
  const state = makeState([
    [0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.wall = [60];
  assert.strictEqual(engine.declareSelf(state, 0, 0, 'ti'), null, '只有 3 张不能提');
  state.turn = 1;
  assert.strictEqual(engine.declareSelf(state, 0, 0, 'ti'), null, '不是自己回合不能提');
  assert.strictEqual(state.players[0].melds.length, 0);
  assert.strictEqual(state.wall.length, 1, '拒绝时不应消耗牌墩');
  assert.strictEqual(state.phase, 'discard');
});

test('跑（手上 3 张 + 别家打出第 4 张）：座位更靠后的跑 优先于 座位更靠前的吃', function () {
  // 玩家 2 打出 上(0)：玩家 0 是下家可吃（大、人），玩家 1 手上有 3 张上可跑
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 0, 0, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 2;
  state.wall = [62, 63, 64];
  const claims = engine.discardCard(state, cardOfKind(state, 2, 0));
  assert.strictEqual(claims[0].type, 'pao');
  assert.strictEqual(claims[0].player, 1);
  assert.strictEqual(claims[0].mode, 'hand');
  assert.strictEqual(claims[1].type, 'chow');
  assert.strictEqual(claims[1].player, 0);
  // 两家都接受 → 跑 胜出（优先级 跑 > 吃）
  const chosen = engine.resolveClaims(state, claims, [0, 1]);
  assert.strictEqual(chosen.type, 'pao');
  const p1 = state.players[1];
  assert.strictEqual(p1.melds.length, 1);
  assert.strictEqual(p1.melds[0].type, 'pao');
  assert.deepStrictEqual(p1.melds[0].kinds, [0, 0, 0, 0]);
  assert.strictEqual(p1.hand.length, 11, '13 - 3 张 + 1 张补牌 = 11');
  assert.strictEqual(p1.hand.length + 3 * p1.melds.length, 14, '跑+补牌后等效 14 张，可出牌');
  assert.strictEqual(state.turn, 1);
  assert.strictEqual(state.phase, 'discard');
  assert.strictEqual(state.wall.length, 2);
  assert.strictEqual(state.players[0].melds.length, 0, '吃被跑压过，不应亮出');
  assert.strictEqual(state.players[0].hand.length, 13, '吃没成立，手牌不变');
});

test('跑（碰后升级）：已有碰面子，别家打出第 4 张 → 升级为 4 张并补牌', function () {
  const state = makeState([
    [3, 3, 3, 6, 7, 8, 9, 9, 9, 12],           // 10 张 + 已碰 1 组 = 13
    [0, 4, 4, 5, 5, 7, 7, 10, 10, 11, 13, 14, 15],
    [4, 4, 5, 5, 7, 7, 10, 10, 13, 13, 14, 14, 15]
  ]);
  state.players[0].melds = [{ type: 'pong', kinds: [0, 0, 0], from: 2 }];
  state.turn = 1;
  state.wall = [62, 63];
  const claims = engine.discardCard(state, cardOfKind(state, 1, 0));
  assert.strictEqual(claims.length, 1, '只有玩家 0 能跑');
  assert.strictEqual(claims[0].type, 'pao');
  assert.strictEqual(claims[0].player, 0);
  assert.strictEqual(claims[0].mode, 'upgrade');
  engine.resolveClaims(state, claims, [0]);
  const p0 = state.players[0];
  assert.strictEqual(p0.melds.length, 1, '仍是 1 个面子，只是升级为 4 张');
  assert.strictEqual(p0.melds[0].type, 'pao');
  assert.strictEqual(p0.melds[0].kinds.length, 4);
  assert.strictEqual(p0.hand.length, 11, '10 张 + 补牌 1 张');
  assert.strictEqual(p0.hand.length + 3 * p0.melds.length, 14);
  assert.strictEqual(state.turn, 0);
  assert.strictEqual(state.phase, 'discard');
});

test('跑（碰后自己摸到第 4 张）：selfDeclareOptions 给出「跑」选项，声明后升级并补牌', function () {
  const state = makeState([
    [0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12],        // 11 张（摸牌后）+ 已碰 1 组
    [1, 1, 2, 2, 4, 4, 5, 5, 10, 10, 11, 13, 14],
    [15, 15, 16, 16, 17, 17, 18, 19, 20, 21, 22, 23, 8]
  ]);
  state.players[0].melds = [{ type: 'pong', kinds: [0, 0, 0], from: 2 }];
  state.wall = [62, 63];
  const options = engine.selfDeclareOptions(state, 0);
  assert.deepStrictEqual(options, [{ type: 'pao', kind: 0, mode: 'upgrade' }]);
  const card = engine.declareSelf(state, 0, 0, 'pao');
  assert.strictEqual(card, 63);
  const p0 = state.players[0];
  assert.strictEqual(p0.melds[0].type, 'pao');
  assert.strictEqual(p0.melds[0].kinds.length, 4);
  assert.strictEqual(p0.hand.length, 11, '11 - 1 张 + 1 张补牌');
  assert.strictEqual(p0.hand.length + 3 * p0.melds.length, 14);
  assert.strictEqual(state.turn, 0);
  assert.strictEqual(state.phase, 'discard');
});

test('优先级：胡 > 跑（同一张牌既能胡又能跑时，胡排在前）', function () {
  // 玩家 0 手牌：上上上 大人 孔孔孔 化三千 七七 —— 打出「上」可成胡（顺子上大人+刻子上+孔刻+化三千+将七七）
  // 同时手里有 3 张上，也可「跑」
  const state = makeState([
    [0, 0, 0, 1, 2, 3, 3, 3, 6, 7, 8, 9, 9],
    [5, 5, 6, 6, 8, 8, 10, 10, 12, 12, 14, 14, 15],
    [0, 4, 4, 7, 7, 11, 11, 13, 13, 16, 17, 18, 19]
  ]);
  state.turn = 2;
  state.wall = [62, 63];
  const claims = engine.discardCard(state, cardOfKind(state, 2, 0));
  const p0Claims = claims.filter(function (c) { return c.player === 0; });
  assert.strictEqual(p0Claims[0].type, 'win', '胡应排第一');
  assert.strictEqual(p0Claims[1].type, 'pao', '跑紧随其后');
  assert.strictEqual(p0Claims[1].mode, 'hand');
  // 选择「跑」而不胡也允许：跑成立并补牌
  const paoIdx = claims.indexOf(p0Claims[1]);
  const chosen = engine.resolveClaims(state, claims, [paoIdx]);
  assert.strictEqual(chosen.type, 'pao');
  assert.strictEqual(state.phase, 'discard');
  assert.strictEqual(state.turn, 0);
});

test('计分：自摸时每个提/跑 让赢家再 +2、其余两家各再 -1', function () {
  const state = makeState([
    [0, 1, 2, 3, 3, 3, 9, 9],                  // 8 张 = 2 面子 + 将，已亮 2 个 4 张面子
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.players[0].melds = [
    { type: 'ti', kinds: [5, 5, 5, 5], from: 0 },
    { type: 'pao', kinds: [12, 12, 12, 12], from: 1 }
  ];
  assert.strictEqual(engine.canSelfWin(state, 0), true);
  engine.selfWin(state, 0);
  assert.deepStrictEqual(state.result.deltas, [10, -5, -5], '2 个提/跑（fan=2）：6+4 / -3-2 / -3-2');
});

test('计分：点炮包三家 —— 点炮者一人按自摸口径赔付（含提/跑加番）', function () {
  const state = makeState([
    [1, 2, 3, 3, 3, 6, 7, 8, 9, 9],            // 10 张 = 3 面子 + 将，已亮 1 个提
    [0, 4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.players[0].melds = [{ type: 'ti', kinds: [5, 5, 5, 5], from: 0 }];
  state.turn = 1;
  state.wall = [62];
  const claims = engine.discardCard(state, cardOfKind(state, 1, 0));
  assert.strictEqual(claims[0].type, 'win');
  assert.strictEqual(claims[0].player, 0);
  engine.resolveClaims(state, claims, [0]);
  assert.deepStrictEqual(state.result.deltas, [8, -8, 0], '1 个提（fan=1）：赢家 6+2、点炮者 -8、第三家 0');
  assert.strictEqual(state.players[2].score, 0, '另一家不输不赢');
});

test('AI 自我声明：手上 4 张同字时 chooseSelfDeclare 返回「提」；有碰且摸到第 4 张返回「跑」', function () {
  const s1 = makeState([
    [0, 0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  const d1 = ai.chooseSelfDeclare(s1, 0);
  assert.deepStrictEqual({ type: d1.type, kind: d1.kind }, { type: 'ti', kind: 0 });

  const s2 = makeState([
    [0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12],
    [1, 1, 2, 2, 4, 4, 5, 5, 10, 10, 11, 13, 14],
    [15, 15, 16, 16, 17, 17, 18, 19, 20, 21, 22, 23, 8]
  ]);
  s2.players[0].melds = [{ type: 'pong', kinds: [0, 0, 0], from: 2 }];
  const d2 = ai.chooseSelfDeclare(s2, 0);
  assert.deepStrictEqual({ type: d2.type, kind: d2.kind, mode: d2.mode }, { type: 'pao', kind: 0, mode: 'upgrade' });

  const s3 = makeState([
    [0, 1, 2, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  assert.strictEqual(ai.chooseSelfDeclare(s3, 0), null, '没有可提/跑时应返回 null');
});

test('AI 决策：能跑必跑', function () {
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 0, 0, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.turn = 2;
  state.wall = [62, 63];
  const claims = engine.discardCard(state, cardOfKind(state, 2, 0));
  const opts1 = claims.filter(function (c) { return c.player === 1; });
  const chosen = ai.chooseClaim(state, 1, opts1);
  assert(chosen && chosen.type === 'pao', 'AI 有 3 张上时应跑');
  const winFirst = ai.chooseClaim(state, 1, [
    { player: 1, type: 'pao', kind: 0, mode: 'hand' },
    { player: 1, type: 'win', kind: 0 }
  ]);
  assert.strictEqual(winFirst.type, 'win');
});

console.log('\n[5] 报听加番 与 点炮包三家');

test('tingDiscardOptions：找出「打出后即可听牌」的字', function () {
  // 14 张 = 刻上 + 刻孔 + 化三千 + 刻七 + 孤张「尔」(12) + 孤张「知」(22)
  // → 打「尔」听「知」，打「知」听「尔」；拆面子打出去都听不了牌
  const state = makeState([
    [0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 22],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  const options = engine.tingDiscardOptions(state, 0).slice().sort(function (a, b) { return a - b; });
  assert.deepStrictEqual(options, [12, 22], '只有打「尔」(12) 或「知」(22) 能听牌');
  // 打掉「尔」后 -> 听「知」；打掉「知」后 -> 听「尔」
  const counts = engine.handCounts(state.players[0]);
  counts[12] -= 1;
  assert.deepStrictEqual(engine.tingKindsFromCounts(counts, 0), [22]);
  counts[12] += 1;
  counts[22] -= 1;
  assert.deepStrictEqual(engine.tingKindsFromCounts(counts, 0), [12]);
});

test('报听（打牌时声明）：满足条件则锁定报听；不满足条件返回 null 且不改状态', function () {
  const state = makeState([
    [0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 22],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.wall = [62];

  // 打「上」不能听牌 → 报听失败，状态不变
  const bad = engine.discardCard(state, cardOfKind(state, 0, 0), true);
  assert.strictEqual(bad, null, '打这张不能听牌，应拒绝报听');
  assert(!state.players[0].reportedTing, '失败时不应标记报听');
  assert.strictEqual(state.players[0].hand.length, 14, '失败时手牌不应变化');
  assert.strictEqual(state.wall.length, 1, '失败时牌墩不应变化');

  // 打「知」(22) 可以听牌 → 报听成功，听「尔」(12)
  const card = cardOfKind(state, 0, 22);
  const claims = engine.discardCard(state, card, true);
  assert(Array.isArray(claims), '报听出牌应返回 claims 数组');
  assert.strictEqual(state.players[0].reportedTing, true, '应标记为已报听');
  assert.strictEqual(state.players[0].hand.length, 13);
  assert.strictEqual(state.players[0].lastDrawn, null, '出牌后清空摸牌记录');
  assert.deepStrictEqual(engine.tingKinds(state, 0), [12], '报听后手牌听「尔」');
});

test('报听后：只能摸什么打什么，打别的牌会被拒绝', function () {
  const state = makeState([
    [0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 22],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.wall = [63, 62]; // pop 取末尾：先补到 62
  engine.discardCard(state, cardOfKind(state, 0, 22), true);
  state.phase = 'draw';
  state.turn = 0;
  const drawn = engine.drawForCurrent(state);
  assert.strictEqual(drawn, 62);
  assert.strictEqual(state.players[0].lastDrawn, 62, '记录本回合摸到的牌');

  // 想打别的牌（不是刚摸到的）→ 拒绝
  const other = state.players[0].hand.find(function (id) { return id !== drawn; });
  assert.strictEqual(engine.discardCard(state, other), null, '报听后不能换牌');
  // 打刚摸到的牌 → 允许
  const claims = engine.discardCard(state, drawn);
  assert(Array.isArray(claims), '打刚摸到的牌应成功');
  assert.strictEqual(state.players[0].hand.length, 13);
});

test('报听后：不能再吃、碰、跑、提，但仍可点炮胡', function () {
  // p1 已报听且手上有 2 张上（本该可碰）；p0 已报听且是下家、有 大 人（本该可吃）
  const state = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 0, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  state.players[0].reportedTing = true;
  state.players[1].reportedTing = true;
  state.turn = 2;
  const claims = engine.getClaims(state, 2, cardOfKind(state, 2, 0));
  const nonWin = claims.filter(function (c) { return c.type !== 'win'; });
  assert.strictEqual(nonWin.length, 0, '报听玩家不应再出现吃/碰/跑选项，实际：' + JSON.stringify(claims));

  // 报听玩家不能提/跑
  const s2 = makeState([
    [0, 0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  s2.wall = [62];
  s2.players[0].reportedTing = true;
  assert.deepStrictEqual(engine.selfDeclareOptions(s2, 0), [], '报听后不能提 / 跑');
  assert.strictEqual(engine.declareSelf(s2, 0, 0, 'ti'), null, '报听后 declareSelf 应拒绝');

  // 但仍可点炮胡：p1 报听且手牌 13 张 + 上 = 胡
  const s3 = makeState([
    [1, 2, 4, 4, 5, 5, 7, 7, 8, 8, 10, 10, 11],
    [0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 18, 18, 18],
    [0, 5, 6, 8, 11, 13, 14, 17, 19, 20, 21, 22, 23]
  ]);
  s3.players[1].reportedTing = true;
  s3.turn = 2;
  const claims3 = engine.getClaims(s3, 2, cardOfKind(s3, 2, 0));
  assert.strictEqual(claims3[0].type, 'win');
  assert.strictEqual(claims3[0].player, 1, '报听玩家点炮胡应正常排在最前');
});

test('报听加番计分：自摸时 报听 等同 1 个番（赢家 +8、其余各 -4）', function () {
  const state = makeState([
    [0, 1, 2, 3, 3, 3, 12, 12],                // 8 张 = 2 面子 + 将
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.players[0].melds = [
    { type: 'ti', kinds: [5, 5, 5, 5], from: 0 },
    { type: 'pong', kinds: [9, 9, 9], from: 0 }
  ];
  state.players[0].reportedTing = true;
  assert.strictEqual(engine.fanCount(state.players[0]), 2, '1 提 + 报听 = 2 番');
  assert.strictEqual(engine.canSelfWin(state, 0), true);
  engine.selfWin(state, 0);
  assert.deepStrictEqual(state.result.deltas, [10, -5, -5], 'fan=2 自摸：6+4 / -(3+2) / -(3+2)');
});

test('报听 + 点炮包三家：赢家 +6+2×fan，点炮者一人全赔，第三家 0', function () {
  // p0 报听且已有 1 个提（fan = 2），手牌 10 张听「上」；p1 打出「上」点炮
  const state = makeState([
    [1, 2, 3, 3, 3, 6, 7, 8, 9, 9],
    [0, 4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.players[0].melds = [{ type: 'ti', kinds: [5, 5, 5, 5], from: 0 }];
  state.players[0].reportedTing = true;
  state.turn = 1;
  const claims = engine.discardCard(state, cardOfKind(state, 1, 0));
  assert.strictEqual(claims[0].type, 'win');
  engine.resolveClaims(state, claims, [0]);
  assert.strictEqual(engine.fanCount(state.players[0]), 2);
  assert.deepStrictEqual(state.result.deltas, [10, -10, 0], 'fan=2：赢家 6+4、点炮者 -10、第三家 0');
  assert.strictEqual(state.players[2].score, 0, '第三家不输不赢');
});

test('AI：chooseTingDiscard 会选择一张能听牌的牌，打出后即进入报听', function () {
  const state = makeState([
    [0, 0, 0, 3, 3, 3, 6, 7, 8, 9, 9, 9, 12, 22],
    [4, 4, 5, 5, 10, 10, 11, 11, 13, 13, 14, 14, 15],
    [16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22]
  ]);
  state.wall = [62];
  const cardId = ai.chooseTingDiscard(state, 0);
  assert(cardId >= 0, '应找到听牌打法');
  const kind = engine.cardKind(cardId);
  assert(kind === 12 || kind === 22, '只能打「尔」(12) 或「知」(22)，实际 ' + kind);
  const claims = engine.discardCard(state, cardId, true);
  assert(Array.isArray(claims));
  assert.strictEqual(state.players[0].reportedTing, true);
  assert.strictEqual(engine.tingKinds(state, 0).length, 1, '报听后应听牌');
  // 已报听后不再重复给报告听建议
  assert.strictEqual(ai.chooseTingDiscard(state, 0), -1);
});

console.log('\n[6] AI 行为');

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

console.log('\n[7] 全场模拟（三家均由 AI 决策）');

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
  const events = { pongs: 0, chows: 0, wins: 0, draws: 0, triplets: 0, ti: 0, paoClaim: 0, tingReports: 0 };

  /**
   * 轮到 p 出牌（hand = 14 - 3 × 面子数）：
   * 循环「能自摸就自摸 → 能提/跑就提/跑（补牌）→ 否则出牌」，与页面控制器 aiTurn() 一致；
   * 出牌时：已报听只能摸什么打什么；否则能报听就报听（与页面 AI 一致）。
   */
  function playTurn(p) {
    let inner = 0;
    while (state.phase === 'discard' && state.turn === p) {
      inner++;
      assert(inner < 12, '自摸/提/跑循环异常（seed=' + seed + '）');
      if (engine.canSelfWin(state, p)) {
        engine.selfWin(state, p);
        events.wins++;
        return;
      }
      const d = ai.chooseSelfDeclare(state, p);
      if (!d) break;
      const card = engine.declareSelf(state, p, d.kind, d.type);
      if (state.phase === 'over') {
        // 补牌时牌墩已空 → 流局
        assert.strictEqual(card, null, '牌墩为空时补牌应返回 null');
        return;
      }
      assert(card !== null, '提/跑后应补到牌');
      events.triplets++;
      if (d.type === 'ti') events.ti++;
      assertInvariants(state);
    }
    if (state.phase === 'over') return;

    const player = state.players[p];
    const wasReported = !!player.reportedTing;
    let cardId;
    let reportTing = false;
    if (wasReported) {
      // 已报听：只能打出刚摸到 / 补到的那张
      cardId = player.lastDrawn;
    } else {
      const tingCard = ai.chooseTingDiscard(state, p);
      if (tingCard >= 0) {
        cardId = tingCard;
        reportTing = true;
      } else {
        cardId = ai.chooseDiscard(state, p);
      }
    }
    const claims = engine.discardCard(state, cardId, reportTing);
    assert(claims !== null, '出牌应成功（seed=' + seed + '）');
    if (!wasReported && state.players[p].reportedTing) events.tingReports++;
    const chosen = resolveWithAI(state, claims);
    if (chosen && chosen.type === 'pong') events.pongs++;
    if (chosen && chosen.type === 'chow') events.chows++;
    if (chosen && chosen.type === 'win') events.wins++;
    if (chosen && chosen.type === 'pao') {
      events.triplets++;
      events.paoClaim++;
    }
  }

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
      playTurn(p);
    } else {
      playTurn(state.turn);
    }
    // 每个小步之后校验不变量
    assertInvariants(state);
  }
  if (state.result.type === 'draw') events.draws++;
  assertInvariants(state);
  return { state: state, events: events };
}

test('150 局随机种子对局全部正常终局，且牌数/积分不变量始终成立（含提/跑、报听、点炮包三家）', function () {
  let winBySelf = 0;
  let winByDiscard = 0;
  let draws = 0;
  let pongs = 0;
  let chows = 0;
  let triplets = 0;
  let tiCount = 0;
  let paoClaim = 0;
  let tingReports = 0;
  let winWithTing = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const r = simulateOne(seed);
    const res = r.state.result;
    assert(res, '必须有结果');
    assert.strictEqual(res.deltas.reduce(function (a, b) { return a + b; }, 0), 0, '积分总和应为 0');
    if (res.type === 'draw') {
      draws++;
    } else {
      const winner = r.state.players[res.winner];
      const fan = engine.fanCount(winner); // = 提/跑个数 + 报听(1)
      assert.strictEqual(fan, engine.tripletSetCount(winner) + (winner.reportedTing ? 1 : 0));
      if (res.selfDraw) {
        winBySelf++;
        assert(engine.canWinWith(engine.handCounts(winner), winner.melds.length), '自摸者手牌必须成胡');
        res.deltas.forEach(function (d, i) {
          assert.strictEqual(d, i === res.winner ? 6 + 2 * fan : -3 - fan,
            '自摸计分（fan=' + fan + '）不符：' + JSON.stringify(res.deltas));
        });
      } else {
        winByDiscard++;
        if (winner.reportedTing) winWithTing++;
        // 点炮胡：赢家手牌 + 点炮牌 应成胡
        const last = r.state.lastDiscard;
        assert(last && last.player === res.from, '点炮者应为出牌者');
        const counts = engine.handCounts(winner);
        counts[engine.cardKind(last.card)] += 1;
        assert(engine.canWinWith(counts, winner.melds.length), '点炮胡：赢家手牌+点炮牌必须成胡');
        // 点炮包三家：赢家 +6+2×fan，点炮者 -(6+2×fan)，第三家 0
        res.deltas.forEach(function (d, i) {
          const expected = i === res.winner ? 6 + 2 * fan : (i === res.from ? -(6 + 2 * fan) : 0);
          assert.strictEqual(d, expected,
            '点炮包三家计分（fan=' + fan + '）不符：' + JSON.stringify(res.deltas));
        });
      }
      if (res.selfDraw && winner.reportedTing) winWithTing++;
    }
    pongs += r.events.pongs;
    chows += r.events.chows;
    triplets += r.events.triplets;
    tiCount += r.events.ti;
    paoClaim += r.events.paoClaim;
    tingReports += r.events.tingReports;
  }
  console.log('    统计：自摸 ' + winBySelf + ' 局，点炮包三家 ' + winByDiscard + ' 局，流局 ' + draws
    + ' 局；碰 ' + pongs + ' 次，吃 ' + chows + ' 次；提/跑 ' + triplets + ' 次（其中提 ' + tiCount
    + '、跑(吃牌/碰升级) ' + paoClaim + '）；报听 ' + tingReports + ' 次（报听胡牌 ' + winWithTing + ' 局）');
  assert(winBySelf + winByDiscard > 100, '150 局中应有大部分分出胜负（实际胡牌 ' + (winBySelf + winByDiscard) + ' 局）');
  assert(pongs > 0, '模拟中应出现过碰');
  assert(triplets > 0, '模拟中应出现过提/跑');
  assert(tingReports > 0, '模拟中应出现过报听');
});

if (process.exitCode) {
  console.error('\n字牌测试存在失败项');
} else {
  console.log('\n字牌全部测试通过（' + passed + ' 项）');
}
