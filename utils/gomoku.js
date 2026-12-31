/**
 * 五子棋 · 棋盘逻辑与电脑 AI（纯 JS，可 Node 单测）
 * ------------------------------------------------------------
 * 棋盘 15×15，黑先白后，任意方向连成 5 子（含 5 子以上）即胜。
 * AI：棋型打分 —— 对每个候选点分别计算「己方落子收益（攻）」与
 *   「对方落子收益（守）」，取 攻 + 0.95 × 守 最大者；
 *   能直接成五立即落子，对手成五威胁因权重极大自然会被拦截。
 *   候选点限定在已有棋子 2 格范围内，计算量很小。
 */

const SIZE = 15;
const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

const DIRECTIONS = [
  [0, 1],   // 横
  [1, 0],   // 竖
  [1, 1],   // 撇
  [1, -1]   // 捺
];

/* 棋型分值（按优先级从高到低，取首个命中的档位） */
const SCORE = {
  FIVE: 10000000,
  OPEN_FOUR: 1000000,
  FOUR: 100000,
  OPEN_THREE: 80000,
  SLEEP_THREE: 8000,
  OPEN_TWO: 5000,
  SLEEP_TWO: 600,
  ONE: 50
};

const PATTERNS = [
  { score: SCORE.FIVE, res: [/11111/] },
  { score: SCORE.OPEN_FOUR, res: [/011110/] },
  { score: SCORE.FOUR, res: [/11110/, /01111/, /11011/, /10111/, /11101/] },
  { score: SCORE.OPEN_THREE, res: [/011100/, /001110/, /011010/, /010110/] },
  {
    score: SCORE.SLEEP_THREE,
    res: [/11100/, /00111/, /11010/, /01011/, /10110/, /01101/, /11001/, /10011/]
  },
  { score: SCORE.OPEN_TWO, res: [/001100/, /011000/, /000110/, /010100/, /001010/, /010010/] },
  { score: SCORE.SLEEP_TWO, res: [/01100/, /00110/, /01010/, /010010/, /11000/, /00011/, /10010/, /01001/] },
  { score: SCORE.ONE, res: [/1/] }
];

/* ------------------------------ 基础棋盘操作 ------------------------------ */

function createBoard() {
  const board = new Array(SIZE * SIZE);
  for (let i = 0; i < board.length; i++) board[i] = EMPTY;
  return board;
}

function idx(r, c) {
  return r * SIZE + c;
}

function inBounds(r, c) {
  return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
}

function place(board, r, c, stone) {
  if (!inBounds(r, c) || board[idx(r, c)] !== EMPTY) return false;
  board[idx(r, c)] = stone;
  return true;
}

function remove(board, r, c) {
  if (!inBounds(r, c)) return;
  board[idx(r, c)] = EMPTY;
}

function isFull(board) {
  for (let i = 0; i < board.length; i++) {
    if (board[i] === EMPTY) return false;
  }
  return true;
}

/**
 * 判定 (r,c) 落子后是否成五
 * @returns {null | Array<[number, number]>} 成五的连线坐标（长度 ≥ 5）
 */
function checkWin(board, r, c, stone) {
  if (board[idx(r, c)] !== stone) return null;
  for (let d = 0; d < DIRECTIONS.length; d++) {
    const dr = DIRECTIONS[d][0];
    const dc = DIRECTIONS[d][1];
    const line = [[r, c]];
    let rr = r + dr;
    let cc = c + dc;
    while (inBounds(rr, cc) && board[idx(rr, cc)] === stone) {
      line.push([rr, cc]);
      rr += dr;
      cc += dc;
    }
    rr = r - dr;
    cc = c - dc;
    while (inBounds(rr, cc) && board[idx(rr, cc)] === stone) {
      line.unshift([rr, cc]);
      rr -= dr;
      cc -= dc;
    }
    if (line.length >= 5) return line;
  }
  return null;
}

/* ------------------------------ AI 棋型评估 ------------------------------ */

