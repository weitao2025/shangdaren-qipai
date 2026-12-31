/**
 * 上大人字牌 · 核心规则引擎
 * ------------------------------------------------------------
 * 纯 JS 实现，不依赖 wx.* API，可直接在 Node 里跑单元测试（见 tests/）。
 *
 * 【牌组】24 个字 × 每字 4 张 = 96 张
 *   上 大 人 | 孔 乙 己 | 化 三 千 | 七 十 士 | 尔 小 生 | 八 九 子 | 佳 作 仁 | 可 知 礼
 *   按 3 字一组共 8 组，顺子只能在组内连续三字（如「上大人」「孔乙己」）。
 *
 * 【人数】3 人（1 人类 + 2 AI）：庄家 14 张，闲家各 13 张，牌墩 56 张。
 *
 * 【胡牌】4 个面子 + 1 对将。面子 = 刻子（同字 3 张）或顺子（同组连续 3 字）。
 *   已吃/碰出的面子计入 4 个之内。手牌数始终满足：13 - 3 × 已亮面子数。
 *
 * 【流程】
 *   出牌 discardCard() 返回可响应的 claims（已按优先级 胡 > 碰 > 吃 排好序，
 *   同类按出牌者下家起的座次顺序）；调用方决定接受哪些 claim 后交
 *   resolveClaims() 结算；无人要牌则轮到下家摸牌（phase = 'draw'）。
 *   phase: 'discard' 当前玩家需出牌 | 'draw' 当前玩家需摸牌 | 'over' 本局结束。
 *
 * 【计分（纯娱乐积分，与任何金钱无关）】
 *   自摸：赢家 +6，其余两家各 -3；
 *   点炮：赢家 +3，点炮者 -3，另一家 0；
 *   流局：三家各 0。
 *   （任意结果三家积分之和恒为 0）
 */

const CHARS = [
  '上', '大', '人',
  '孔', '乙', '己',
  '化', '三', '千',
  '七', '十', '士',
  '尔', '小', '生',
  '八', '九', '子',
  '佳', '作', '仁',
  '可', '知', '礼'
];

const KIND_COUNT = CHARS.length;              // 24
const COPIES = 4;                             // 每字 4 张
const GROUP_SIZE = 3;                         // 每组 3 字
const GROUP_COUNT = KIND_COUNT / GROUP_SIZE;  // 8
const PLAYER_COUNT = 3;
const DEAL_HAND = 13;
const TOTAL_CARDS = KIND_COUNT * COPIES;      // 96
const MELD_TARGET = 4;                        // 目标面子数

/* ------------------------------ 基础工具 ------------------------------ */

