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
 *   已吃/碰/提/跑出的面子计入 4 个之内。手牌数始终满足：13 - 3 × 已亮面子数。
 *
 * 【提 / 跑（4 张同字，占 1 个面子名额，但消耗 4 张牌，因此必须补 1 张牌）】
 *   提：自己手上凑齐 4 张同字（起手即有，或摸到第 4 张），在出牌阶段声明为面子，
 *       随后从牌墩补 1 张，再出牌。
 *   跑：两种来源，结算相同——
 *       · 手上已有 3 张同字，别家打出第 4 张（或自己摸到第 4 张，此时即「提」）；
 *       · 之前碰过某字，自己摸到 / 别家打出第 4 张，把碰升级为 4 张。
 *       跑之后同样从牌墩补 1 张，再出牌。
 *   补牌时牌墩若已空，则本局流局。
 *   牌数不变式：提 / 跑 + 补牌后，当前出牌者手牌 = 14 - 3 × 面子数（含 4 张面子按 1 个计），
 *   出牌后回到 13 - 3 × 面子数。
 *
 * 【报听（听牌加番）】
 *   自己出牌阶段，若打出某张牌后剩余手牌即可听牌，可声明「报听」：
 *   discardCard(state, cardId, true) —— 打出该牌并锁定报听状态（player.reportedTing = true）。
 *   报听后手牌锁定：轮到自己时只能「摸什么打什么」（只能打出刚摸到 / 补到的牌，即 player.lastDrawn），
 *   且不能再吃、碰、跑、提（selfDeclareOptions 返回空、getClaims 不再给该玩家非胡选项）；
 *   别人打出的牌若能胡仍可点炮胡。报听不可撤销，直到本局结束。
 *   报听玩家胡牌时视为多 1 个「番」。
 *
 * 【流程】
 *   出牌 discardCard(state, cardId[, reportTing]) 返回可响应的 claims（已按优先级
 *   胡 > 跑 > 碰 > 吃 排好序，同类按出牌者下家起的座次顺序）；调用方决定接受哪些
 *   claim 后交 resolveClaims() 结算；无人要牌则轮到下家摸牌（phase = 'draw'）。
 *   自己回合声明提 / 跑用 selfDeclareOptions() + declareSelf()；
 *   可报听的出牌用 tingDiscardOptions() 查询。
 *   phase: 'discard' 当前玩家需出牌 | 'draw' 当前玩家需摸牌 | 'over' 本局结束。
 *
 * 【计分（纯娱乐积分，与任何金钱无关）】
 *   番数 fan = 赢家已亮出的提 / 跑个数 +（赢家已报听则 +1）。
 *   自摸：赢家 +6 + 2 × fan，其余两家各 -(3 + fan)；
 *   点炮包三家：谁点炮谁包赔三家 —— 赢家 +6 + 2 × fan，点炮者 -(6 + 2 × fan)，另一家 0；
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

/** 由计数数组 + 已亮面子数计算听牌字序号（手牌数应为 13 - 3 × 面子数） */
function tingKindsFromCounts(counts, meldsCount) {
  const result = [];
  const work = counts.slice();
  for (let k = 0; k < KIND_COUNT; k++) {
    // 最多 4 张，手上已有 4 张时不可能再摸到第 5 张
    if (work[k] >= COPIES) continue;
    work[k] += 1;
    if (canWinWith(work, meldsCount)) result.push(k);
    work[k] -= 1;
  }
  return result;
}

/** 玩家在出牌前（手牌 13 - 3 × 面子数）的所有听牌字序号 */
function tingKinds(state, playerIdx) {
  const player = state.players[playerIdx];
  return tingKindsFromCounts(handCounts(player), player.melds.length);
}

/**
 * 出牌阶段：打出后可让剩余手牌听牌的字序号列表（手牌 14 - 3 × 面子数）。
 * 已报听 / 非自己出牌阶段返回空数组。
 */
function tingDiscardOptions(state, playerIdx) {
  const player = state.players[playerIdx];
  if (state.phase !== 'discard' || state.turn !== playerIdx) return [];
  if (player.reportedTing) return [];
  const counts = handCounts(player);
  const options = [];
  for (let k = 0; k < KIND_COUNT; k++) {
    if (counts[k] === 0) continue;
    counts[k] -= 1;
    if (tingKindsFromCounts(counts, player.melds.length).length > 0) options.push(k);
    counts[k] += 1;
  }
  return options;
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
      score: 0,
      reportedTing: false, // 是否已报听（听牌加番，报听后只能摸什么打什么）
      lastDrawn: null      // 本回合刚摸到 / 补到的牌 id（报听后只允许打出它）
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
  player.lastDrawn = card;
  sortHand(player.hand);
  state.phase = 'discard';
  return card;
}

/* ------------------------------ 提 / 跑（4 张同字） ------------------------------ */

/** 找玩家已亮出的「碰」面子（用于升级成跑） */
function pongMeldOf(player, kind) {
  for (let i = 0; i < player.melds.length; i++) {
    const m = player.melds[i];
    if (m.type === 'pong' && m.kinds[0] === kind) return m;
  }
  return null;
}

