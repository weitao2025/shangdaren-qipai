/**
 * 上大人字牌 · 电脑玩家 AI（启发式）
 * ------------------------------------------------------------
 * 思路：给「手牌局势」打分，出牌时选「打出后剩余手牌价值最高」的那张；
 * 碰/吃时比较「开面子收益(+3)」与「拆牌损失」，划算才要。
 *
 * 局势评分把 8 组牌分开评估（组内只有顺子与刻子，组间互不影响）：
 *   面子 = 3 分，对子（等刻子）= 1 分，相邻搭子（等顺子）= 0.6 分。
 * 只做启发式评估，保证普通玩家体验即可，不追求最优解。
 */

const engine = require('./zhipai-engine.js');

const KIND_COUNT = engine.KIND_COUNT;
const GROUP_SIZE = engine.GROUP_SIZE;
const GROUP_COUNT = engine.GROUP_COUNT;

const MELD_VALUE = 3.0;
const PAIR_VALUE = 1.0;
const TAATSU_VALUE = 0.6;

/**
 * 单组 3 字（counts: a,b,c）的局势分：
 * 枚举组内顺子个数 s，剩余各取最多刻子，再对余牌评估对子/搭子。
 */
function groupValue(a, b, c) {
  let best = 0;
  const maxS = Math.min(a, b, c);
  for (let s = 0; s <= maxS; s++) {
    const ra = a - s;
    const rb = b - s;
    const rc = c - s;
    const melds = s + Math.floor(ra / 3) + Math.floor(rb / 3) + Math.floor(rc / 3);
    const ea = ra % 3;
    const eb = rb % 3;
    const ec = rc % 3;
    // 余牌（各 0~2 张）：对子优先，其次相邻搭子（上+人 不相邻，不算搭子）
    let partial = 0;
    if (ea >= 2) partial += PAIR_VALUE;
    if (eb >= 2) partial += PAIR_VALUE;
    if (ec >= 2) partial += PAIR_VALUE;
    const la = ea % 2;
    const lb = eb % 2;
    const lc = ec % 2;
    if (la && lb) partial += TAATSU_VALUE;
    else if (lb && lc) partial += TAATSU_VALUE;
    const value = melds * MELD_VALUE + partial;
    if (value > best) best = value;
  }
  return best;
}

/** 整手牌（计数数组）局势分 */
function evalCounts(counts) {
  let total = 0;
  let hasPair = false;
  for (let g = 0; g < GROUP_COUNT; g++) {
    const i = g * GROUP_SIZE;
    const a = counts[i];
    const b = counts[i + 1];
    const c = counts[i + 2];
    total += groupValue(a, b, c);
    if (a >= 2 || b >= 2 || c >= 2) hasPair = true;
  }
  // 有一对可以当将，略微加分
  if (hasPair) total += 0.2;
  return total;
}

/**
 * 选择要打出的牌
 * @returns 手牌中的某张牌 id
 */
function chooseDiscard(state, playerIdx) {
  const player = state.players[playerIdx];
  const counts = engine.countsFromCards(player.hand);
  const kinds = [];
  for (let k = 0; k < KIND_COUNT; k++) {
    if (counts[k] > 0) kinds.push(k);
  }
  if (kinds.length === 0) return player.hand[0];

  let bestScore = -Infinity;
  let candidates = [];
  for (let i = 0; i < kinds.length; i++) {
    const k = kinds[i];
    counts[k] -= 1;
    const score = evalCounts(counts) + Math.random() * 0.01; // 微扰打破平局
    counts[k] += 1;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      candidates = [k];
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      candidates.push(k);
    }
  }
  const pickKind = candidates[Math.floor(Math.random() * candidates.length)];
  // 在该字的多张牌里取最后一张（牌面等价，取哪张都不影响规则）
  let picked = -1;
  for (let i = 0; i < player.hand.length; i++) {
    if (engine.cardKind(player.hand[i]) === pickKind) picked = player.hand[i];
  }
  return picked;
}

/**
 * 从可选项中决定响应（碰/吃/胡/跑）
 * @param {Object} state
 * @param {number} playerIdx
 * @param {Array} options 该玩家可选的 claim 列表（同玩家的选项，按优先级排序）
 * @returns 选中的 claim 对象，或 null 表示过
 */
function chooseClaim(state, playerIdx, options) {
  if (!options || options.length === 0) return null;
  // 能胡必胡
  for (let i = 0; i < options.length; i++) {
    if (options[i].type === 'win') return options[i];
  }
  // 能跑必跑：4 张同字成面子（占 1 个面子名额）还白赚一张补牌，严格划算
  for (let i = 0; i < options.length; i++) {
    if (options[i].type === 'pao') return options[i];
  }
  const player = state.players[playerIdx];
  const before = engine.countsFromCards(player.hand);
  const baseScore = evalCounts(before);

  let best = null;
  let bestGain = -Infinity;
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    const after = before.slice();
    if (option.type === 'pong') {
      after[option.kind] -= 2;
    } else if (option.type === 'chow') {
      after[option.cards[0]] -= 1;
      after[option.cards[1]] -= 1;
    } else {
      continue;
    }
    const gain = MELD_VALUE + evalCounts(after) - baseScore;
    // 碰积极一些，吃略保守（吃容易拆散手牌）
    const threshold = option.type === 'pong' ? 0.1 : 0.6;
    if (gain >= threshold && gain > bestGain) {
      bestGain = gain;
      best = option;
    }
  }
  return best;
}

/**
 * 自己回合是否声明「提 / 跑」：提和跑都占 1 个面子名额、消耗 4 张牌并补 1 张牌，
 * 对电脑而言永远是划算的，直接取第一个选项；没有则返回 null。
 * @returns { type:'ti'|'pao', kind, mode? } | null
 */
function chooseSelfDeclare(state, playerIdx) {
  const options = engine.selfDeclareOptions(state, playerIdx);
  if (!options || options.length === 0) return null;
  // 先提后跑（次序不影响结果，仅让日志稳定）
  for (let i = 0; i < options.length; i++) {
    if (options[i].type === 'ti') return options[i];
  }
  return options[0];
}

/**
 * 报听决策：若存在「打出后即可听牌」的打法，选一个最有利的打出并报听。
 * 打分 = 打出后手牌的局势分 + 0.2 × 听牌张数（听口越多越好）+ 微扰打破平局。
 * @returns 要打出的牌 id；没有听牌打法（或已报听 / 非自己回合）返回 -1
 */
function chooseTingDiscard(state, playerIdx) {
  const player = state.players[playerIdx];
  if (state.phase !== 'discard' || state.turn !== playerIdx) return -1;
  if (player.reportedTing) return -1;
  const options = engine.tingDiscardOptions(state, playerIdx);
  if (!options || options.length === 0) return -1;
  const counts = engine.countsFromCards(player.hand);
  let bestKind = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < options.length; i++) {
    const k = options[i];
    counts[k] -= 1;
    const waits = engine.tingKindsFromCounts(counts, player.melds.length).length;
    const score = evalCounts(counts) + waits * 0.2 + Math.random() * 0.01;
    counts[k] += 1;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestKind = k;
    }
  }
  if (bestKind < 0) return -1;
  for (let i = 0; i < player.hand.length; i++) {
    if (engine.cardKind(player.hand[i]) === bestKind) return player.hand[i];
  }
  return -1;
}

module.exports = {
  groupValue: groupValue,
  evalCounts: evalCounts,
  chooseDiscard: chooseDiscard,
  chooseClaim: chooseClaim,
  chooseSelfDeclare: chooseSelfDeclare,
  chooseTingDiscard: chooseTingDiscard
};
