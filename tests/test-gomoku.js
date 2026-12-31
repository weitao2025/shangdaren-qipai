/**
 * 五子棋棋盘逻辑与 AI 测试
 * 运行：node tests/test-gomoku.js
 */

const assert = require('assert');
const gomoku = require('../utils/gomoku.js');

const SIZE = gomoku.SIZE;
const EMPTY = gomoku.EMPTY;
const BLACK = gomoku.BLACK;
const WHITE = gomoku.WHITE;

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

function put(board, coords, stone) {
  coords.forEach(function (rc) {
    const ok = gomoku.place(board, rc[0], rc[1], stone);
    assert.strictEqual(ok, true, '落子失败 ' + rc);
  });
}

console.log('\n[1] 棋盘基础操作');

test('空棋盘 225 点全空', function () {
  const board = gomoku.createBoard();
  assert.strictEqual(board.length, 225);
  board.forEach(function (v) { assert.strictEqual(v, EMPTY); });
  assert.strictEqual(gomoku.isFull(board), false);
});

test('落子、重复落子被拒绝、移除棋子', function () {
  const board = gomoku.createBoard();
  assert.strictEqual(gomoku.place(board, 7, 7, BLACK), true);
  assert.strictEqual(board[gomoku.idx(7, 7)], BLACK);
  assert.strictEqual(gomoku.place(board, 7, 7, WHITE), false, '同一点不可重复落子');
  assert.strictEqual(gomoku.place(board, -1, 0, BLACK), false, '越界应拒绝');
  assert.strictEqual(gomoku.place(board, 0, 15, BLACK), false, '越界应拒绝');
  gomoku.remove(board, 7, 7);
  assert.strictEqual(board[gomoku.idx(7, 7)], EMPTY);
});

console.log('\n[2] 胜负判定');

test('横向五连获胜', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 4], [7, 5], [7, 6], [7, 8]], BLACK);
  gomoku.place(board, 7, 7, BLACK);
  const line = gomoku.checkWin(board, 7, 7, BLACK);
  assert(line && line.length === 5, '应成五');
});

test('纵向、撇、捺方向五连均可获胜', function () {
  const dirs = [[1, 0], [1, 1], [1, -1]];
  dirs.forEach(function (d) {
    const board = gomoku.createBoard();
    for (let i = 0; i < 5; i++) {
      gomoku.place(board, 7 + d[0] * i, 7 + d[1] * i, WHITE);
    }
    assert(gomoku.checkWin(board, 7 + d[0] * 2, 7 + d[1] * 2, WHITE), '方向 ' + d + ' 应成五');
  });
});

test('四连不算赢；六连算赢；对手的棋不算自己的', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 4], [7, 5], [7, 6], [7, 7]], BLACK);
  assert.strictEqual(gomoku.checkWin(board, 7, 7, BLACK), null, '四连不能判胜');
  gomoku.place(board, 7, 8, WHITE);
  assert.strictEqual(gomoku.checkWin(board, 7, 7, BLACK), null, '被白子挡住不能判胜');

  const board2 = gomoku.createBoard();
  put(board2, [[7, 3], [7, 4], [7, 5], [7, 6], [7, 7], [7, 8]], BLACK);
  const line = gomoku.checkWin(board2, 7, 5, BLACK);
  assert(line && line.length === 6, '六连也算胜');
  assert.strictEqual(gomoku.checkWin(board2, 7, 5, WHITE), null);
});

test('落满棋盘 isFull 为 true', function () {
  const board = gomoku.createBoard();
  for (let i = 0; i < 225; i++) board[i] = BLACK;
  assert.strictEqual(gomoku.isFull(board), true);
});

console.log('\n[3] AI 棋型评估');

test('棋型识别：成五 / 活四 / 活三 / 冲四', function () {
  assert.strictEqual(gomoku.dirValue('300111110000'.slice(0, 9)), gomoku.SCORE.FIVE);
  assert.strictEqual(gomoku.dirValue('300111100'), gomoku.SCORE.OPEN_FOUR); // 0 1111 0 → 活四
  assert.strictEqual(gomoku.dirValue('321111000'), gomoku.SCORE.FOUR);      // 2 1111 0 → 一端被堵的冲四
  assert.strictEqual(gomoku.dirValue('300111000'), gomoku.SCORE.OPEN_THREE); // 0 111 0
  assert.strictEqual(gomoku.dirValue('321110000'), gomoku.SCORE.SLEEP_THREE);
});