/** 统计某玩家已亮出的提 / 跑（4 张面子）数量，用于加番计分 */
function tripletSetCount(player) {
  let n = 0;
  for (let i = 0; i < player.melds.length; i++) {
    const t = player.melds[i].type;
    if (t === 'ti' || t === 'pao') n += 1;
  }
  return n;
}

/**
 * 赢家番数：已亮出的提 / 跑个数 +（已报听则 +1）。
 * 计分时 fan 每 +1：自摸赢家 +2、其余两家各 -1；点炮包三家时赢家 +2、点炮者 -2。
 */
function fanCount(player) {
  return tripletSetCount(player) + (player.reportedTing ? 1 : 0);
}

/**
 * 补一张牌（提 / 跑之后）：
 * 把补到的牌放进手牌，并把出牌权交回 playerIdx；若牌墩已空则流局。
 * @returns 补到的牌 id；流局（或 phase 已结束）返回 null
 */
function drawReplacement(state, playerIdx) {
  if (state.phase === 'over') return null;
  if (state.wall.length === 0) {
    finishDraw(state);
    return null;
  }
  const player = state.players[playerIdx];
  const card = state.wall.pop();
  player.hand.push(card);
  player.lastDrawn = card;
  sortHand(player.hand);
  state.turn = playerIdx;
  state.phase = 'discard';
  return card;
}

/**
 * 当前出牌者可以「提 / 跑」的选项（只在自己的出牌阶段调用）：
 *   · 手上 4 张同字 → { type: 'ti', kind }
 *   · 之前碰过该字且手上摸到第 4 张 → { type: 'pao', kind, mode: 'upgrade' }
 * 已报听的玩家手牌锁定，返回空数组。
 */
function selfDeclareOptions(state, playerIdx) {
  const player = state.players[playerIdx];
  if (player.reportedTing) return [];
  const counts = handCounts(player);
  const options = [];
  for (let k = 0; k < KIND_COUNT; k++) {
    if (counts[k] >= COPIES) {
      options.push({ type: 'ti', kind: k });
    } else if (counts[k] >= 1 && pongMeldOf(player, k)) {
      options.push({ type: 'pao', kind: k, mode: 'upgrade' });
    }
  }
  return options;
}

/**
 * 声明提 / 跑（自己回合：起手四张、摸到第 4 张、碰后摸到第 4 张）
 * 提：手牌 4 张同字整体亮出为面子；跑：碰 + 手上的第 4 张升级为 4 张面子。
 * 之后自动补 1 张牌，出牌权仍在 playerIdx（可继续提 / 跑 / 自摸 / 出牌）。
 * @returns 补到的牌 id；不满足条件或补牌时流局返回 null
 */
function declareSelf(state, playerIdx, kind, type) {
  if (state.phase !== 'discard' || state.turn !== playerIdx) return null;
  const player = state.players[playerIdx];
  if (player.reportedTing) return null; // 已报听：手牌锁定，不能再提 / 跑
  const counts = handCounts(player);
  if (type === 'ti') {
    if (counts[kind] < COPIES) return null;
    removeKindsFromHand(player, [kind, kind, kind, kind]);
    player.melds.push({
      type: 'ti',
      kinds: [kind, kind, kind, kind],
      from: playerIdx
    });
  } else if (type === 'pao') {
    const meld = pongMeldOf(player, kind);
    if (!meld || counts[kind] < 1) return null;
    removeKindsFromHand(player, [kind]);
    meld.type = 'pao';
    meld.kinds = [kind, kind, kind, kind];
    meld.claimedFrom = playerIdx;
  } else {
    return null;
  }
  return drawReplacement(state, playerIdx);
}

/**
 * 计算某张打出的牌可触发的全部响应（按优先级排序：胡 → 跑 → 碰 → 吃，同类按座次顺序）
 * @returns Array<{ player, type: 'win'|'pao'|'pong'|'chow', kind, cards?: number[], mode?: string }>
 */
function getClaims(state, fromPlayer, card) {
  const kind = cardKind(card);
  const wins = [];
  const paos = [];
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
  // 跑：优先于碰（4 张 > 3 张），按座次顺序
  //   · mode 'upgrade'：已碰过该字，拿到第 4 张 → 把碰升级成 4 张
  //   · mode 'hand'：手上已有 3 张该字 → 用这 3 张 + 打出的第 4 张凑成 4 张
  //   已报听的玩家手牌锁定，不能要牌
  for (let d = 1; d < PLAYER_COUNT; d++) {
    const p = (fromPlayer + d) % PLAYER_COUNT;
    const player = state.players[p];
    if (player.reportedTing) continue;
    if (pongMeldOf(player, kind)) {
      paos.push({ player: p, type: 'pao', kind: kind, mode: 'upgrade' });
    } else if (handCounts(player)[kind] >= 3) {
      paos.push({ player: p, type: 'pao', kind: kind, mode: 'hand' });
    }
  }
  // 碰：任意其他玩家，手上有 2 张同字；有 3 张时只给「跑」（跑严格更优）；报听后不能碰
  for (let d = 1; d < PLAYER_COUNT; d++) {
    const p = (fromPlayer + d) % PLAYER_COUNT;
    const player = state.players[p];
    if (player.reportedTing) continue;
    const counts = handCounts(player);
    if (counts[kind] === 2) {
      pongs.push({ player: p, type: 'pong', kind: kind });
    }
  }
  // 吃：只有下家可以吃；报听后不能吃
  const next = (fromPlayer + 1) % PLAYER_COUNT;
  if (!state.players[next].reportedTing) {
    const nextCounts = handCounts(state.players[next]);
    const options = chowOptions(kind, nextCounts);
    for (let i = 0; i < options.length; i++) {
      chows.push({ player: next, type: 'chow', kind: kind, cards: options[i] });
    }
  }
  return wins.concat(paos, pongs, chows);
}

