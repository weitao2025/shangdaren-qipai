/**
 * 五子棋 · 对局页
 * 棋盘用 Canvas 2D 绘制，逻辑在 utils/gomoku.js；人类执黑先行，电脑执白。
 */

const gomoku = require('../../utils/gomoku.js');
const storage = require('../../utils/storage.js');

const SIZE = gomoku.SIZE;
const EMPTY = gomoku.EMPTY;
const BLACK = gomoku.BLACK;
const WHITE = gomoku.WHITE;
const AI_DELAY = 320;
const STAR_POINTS = [[3, 3], [3, 11], [11, 3], [11, 11], [7, 7]];

Page({
  data: {
    statusText: '你执黑先行，点击棋盘落子',
    thinking: false,
    canUndo: false,
    stats: { games: 0, wins: 0, loses: 0 },
    resultVisible: false,
    resultTitle: '',
    resultSub: '',
    resultWin: false
  },

  onReady() {
    this._timers = [];
    this._initGame();
    this._initCanvas();
  },

  onShow() {
    if (this.ctx) this.refreshStats();
  },

  onUnload() {
    this.clearTimers();
    this.canvas = null;
    this.ctx = null;
  },

  clearTimers() {
    const timers = this._timers || [];
    for (let i = 0; i < timers.length; i++) clearTimeout(timers[i]);
    this._timers = [];
  },

  /* ------------------------------ 初始化 ------------------------------ */

  _initGame() {
    this.board = gomoku.createBoard();
    this.moves = [];
    this.over = false;
    this.winLine = null;
    this.thinking = false;
  },

  _initCanvas() {
    const that = this;
    const query = wx.createSelectorQuery().in(this);
    query.select('#board').fields({ node: true, size: true }).exec(function (res) {
      if (!res || !res[0] || !res[0].node) {
        wx.showToast({ title: '棋盘初始化失败，请重进页面', icon: 'none' });
        return;
      }
      const canvas = res[0].node;
      const width = res[0].width;
      const height = res[0].height;
      let dpr = 2;
      try {
        const info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync();
        dpr = info.pixelRatio || 2;
      } catch (e) {
        dpr = 2;
      }
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);

      that.canvas = canvas;
      that.ctx = ctx;
      const padding = width * 0.05;
      that.geo = {
        width: width,
        height: height,
        padding: padding,
        cell: (width - padding * 2) / (SIZE - 1)
      };

      wx.createSelectorQuery().in(that).select('#board').boundingClientRect(function (rect) {
        that.rect = rect;
      }).exec();

      that.refreshStats();
      that.draw();
    });
  },

  refreshStats() {
    this.setData({ stats: storage.getGomokuStats() });
  },

  /* ------------------------------ 绘制 ------------------------------ */

  draw() {
    const ctx = this.ctx;
    const geo = this.geo;
    if (!ctx || !geo) return;

    const w = geo.width;
    const h = geo.height;
    const p = geo.padding;
    const cell = geo.cell;
    const end = p + cell * (SIZE - 1);

    ctx.clearRect(0, 0, w, h);

    // 木纹底色
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#ecd09a');
    bg.addColorStop(0.5, '#dcb677');
    bg.addColorStop(1, '#c99e5c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 网格线
    ctx.strokeStyle = 'rgba(84, 52, 16, 0.78)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < SIZE; i++) {
      const pos = p + i * cell;
      ctx.moveTo(p, pos);
      ctx.lineTo(end, pos);
      ctx.moveTo(pos, p);
      ctx.lineTo(pos, end);
    }
    ctx.stroke();

    // 外框
    ctx.lineWidth = 2;
    ctx.strokeRect(p, p, end - p, end - p);

    // 星位
    ctx.fillStyle = 'rgba(60, 35, 10, 0.85)';
    for (let i = 0; i < STAR_POINTS.length; i++) {
      const r = STAR_POINTS[i][0];
      const c = STAR_POINTS[i][1];
      ctx.beginPath();
      ctx.arc(p + c * cell, p + r * cell, Math.max(2.5, cell * 0.11), 0, Math.PI * 2);
      ctx.fill();
    }

    // 棋子
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const v = this.board[gomoku.idx(r, c)];
        if (v !== EMPTY) this._drawStone(r, c, v);
      }
    }

    // 最后一手标记
    if (this.moves.length > 0) {
      const last = this.moves[this.moves.length - 1];
      ctx.beginPath();
      ctx.arc(p + last.c * cell, p + last.r * cell, Math.max(2, cell * 0.15), 0, Math.PI * 2);
      ctx.strokeStyle = last.p === BLACK ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.8)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 成五连线
    if (this.winLine && this.winLine.length >= 2) {
      const a = this.winLine[0];
      const b = this.winLine[this.winLine.length - 1];
      ctx.beginPath();
      ctx.moveTo(p + a[1] * cell, p + a[0] * cell);
      ctx.lineTo(p + b[1] * cell, p + b[0] * cell);
      ctx.strokeStyle = 'rgba(214, 48, 38, 0.92)';
      ctx.lineWidth = Math.max(3, cell * 0.15);
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  },

  _drawStone(r, c, stone) {
    const ctx = this.ctx;
    const geo = this.geo;
    const x = geo.padding + c * geo.cell;
    const y = geo.padding + r * geo.cell;
    const radius = geo.cell * 0.44;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1.5;
    const grad = ctx.createRadialGradient(
      x - radius * 0.35, y - radius * 0.35, radius * 0.12,
      x, y, radius
    );
    if (stone === BLACK) {
      grad.addColorStop(0, '#707070');
      grad.addColorStop(0.45, '#2b2b2b');
      grad.addColorStop(1, '#050505');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.6, '#f1ede4');
      grad.addColorStop(1, '#c6c0b1');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  /* ------------------------------ 落子交互 ------------------------------ */

  onBoardTouch(e) {
    if (!this.canvas || !this.rect || this.over || this.thinking) return;
    const touch = e.touches && e.touches[0];
    if (!touch) return;
    const x = touch.clientX - this.rect.left;
    const y = touch.clientY - this.rect.top;
    const geo = this.geo;
    const c = Math.round((x - geo.padding) / geo.cell);
    const r = Math.round((y - geo.padding) / geo.cell);
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return;

    // 点击离交叉点太远则不响应，避免误触
    const px = geo.padding + c * geo.cell;
    const py = geo.padding + r * geo.cell;
    const dist = Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
    if (dist > geo.cell * 0.62) return;

    if (this.board[gomoku.idx(r, c)] !== EMPTY) {
      wx.showToast({ title: '这里已经有子了', icon: 'none' });
      return;
    }
    this._humanMove(r, c);
  },

  _humanMove(r, c) {
    this._placeStone(r, c, BLACK);
    const line = gomoku.checkWin(this.board, r, c, BLACK);
    if (line) {
      this.winLine = line;
      this.over = true;
      this.draw();
      this._finish('win');
      return;
    }
    if (gomoku.isFull(this.board)) {
      this.over = true;
      this.draw();
      this._finish('draw');
      return;
    }
    this.thinking = true;
    this.setData({ thinking: true, canUndo: false, statusText: '电脑思考中…' });
    this.draw();

    const that = this;
    const timer = setTimeout(function () {
      that._aiMove();
    }, AI_DELAY);
    this._timers.push(timer);
  },

  _aiMove() {
    if (this.over || !this.canvas) return;
    const move = gomoku.chooseMove(this.board, WHITE);
    if (!move) {
      this.thinking = false;
      this.setData({ thinking: false });
      return;
    }
    if (this.board[gomoku.idx(move.r, move.c)] !== EMPTY) return;
    this._placeStone(move.r, move.c, WHITE);
    this.thinking = false;

    const line = gomoku.checkWin(this.board, move.r, move.c, WHITE);
    if (line) {
      this.winLine = line;
      this.over = true;
      this.draw();
      this._finish('lose');
      return;
    }
    if (gomoku.isFull(this.board)) {
      this.over = true;
      this.draw();
      this._finish('draw');
      return;
    }
    this.setData({ thinking: false, canUndo: true, statusText: '轮到你落子（黑棋）' });
    this.draw();
  },

  _placeStone(r, c, stone) {
    gomoku.place(this.board, r, c, stone);
    this.moves.push({ r: r, c: c, p: stone });
  },

  /* ------------------------------ 控制按钮 ------------------------------ */

  onUndoTap() {
    if (this.thinking) {
      wx.showToast({ title: '电脑正在思考，稍等一下', icon: 'none' });
      return;
    }
    if (this.over) {
      wx.showToast({ title: '本局已结束', icon: 'none' });
      return;
    }
    if (this.moves.length < 2) {
      wx.showToast({ title: '还没有可以悔的棋', icon: 'none' });
      return;
    }
    const last = this.moves[this.moves.length - 1];
    if (last.p !== WHITE) return;
    gomoku.remove(this.board, last.r, last.c);
    this.moves.pop();
    const mine = this.moves[this.moves.length - 1];
    if (mine && mine.p === BLACK) {
      gomoku.remove(this.board, mine.r, mine.c);
      this.moves.pop();
    }
    this.winLine = null;
    this.setData({
      canUndo: this.moves.length >= 2,
      statusText: '已悔棋，轮到你落子（黑棋）'
    });
    this.draw();
  },

  onRestartTap() {
    this.clearTimers();
    this._initGame();
    this.setData({
      statusText: '新的一局，你执黑先行',
      thinking: false,
      canUndo: false,
      resultVisible: false,
      resultTitle: '',
      resultSub: '',
      resultWin: false
    });
    this.draw();
  },

  onBackHall() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack({ delta: 1 });
    else wx.reLaunch({ url: '/pages/index/index' });
  },

  goRules() {
    wx.navigateTo({ url: '/pages/rules/rules?game=gomoku' });
  },

  _finish(kind) {
    const stats = storage.getGomokuStats();
    stats.games += 1;
    if (kind === 'win') stats.wins += 1;
    else if (kind === 'lose') stats.loses += 1;
    storage.saveGomokuStats(stats);

    let title = '';
    let sub = '';
    let win = false;
    if (kind === 'win') {
      title = '你赢了！';
      sub = '五子连珠，漂亮。';
      win = true;
    } else if (kind === 'lose') {
      title = '电脑赢了';
      sub = '再来一局把它赢回来。';
    } else {
      title = '平局';
      sub = '棋盘下满了，势均力敌。';
    }
    this.setData({
      thinking: false,
      canUndo: false,
      statusText: title,
      stats: stats,
      resultVisible: true,
      resultTitle: title,
      resultSub: sub,
      resultWin: win
    });
  },

  onShareAppMessage() {
    return {
      title: '来一局五子棋，我执黑先行',
      path: '/pages/index/index'
    };
  }
});