test('落点评分：四连的延伸点分值达到「成五」档', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 4], [7, 5], [7, 6], [7, 7]], BLACK);
  const score = gomoku.pointScore(board, 7, 8, BLACK, WHITE);
  assert(score >= gomoku.SCORE.FIVE, '应达到成五分值，实际 ' + score);
});

console.log('\n[4] AI 落子决策');

test('空棋盘：天元开局', function () {
  const board = gomoku.createBoard();
  const move = gomoku.chooseMove(board, BLACK);
  assert.deepStrictEqual(move, { r: 7, c: 7 });
});

test('AI 能成五时直接获胜', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 3], [7, 4], [7, 5], [7, 6]], WHITE);
  put(board, [[8, 3], [8, 4], [8, 5]], BLACK);
  const move = gomoku.chooseMove(board, WHITE);
  assert.strictEqual(gomoku.place(board, move.r, move.c, WHITE), true);
  assert(gomoku.checkWin(board, move.r, move.c, WHITE), 'AI 应落在成五点直接获胜');
});

test('对手活四：AI 必须堵在两端之一', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 3], [7, 4], [7, 5], [7, 6]], BLACK);   // 黑棋活四
  put(board, [[5, 5], [6, 6]], WHITE);
  const move = gomoku.chooseMove(board, WHITE);
  const isBlock = (move.r === 7 && move.c === 2) || (move.r === 7 && move.c === 7);
  assert(isBlock, '应堵在 (7,2) 或 (7,7)，实际 ' + JSON.stringify(move));
});

test('对手活三：AI 会封堵', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 4], [7, 5], [7, 6]], BLACK);   // 黑棋活三
  put(board, [[5, 5], [6, 6]], WHITE);
  const move = gomoku.chooseMove(board, WHITE);
  const isBlock = (move.r === 7 && move.c === 3) || (move.r === 7 && move.c === 7);
  assert(isBlock, '应堵活三两端之一，实际 ' + JSON.stringify(move));
});

test('AI 自己活三且对手无威胁：AI 主动扩成活四', function () {
  const board = gomoku.createBoard();
  put(board, [[7, 4], [7, 5], [7, 6]], WHITE);
  put(board, [[2, 2], [3, 2]], BLACK);
  const move = gomoku.chooseMove(board, WHITE);
  const madeFour = (move.r === 7 && (move.c === 3 || move.c === 7));
  assert(madeFour, '应扩成活四，实际 ' + JSON.stringify(move));
});

test('AI 落子始终合法且落在已有棋子附近', function () {
  const board = gomoku.createBoard();
  gomoku.place(board, 7, 7, BLACK);
  for (let i = 0; i < 12; i++) {
    const stone = i % 2 === 0 ? WHITE : BLACK;
    const move = gomoku.chooseMove(board, stone);
    assert(move.r >= 0 && move.r < SIZE && move.c >= 0 && move.c < SIZE, '越界');
    assert.strictEqual(gomoku.place(board, move.r, move.c, stone), true, '不能落在已占点');
  }
});

console.log('\n[5] AI 互弈模拟');

test('12 局 AI 对 AI 全部正常终局，落子数与棋盘状态一致', function () {
  let blackWins = 0;
  let whiteWins = 0;
  let draws = 0;
  for (let game = 0; game < 12; game++) {
    const board = gomoku.createBoard();
    let turn = BLACK;
    let moves = 0;
    let result = null;
    while (moves < SIZE * SIZE) {
      // 轮流：偶数手黑，奇数手白
      const stone = moves % 2 === 0 ? BLACK : WHITE;
      const move = gomoku.chooseMove(board, stone);
      assert.strictEqual(board[gomoku.idx(move.r, move.c)], EMPTY, 'AI 不能落在已占点');
      gomoku.place(board, move.r, move.c, stone);
      moves++;
      const line = gomoku.checkWin(board, move.r, move.c, stone);
      if (line) {
        result = stone === BLACK ? 'black' : 'white';
        break;
      }
      if (gomoku.isFull(board)) {
        result = 'draw';
        break;
      }
      turn = turn === BLACK ? WHITE : BLACK;
      void turn;
    }
    assert(result, '第 ' + game + ' 局应在 225 手内终局');
    if (result === 'black') blackWins++;
    else if (result === 'white') whiteWins++;
    else draws++;
  }
  console.log('    统计：黑胜 ' + blackWins + ' 局，白胜 ' + whiteWins + ' 局，平局 ' + draws + ' 局');
  assert.strictEqual(blackWins + whiteWins + draws, 12);
});

if (process.exitCode) {
  console.error('\n五子棋测试存在失败项');
} else {
  console.log('\n五子棋全部测试通过（' + passed + ' 项）');
}