/**
 * 以 (r,c) 为落点（视为己方棋子），取某方向 9 格窗口
 * 字符含义：1 己方 2 对方 0 空 3 界外
 */
function lineAt(board, r, c, dr, dc, stone, opponent) {
  let line = '';
  for (let i = -4; i <= 4; i++) {
    const rr = r + dr * i;
    const cc = c + dc * i;
    if (!inBounds(rr, cc)) {
      line += '3';
    } else if (i === 0) {
      line += '1';
    } else {
      const v = board[idx(rr, cc)];
      if (v === EMPTY) line += '0';
      else if (v === stone) line += '1';
      else line += '2';
    }
  }
  return line;
}

/** 单方向棋型分 */
function dirValue(line) {
  for (let i = 0; i < PATTERNS.length; i++) {
    const group = PATTERNS[i];
    for (let j = 0; j < group.res.length; j++) {
      if (group.res[j].test(line)) return group.score;
    }
  }
  return 0;
}

/** 假设 stone 落在 (r,c) 的棋型总分（四个方向求和，可体现双三/双四等组合威胁） */
function pointScore(board, r, c, stone, opponent) {
  let total = 0;
  for (let d = 0; d < DIRECTIONS.length; d++) {
    const line = lineAt(board, r, c, DIRECTIONS[d][0], DIRECTIONS[d][1], stone, opponent);
    total += dirValue(line);
  }
  return total;
}

/** 候选落点：已有棋子 2 格范围内的空点 */
function collectCandidates(board) {
  const candidates = [];
  let hasStone = false;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (board[idx(r, c)] === EMPTY) continue;
      hasStone = true;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (inBounds(rr, cc) && board[idx(rr, cc)] === EMPTY) {
            candidates.push([rr, cc]);
          }
        }
      }
    }
  }
  if (!hasStone) return [[7, 7]];
  // 去重
  const seen = {};
  const unique = [];
  for (let i = 0; i < candidates.length; i++) {
    const key = candidates[i][0] * SIZE + candidates[i][1];
    if (!seen[key]) {
      seen[key] = true;
      unique.push(candidates[i]);
    }
  }
  return unique;
}

/**
 * AI 落子
 * @param {Array} board 棋盘
 * @param {number} aiStone 己方棋子（BLACK / WHITE）
 * @returns {{r:number,c:number}}
 */
function chooseMove(board, aiStone) {
  const opponent = aiStone === BLACK ? WHITE : BLACK;
  const candidates = collectCandidates(board);
  if (candidates.length === 1 && board[idx(candidates[0][0], candidates[0][1])] === EMPTY
    && candidates[0][0] === 7 && candidates[0][1] === 7) {
    return { r: 7, c: 7 };
  }

  let best = candidates[0];
  let bestScore = -Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const r = candidates[i][0];
    const c = candidates[i][1];
    const attack = pointScore(board, r, c, aiStone, opponent);
    if (attack >= SCORE.FIVE) return { r: r, c: c }; // 能成五直接赢
    const defense = pointScore(board, r, c, opponent, aiStone);
    // 进攻略优先于防守（同分时先出手）
    let score = attack + defense * 0.95;
    // 越靠中心越优先，避免开局边角落子
    score += (SIZE - 1 - Math.abs(r - 7) - Math.abs(c - 7)) * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = candidates[i];
    }
  }
  return { r: best[0], c: best[1] };
}

module.exports = {
  SIZE: SIZE,
  EMPTY: EMPTY,
  BLACK: BLACK,
  WHITE: WHITE,
  SCORE: SCORE,
  createBoard: createBoard,
  idx: idx,
  inBounds: inBounds,
  place: place,
  remove: remove,
  isFull: isFull,
  checkWin: checkWin,
  lineAt: lineAt,
  dirValue: dirValue,
  pointScore: pointScore,
  collectCandidates: collectCandidates,
  chooseMove: chooseMove
};