/** 洗牌（Fisher-Yates），可注入 rng 以便测试复现 */
function shuffle(list, rng) {
  const arr = list.slice();
  const rand = rng || Math.random;
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/** 牌 id（0..95） → 字序号（0..23） */
function cardKind(cardId) {
  return Math.floor(cardId / COPIES);
}

/** 字序号 → 汉字 */
function charOf(kind) {
  return CHARS[kind];
}

/** 字序号数组 → 计数数组（长度 24） */
function countsFromKinds(kinds) {
  const counts = new Array(KIND_COUNT).fill(0);
  for (let i = 0; i < kinds.length; i++) counts[kinds[i]] += 1;
  return counts;
}

/** 牌 id 数组 → 计数数组（长度 24） */
function countsFromCards(cards) {
  const counts = new Array(KIND_COUNT).fill(0);
  for (let i = 0; i < cards.length; i++) counts[cardKind(cards[i])] += 1;
  return counts;
}

/* ------------------------------ 胡牌判定 ------------------------------ */

/**
 * 单组 3 字（a,b,c）能否被完整拆成面子：
 * 设组内顺子数为 s，则剩余 (a-s)、(b-s)、(c-s) 都必须是 3 的倍数（刻子）。
 */
function groupFullyMeldable(a, b, c) {
  const maxS = Math.min(a, b, c);
  for (let s = 0; s <= maxS; s++) {
    if ((a - s) % 3 === 0 && (b - s) % 3 === 0 && (c - s) % 3 === 0) return true;
  }
  return false;
}

/** 所有牌是否都能拆成面子（组与组互相独立） */
function canFormMelds(counts) {
  for (let g = 0; g < GROUP_COUNT; g++) {
    const i = g * GROUP_SIZE;
    if (!groupFullyMeldable(counts[i], counts[i + 1], counts[i + 2])) return false;
  }
  return true;
}

/**
 * 判定「needMelds 个面子 + 1 对将」：枚举将牌，剩余全部成面子即可。
 * 调用方需保证 counts 总数 = 3 * needMelds + 2。
 */
function isWinningCounts(counts, needMelds) {
  let total = 0;
  for (let k = 0; k < KIND_COUNT; k++) total += counts[k];
  if (total !== needMelds * 3 + 2) return false;
  for (let k = 0; k < KIND_COUNT; k++) {
    if (counts[k] >= 2) {
      counts[k] -= 2;
      const ok = canFormMelds(counts);
      counts[k] += 2;
      if (ok) return true;
    }
  }
  return false;
}

/** 某玩家当前计数数组 + 已亮面子数 → 是否已成胡牌型 */
function canWinWith(counts, meldsCount) {
  const needMelds = MELD_TARGET - meldsCount;
  if (needMelds < 0) return false;
  return isWinningCounts(counts, needMelds);
}

/** 玩家手牌计数 */
function handCounts(player) {
  return countsFromCards(player.hand);
}

/** 玩家当前是否可自摸/胡（手牌数 = 14 - 3 × 面子数） */
function canSelfWin(state, playerIdx) {
  const player = state.players[playerIdx];
  return canWinWith(handCounts(player), player.melds.length);
}

/** 玩家在出牌前（手牌 13 - 3 × 面子数）的所有听牌字序号 */
function tingKinds(state, playerIdx) {
  const player = state.players[playerIdx];
  const counts = handCounts(player);
  const result = [];
  for (let k = 0; k < KIND_COUNT; k++) {
    // 最多 4 张，手上已有 4 张时不可能再摸到第 5 张
    if (counts[k] >= COPIES) continue;
    counts[k] += 1;
    if (canWinWith(counts, player.melds.length)) result.push(k);
    counts[k] -= 1;
  }
  return result;
}

/** 以 kind 为被吃牌时，手牌中可组成顺子的两张牌组合（仅同组内） */
function chowOptions(kind, counts) {
  const base = Math.floor(kind / GROUP_SIZE) * GROUP_SIZE;
  const end = base + GROUP_SIZE; // 开区间
  const options = [];
  if (kind - 2 >= base && counts[kind - 2] > 0 && counts[kind - 1] > 0) {
    options.push([kind - 2, kind - 1]);
  }
  if (kind - 1 >= base && kind + 1 < end && counts[kind - 1] > 0 && counts[kind + 1] > 0) {
    options.push([kind - 1, kind + 1]);
  }
  if (kind + 2 < end && counts[kind + 1] > 0 && counts[kind + 2] > 0) {
    options.push([kind + 1, kind + 2]);
  }
  return options;
}

/* ------------------------------ 对局创建 ------------------------------ */

/**
 * 创建一局
 * @param {Object} options { names?: string[], humanIndex?: number, dealer?: number, rng?: () => number }
 */
function createGame(options) {
  const opts = options || {};
  const rng = opts.rng || Math.random;
  const humanIndex = typeof opts.humanIndex === 'number' ? opts.humanIndex : 0;
  const dealer = typeof opts.dealer === 'number' ? opts.dealer : 0;
  const names = opts.names || ['你', '阿福', '阿贵'];

  const deck = [];
  for (let id = 0; id < TOTAL_CARDS; id++) deck.push(id);
  const wall = shuffle(deck, rng);

  const players = [];
  for (let p = 0; p < PLAYER_COUNT; p++) {
    players.push({
      index: p,
      name: names[p] || ('牌友' + (p + 1)),
      isHuman: p === humanIndex,
      hand: [],
      melds: [],
      score: 0
    });
  }

  // 轮流发 13 张，庄家再多 1 张（共 14 张），其余留在牌墩
  for (let round = 0; round < DEAL_HAND; round++) {
    for (let p = 0; p < PLAYER_COUNT; p++) {
      players[p].hand.push(wall.pop());
    }
  }
  players[dealer].hand.push(wall.pop());
  for (let p = 0; p < PLAYER_COUNT; p++) sortHand(players[p].hand);

  return {
    players: players,
    wall: wall,
    dealer: dealer,
    turn: dealer,
    phase: 'discard', // 'discard' | 'draw' | 'over'
    lastDiscard: null, // { player, card }
    result: null,
    humanIndex: humanIndex
  };
}

/** 手牌按字序号、再按 id 排序（便于展示） */
function sortHand(hand) {
  hand.sort(function (a, b) {
    return cardKind(a) - cardKind(b) || a - b;
  });
  return hand;
}

/* ------------------------------ 摸牌 / 出牌 / 响应 ------------------------------ */

/**
 * 当前玩家摸牌。牌墩摸完则流局。
 * @returns 摸到的牌 id；若流局（或 phase 不是 draw）返回 null
 */
function drawForCurrent(state) {
  if (state.phase !== 'draw') return null;
  if (state.wall.length === 0) {
    finishDraw(state);
    return null;
  }
  const player = state.players[state.turn];
  const card = state.wall.pop();
  player.hand.push(card);
  sortHand(player.hand);
  state.phase = 'discard';
  return card;
}

/**
 * 计算某张打出的牌可触发的全部响应（按优先级排序：胡 → 碰 → 吃，同类按座次顺序）
 * @returns Array<{ player, type: 'win'|'pong'|'chow', kind, cards?: number[] }>
 */
function getClaims(state, fromPlayer, card) {
  const kind = cardKind(card);
  const wins = [];
  const pongs = [];
  const chows = [];

  // 胡：从出牌者下家起按座次顺序
  for (let d = 1; d < PLAYER_COUNT; d++) {
    const p = (fromPlayer + d) % PLAYER_COUNT;
    const player = state.players[p];
    const counts = handCounts(player);
    counts[kind] += 1;
    if (canWinWith(counts, player.melds.length)) {
      wins.push({ player: p, type: 'win', kind: kind });
    }
  }
  // 碰：任意其他玩家，按座次顺序
  for (let d = 1; d < PLAYER_COUNT; d++) {
    const p = (fromPlayer + d) % PLAYER_COUNT;
    const counts = handCounts(state.players[p]);
    if (counts[kind] >= 2) {
      pongs.push({ player: p, type: 'pong', kind: kind });
    }
  }
  // 吃：只有下家可以吃
  const next = (fromPlayer + 1) % PLAYER_COUNT;
  const nextCounts = handCounts(state.players[next]);
  const options = chowOptions(kind, nextCounts);
  for (let i = 0; i < options.length; i++) {
    chows.push({ player: next, type: 'chow', kind: kind, cards: options[i] });
  }
  return wins.concat(pongs, chows);
}

/**
 * 当前玩家打出一张手牌，返回可响应列表。
 * 之后调用方需调用 resolveClaims() 完成结算。
 */
function discardCard(state, cardId) {
  if (state.phase !== 'discard') return null;
  const player = state.players[state.turn];
  const idx = player.hand.indexOf(cardId);
  if (idx < 0) return null;
  player.hand.splice(idx, 1);
  state.lastDiscard = { player: state.turn, card: cardId };
  return getClaims(state, state.turn, cardId);
}

/** 从手牌中移除 n 张指定字序号的牌，返回是否成功 */
function removeKindsFromHand(player, kinds) {
  const need = countsFromKinds(kinds);
  const handCountsNow = countsFromCards(player.hand);
  for (let k = 0; k < KIND_COUNT; k++) {
    if (handCountsNow[k] < need[k]) return false;
  }
  player.hand = player.hand.filter(function (cardId) {
    const k = cardKind(cardId);
    if (need[k] > 0) {
      need[k] -= 1;
      return false;
    }
    return true;
  });
  return true;
}

/** 结算一个已确认的响应 */
function applyClaim(state, claim) {
  const player = state.players[claim.player];
  if (claim.type === 'win') {
    const from = state.lastDiscard ? state.lastDiscard.player : -1;
    const deltas = new Array(PLAYER_COUNT).fill(0);
    deltas[claim.player] += 3;
    if (from >= 0) deltas[from] -= 3;
    applyDeltas(state, deltas);
    state.phase = 'over';
    state.result = {
      type: 'win',
      winner: claim.player,
      selfDraw: false,
      from: from,
      deltas: deltas
    };
    return;
  }
  if (claim.type === 'pong') {
    removeKindsFromHand(player, [claim.kind, claim.kind]);
    player.melds.push({
      type: 'pong',
      kinds: [claim.kind, claim.kind, claim.kind],
      from: state.lastDiscard ? state.lastDiscard.player : -1
    });
  } else if (claim.type === 'chow') {
    removeKindsFromHand(player, claim.cards);
    const kinds = claim.cards.concat([claim.kind]).sort(function (a, b) { return a - b; });
    player.melds.push({
      type: 'chow',
      kinds: kinds,
      from: state.lastDiscard ? state.lastDiscard.player : -1
    });
  }
  state.turn = claim.player;
  state.phase = 'discard';
}

/**
 * 结算响应：accepted 为被接受的 claim 下标集合（数组或 Set）。
 * 按 claims 的优先级顺序取第一个被接受的执行；都不接受则转到下家摸牌。
 * @returns 被执行的 claim 或 null
 */
function resolveClaims(state, claims, accepted) {
  const set = accepted instanceof Set ? accepted : new Set(accepted || []);
  for (let i = 0; i < claims.length; i++) {
    if (set.has(i)) {
      applyClaim(state, claims[i]);
      return claims[i];
    }
  }
  // 无人要牌：轮到出牌者下家摸牌
  const from = state.lastDiscard ? state.lastDiscard.player : state.turn;
  state.turn = (from + 1) % PLAYER_COUNT;
  state.phase = 'draw';
  return null;
}

/** 自摸胡牌：赢家 +6，其余两家各 -3（三家合计为 0） */
function selfWin(state, playerIdx) {
  const deltas = new Array(PLAYER_COUNT).fill(0);
  for (let p = 0; p < PLAYER_COUNT; p++) deltas[p] = p === playerIdx ? 6 : -3;
  applyDeltas(state, deltas);
  state.phase = 'over';
  state.result = {
    type: 'win',
    winner: playerIdx,
    selfDraw: true,
    from: -1,
    deltas: deltas
  };
}

/** 流局 */
function finishDraw(state) {
  state.phase = 'over';
  state.result = {
    type: 'draw',
    winner: -1,
    selfDraw: false,
    from: -1,
    deltas: new Array(PLAYER_COUNT).fill(0)
  };
}

function applyDeltas(state, deltas) {
  for (let p = 0; p < PLAYER_COUNT; p++) {
    state.players[p].score += deltas[p];
  }
}

module.exports = {
  CHARS: CHARS,
  KIND_COUNT: KIND_COUNT,
  COPIES: COPIES,
  GROUP_SIZE: GROUP_SIZE,
  GROUP_COUNT: GROUP_COUNT,
  PLAYER_COUNT: PLAYER_COUNT,
  TOTAL_CARDS: TOTAL_CARDS,
  MELD_TARGET: MELD_TARGET,
  cardKind: cardKind,
  charOf: charOf,
  countsFromKinds: countsFromKinds,
  countsFromCards: countsFromCards,
  canFormMelds: canFormMelds,
  isWinningCounts: isWinningCounts,
  canWinWith: canWinWith,
  handCounts: handCounts,
  canSelfWin: canSelfWin,
  tingKinds: tingKinds,
  chowOptions: chowOptions,
  createGame: createGame,
  sortHand: sortHand,
  drawForCurrent: drawForCurrent,
  getClaims: getClaims,
  discardCard: discardCard,
  resolveClaims: resolveClaims,
  selfWin: selfWin,
  finishDraw: finishDraw
};