/**
 * 当前玩家打出一张手牌，返回可响应列表。
 * @param {boolean} [reportTing] 是否同时「报听」：要求打出这张后剩余手牌已听牌，
 *        成功后该玩家进入报听锁定状态（只能摸什么打什么、不能再吃碰跑提，胡牌 +1 番）。
 *        不满足报听条件时不做任何修改并返回 null。
 * 之后调用方需调用 resolveClaims() 完成结算。
 */
function discardCard(state, cardId, reportTing) {
  if (state.phase !== 'discard') return null;
  const player = state.players[state.turn];
  const idx = player.hand.indexOf(cardId);
  if (idx < 0) return null;
  // 报听后手牌锁定：只能打出刚摸到 / 补到的那张牌（摸什么打什么）
  if (player.reportedTing && cardId !== player.lastDrawn) return null;
  const wantReport = !!reportTing && !player.reportedTing;
  if (wantReport) {
    const counts = handCounts(player);
    counts[cardKind(cardId)] -= 1;
    if (tingKindsFromCounts(counts, player.melds.length).length === 0) return null;
    player.reportedTing = true;
  }
  player.hand.splice(idx, 1);
  player.lastDrawn = null;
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
    // 点炮包三家：点炮者一人按自摸口径赔付 —— 赢家 +6 + 2×fan，点炮者 -(6 + 2×fan)，另一家 0
    const pay = 6 + 2 * fanCount(player);
    deltas[claim.player] += pay;
    if (from >= 0) deltas[from] -= pay;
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
  if (claim.type === 'pao') {
    // 跑：4 张同字成面子，然后补 1 张牌再出牌
    player.lastDrawn = null;
    if (claim.mode === 'upgrade') {
      const meld = pongMeldOf(player, claim.kind);
      if (meld) {
        meld.type = 'pao';
        meld.kinds = [claim.kind, claim.kind, claim.kind, claim.kind];
        meld.claimedFrom = state.lastDiscard ? state.lastDiscard.player : -1;
      }
    } else {
      removeKindsFromHand(player, [claim.kind, claim.kind, claim.kind]);
      player.melds.push({
        type: 'pao',
        kinds: [claim.kind, claim.kind, claim.kind, claim.kind],
        from: state.lastDiscard ? state.lastDiscard.player : -1
      });
    }
    // 补牌；牌墩已空则流局（phase 变为 'over'）
    drawReplacement(state, claim.player);
    return;
  }
  if (claim.type === 'pong') {
    player.lastDrawn = null;
    removeKindsFromHand(player, [claim.kind, claim.kind]);
    player.melds.push({
      type: 'pong',
      kinds: [claim.kind, claim.kind, claim.kind],
      from: state.lastDiscard ? state.lastDiscard.player : -1
    });
  } else if (claim.type === 'chow') {
    player.lastDrawn = null;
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

/**
 * 自摸胡牌：赢家 +6 + 2×fan，其余两家各 -(3 + fan)（三家合计为 0）。
 * fan = 赢家的提/跑个数 +（已报听则 +1）。
 */
function selfWin(state, playerIdx) {
  const fan = fanCount(state.players[playerIdx]);
  const deltas = new Array(PLAYER_COUNT).fill(0);
  for (let p = 0; p < PLAYER_COUNT; p++) {
    deltas[p] = p === playerIdx ? 6 + 2 * fan : -3 - fan;
  }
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
  tingKindsFromCounts: tingKindsFromCounts,
  tingDiscardOptions: tingDiscardOptions,
  chowOptions: chowOptions,
  createGame: createGame,
  sortHand: sortHand,
  drawForCurrent: drawForCurrent,
  pongMeldOf: pongMeldOf,
  tripletSetCount: tripletSetCount,
  fanCount: fanCount,
  drawReplacement: drawReplacement,
  selfDeclareOptions: selfDeclareOptions,
  declareSelf: declareSelf,
  getClaims: getClaims,
  discardCard: discardCard,
  resolveClaims: resolveClaims,
  selfWin: selfWin,
  finishDraw: finishDraw
};
