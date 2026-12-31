/**
 * 上大人字牌 · 牌桌页
 * ------------------------------------------------------------
 * 页面只负责「展示 + 交互编排」，规则判定全部交给 utils/zhipai-engine.js，
 * 电脑决策交给 utils/zhipai-ai.js。这样规则可以独立单测，页面不掺和规则。
 *
 * 流程控制器：
 *   pump()            —— 推进到下一个需要人类操作或等待电脑行动的状态
 *   aiTurn()          —— 电脑回合：自摸 → 提/跑（补牌后再判断）→ 已报听则摸什么打什么
 *                        → 能报听就报听 → 普通出牌
 *   afterDiscard()    —— 出牌后收集响应：人类弹按钮、电脑自行决策
 *   resolveWith()     —— 结算响应（胡 > 跑 > 碰 > 吃），无人要牌则转下家摸牌
 *   onDeclareTap()    —— 人类自己回合声明「提 / 跑」（4 张同字）并补牌
 *   onReportTingTap() —— 人类进入 / 退出「报听选牌」模式：只允许打出能听牌的牌，打出即报听
 */

const engine = require('../../utils/zhipai-engine.js');
const ai = require('../../utils/zhipai-ai.js');
const storage = require('../../utils/storage.js');

const STEP_MS = 620;
const HUMAN_INDEX = 0;
const NAMES = ['你', '阿福', '阿贵'];

/** 面子展示文案：碰 / 吃 / 提（暗四张）/ 跑（明四张或碰升级） */
const MELD_TYPE_TEXT = {
  pong: '碰',
  chow: '吃',
  ti: '提',
  pao: '跑'
};

/** 把引擎里的面子结构转成页面展示用的文本 */
function meldViews(melds) {
  return melds.map(function (m, i) {
    const chars = m.kinds.map(engine.charOf).join('');
    return {
      id: i + '_' + m.type + '_' + m.kinds.join('_'),
      chars: chars,
      typeText: MELD_TYPE_TEXT[m.type] || '碰'
    };
  });
}

function deltaText(delta) {
  if (delta > 0) return '+' + delta;
  if (delta < 0) return String(delta);
  return '±0';
}

Page({
  data: {
    roundNo: 1,
    me: { name: '你', score: 0, melds: [], hand: [] },
    opponents: [],
    wallCount: 0,
    hint: '',
    tingText: '',
    log: [],
    selectedId: -1,
    canDiscard: false,
    canSelfWin: false,
    declareOptions: [],
    reportedTing: false,
    canReportTing: false,
    tingMode: false,
    showClaimBar: false,
    claimOptions: [],
    lastDiscard: { show: false, ch: '', fromName: '' },
    resultVisible: false,
    result: null
  },

  /* ------------------------------ 生命周期 ------------------------------ */

  onLoad() {
    this._timers = [];
    this._pending = null;
    this._game = null;
    this._discardLocked = false;
    this.startNewGame();
  },

  onUnload() {
    // E-09：离开页面必须清理所有定时器
    this.clearTimers();
    this._pending = null;
    this._game = null;
  },

  /* ------------------------------ 定时器管理 ------------------------------ */

  clearTimers() {
    const timers = this._timers || [];
    for (let i = 0; i < timers.length; i++) clearTimeout(timers[i]);
    this._timers = [];
  },

  later(fn, ms) {
    const timer = setTimeout(function () {
      fn();
    }, ms);
    this._timers.push(timer);
    return timer;
  },

  pushLog(text) {
    const log = [text].concat(this.data.log).slice(0, 3);
    this.setData({ log: log });
  },

  /* ------------------------------ 开局 / 重开 ------------------------------ */

  startNewGame() {
    this.clearTimers();
    this._pending = null;
    this._discardLocked = false;
    this._recorded = false;
    this._game = engine.createGame({ names: NAMES, humanIndex: HUMAN_INDEX, dealer: HUMAN_INDEX });
    this.setData({
      selectedId: -1,
      log: [],
      claimOptions: [],
      declareOptions: [],
      reportedTing: false,
      canReportTing: false,
      tingMode: false,
      showClaimBar: false,
      resultVisible: false,
      result: null
    });
    this.pushLog('新的一局开始：你是庄家，先出牌。');
    this.pump();
  },

  onRestart() {
    this.setData({ roundNo: this.data.roundNo + 1 });
    this.startNewGame();
  },

  onBackHall() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack({ delta: 1 });
    else wx.reLaunch({ url: '/pages/index/index' });
  },

  goRules() {
    wx.navigateTo({ url: '/pages/rules/rules?game=zhipai' });
  },

  /* ------------------------------ 状态推进 ------------------------------ */

  pump() {
    const g = this._game;
    if (!g) return;
    if (this._pending) return; // 等待玩家选择「胡/碰/吃/过」期间不推进
    this._discardLocked = false;
    this.clearTimers();

    if (g.phase === 'over') {
      this.sync();
      this.finish();
      return;
    }

    if (g.phase === 'draw') {
      const current = g.turn;
      const card = engine.drawForCurrent(g);
      if (g.phase === 'over') {
        // 牌墩摸完，流局
        this.pushLog('牌摸完了，本局流局。');
        this.sync();
        this.finish();
        return;
      }
      if (current === g.humanIndex) {
        this.pushLog('你摸到「' + engine.charOf(engine.cardKind(card)) + '」。');
        if (engine.canSelfWin(g, current)) this.pushLog('可以自摸胡牌，也可以继续打。');
        this.sync(); // 等人类操作
        return;
      }
      this.pushLog(g.players[current].name + ' 摸了一张牌。');
      this.sync();
      this.later(() => this.aiTurn(), STEP_MS);
      return;
    }

    // phase === 'discard'
    if (g.turn === g.humanIndex) {
      this.sync(); // 等人类出牌
    } else {
      this.sync();
      this.later(() => this.aiTurn(), STEP_MS);
    }
  },

  /** 电脑回合：自摸 → 提/跑（可连续，补牌后重新判断）→ 已报听则摸什么打什么 → 能报听就报听 → 出牌 */
  aiTurn() {
    const g = this._game;
    if (!g || g.phase !== 'discard' || g.turn === g.humanIndex) return;
    const p = g.turn;
    const name = g.players[p].name;
    const me = g.players[p];

    // 1) 能自摸直接胡
    if (engine.canSelfWin(g, p)) {
      engine.selfWin(g, p);
      this.pushLog(name + ' 自摸胡牌！');
      this.sync();
      this.finish();
      return;
    }

    // 2) 能提 / 跑就先提 / 跑（引擎内部补牌，补牌时牌墩空则流局）
    const declare = ai.chooseSelfDeclare(g, p);
    if (declare) {
      engine.declareSelf(g, p, declare.kind, declare.type);
      this.pushLog(name + (declare.type === 'ti' ? ' 提「' : ' 跑「') + engine.charOf(declare.kind) + '」，补一张牌。');
      this.sync();
      if (g.phase === 'over') {
        this.pushLog('牌墩摸完，本局流局。');
        this.finish();
        return;
      }
      this.later(() => this.aiTurn(), STEP_MS);
      return;
    }

    // 3) 已报听：手牌锁定，只能打出刚摸到的那张
    if (me.reportedTing) {
      const drawn = me.lastDrawn;
      if (drawn === null || drawn === undefined) return;
      const claimsTing = engine.discardCard(g, drawn);
      if (claimsTing === null) return;
      this.pushLog(name + '（已报听）打出「' + engine.charOf(engine.cardKind(drawn)) + '」。');
      this.afterDiscard(claimsTing);
      return;
    }

    // 4) 能报听就报听：打出后即可听牌时，选一张最有利的打出并报听
    const tingCard = ai.chooseTingDiscard(g, p);
    if (tingCard >= 0) {
      const claimsReport = engine.discardCard(g, tingCard, true);
      if (claimsReport !== null) {
        this.pushLog(name + ' 报听，打出「' + engine.charOf(engine.cardKind(tingCard)) + '」。');
        this.afterDiscard(claimsReport);
        return;
      }
    }

    // 5) 普通出牌
    const cardId = ai.chooseDiscard(g, p);
    if (cardId === undefined || cardId < 0) return;
    const kind = engine.cardKind(cardId);
    const claims = engine.discardCard(g, cardId);
    if (claims === null) return;
    this.pushLog(name + ' 打出「' + engine.charOf(kind) + '」。');
    this.afterDiscard(claims);
  },

  /**
   * 人类出牌
   * @param {number} cardId 要打出的牌
   * @param {boolean} [asTing] 是否同时报听（要求打出后手牌听牌，引擎会校验）
   */
  doDiscard(cardId, asTing) {
    const g = this._game;
    if (!g || g.phase !== 'discard' || g.turn !== g.humanIndex) return;
    if (this._pending || this._discardLocked || g.result) return;
    const me = g.players[g.humanIndex];
    const wasReported = !!me.reportedTing;
    const kind = engine.cardKind(cardId);
    const claims = engine.discardCard(g, cardId, !!asTing);
    if (claims === null) {
      // 报听模式下打出的牌不能听牌 → 轻提示，保持选牌模式
      if (asTing && !wasReported) wx.showToast({ title: '打这张不能听牌', icon: 'none' });
      return;
    }
    this.clearTimers(); // 清掉可能残留的延迟推进，避免重复推进
    this._discardLocked = true;
    const nowReported = !wasReported && !!me.reportedTing;
    this.setData({ selectedId: -1, canSelfWin: false, tingMode: false });
    this.pushLog((nowReported ? '你报听，打出「' : '你打出「') + engine.charOf(kind) + '」。');
    this.afterDiscard(claims);
  },

  /**
   * 出牌后：谁可以胡/碰/吃？
   * - 人类有选项：弹操作条等人类点；
   * - 人类没有选项：电脑各自决策后直接结算。
   */
  afterDiscard(claims) {
    const g = this._game;
    if (!g) return;
    this.clearTimers();

    if (!claims || claims.length === 0) {
      engine.resolveClaims(g, [], []);
      this.sync();
      this.later(() => this.pump(), 280);
      return;
    }

    // 按玩家分组 claim 下标
    const byPlayer = {};
    for (let i = 0; i < claims.length; i++) {
      const owner = claims[i].player;
      if (!byPlayer[owner]) byPlayer[owner] = [];
      byPlayer[owner].push(i);
    }

    // 电脑先各自做决定
    const aiAccepted = [];
    const playerIds = Object.keys(byPlayer);
    for (let n = 0; n < playerIds.length; n++) {
      const p = Number(playerIds[n]);
      if (p === g.humanIndex) continue;
      const idxs = byPlayer[p];
      const options = idxs.map(function (i) { return claims[i]; });
      const chosen = ai.chooseClaim(g, p, options);
      if (chosen) {
        const pos = options.indexOf(chosen);
        if (pos >= 0) aiAccepted.push(idxs[pos]);
      }
    }

    const humanIdxs = byPlayer[g.humanIndex] || [];
    if (humanIdxs.length === 0) {
      // 人类没有可选项：直接把电脑的决定交给结算
      this.resolveWith(claims, aiAccepted);
      return;
    }

    // 人类有可选项 → 弹操作条
    const claimOptions = humanIdxs.map(function (i) {
      const c = claims[i];
      let label = '';
      if (c.type === 'win') label = '胡';
      else if (c.type === 'pao') label = '跑 ' + engine.charOf(c.kind);
      else if (c.type === 'pong') label = '碰 ' + engine.charOf(c.kind);
      else label = '吃 ' + c.cards.map(engine.charOf).join('');
      return { id: i, idx: i, label: label, type: c.type };
    });
    this._pending = { claims: claims, aiAccepted: aiAccepted };
    this.setData({ showClaimBar: true, claimOptions: claimOptions });
    this.sync();
  },

  /** 人类点击「胡 / 碰 / 吃」 */
  onClaimTap(e) {
    const pending = this._pending;
    if (!pending) return;
    const idx = Number(e.currentTarget.dataset.idx);
    this.resolveWith(pending.claims, pending.aiAccepted.concat([idx]));
  },

  /** 人类点击「过」 */
  onClaimPass() {
    const pending = this._pending;
    if (!pending) return;
    this.resolveWith(pending.claims, pending.aiAccepted);
  },

  /**
   * 按优先级结算响应：acceptedList 为被接受的下标数组。
   * 无人要牌则引擎自动转到下家摸牌，统一由 pump() 继续推进。
   */
  resolveWith(claims, acceptedList) {
    const g = this._game;
    if (!g) return;
    this.clearTimers();
    this._pending = null;
    this.setData({ showClaimBar: false, claimOptions: [] });

    const chosen = engine.resolveClaims(g, claims, acceptedList);
    this.announceClaim(chosen);
    this.sync();

    if (g.phase === 'over') {
      this.finish();
      return;
    }
    this.later(() => this.pump(), 460);
  },

  announceClaim(claim) {
    const g = this._game;
    if (!claim) {
      this.pushLog('无人要这张牌。');
      return;
    }
    const who = claim.player === g.humanIndex ? '你' : g.players[claim.player].name;
    if (claim.type === 'win') {
      this.pushLog(who + ' 胡牌！');
    } else if (claim.type === 'pao') {
      this.pushLog(who + ' 跑「' + engine.charOf(claim.kind) + '」并补一张牌。');
    } else if (claim.type === 'pong') {
      this.pushLog(who + ' 碰「' + engine.charOf(claim.kind) + '」。');
    } else if (claim.type === 'chow') {
      const kinds = claim.cards.concat([claim.kind]).sort(function (a, b) { return a - b; });
      this.pushLog(who + ' 吃「' + kinds.map(engine.charOf).join('') + '」。');
    }
  },

  /* ------------------------------ 人类操作 ------------------------------ */

  onCardTap(e) {
    const g = this._game;
    if (!g || g.phase !== 'discard' || g.turn !== g.humanIndex) return;
    if (this._pending || this._discardLocked || g.result) return;
    const id = Number(e.currentTarget.dataset.id);
    const me = g.players[g.humanIndex];
    if (me.reportedTing && id !== me.lastDrawn) {
      wx.showToast({ title: '报听后只能打出摸到的牌', icon: 'none' });
      return;
    }
    if (this.data.tingMode) {
      const item = this.data.me.hand.find(function (h) { return h.id === id; });
      if (!item || !item.tingable) {
        wx.showToast({ title: '打这张不能听牌，请选描边的牌', icon: 'none' });
        return;
      }
    }
    if (this.data.selectedId === id) {
      this.doDiscard(id, this.data.tingMode);
    } else {
      this.setData({ selectedId: id });
      this.sync();
    }
  },

  onDiscardTap() {
    if (this.data.selectedId < 0) {
      wx.showToast({ title: '先点选一张手牌', icon: 'none' });
      return;
    }
    this.doDiscard(this.data.selectedId, this.data.tingMode);
  },

  /** 切换「报听选牌」模式：开启后只能打出打出即可听牌的牌（金色描边），打出即完成报听 */
  onReportTingTap() {
    const g = this._game;
    if (!g || g.phase !== 'discard' || g.turn !== g.humanIndex) return;
    if (this._pending || this._discardLocked || g.result) return;
    if (g.players[g.humanIndex].reportedTing) return;
    if (!this.data.tingMode) {
      if (!this.data.canReportTing) return;
      this.setData({ tingMode: true, selectedId: -1 });
    } else {
      this.setData({ tingMode: false, selectedId: -1 });
    }
    this.sync();
  },

  onSelfWinTap() {
    const g = this._game;
    if (!g || g.phase !== 'discard' || g.turn !== g.humanIndex) return;
    if (!engine.canSelfWin(g, g.humanIndex)) return;
    this.clearTimers();
    engine.selfWin(g, g.humanIndex);
    this.pushLog('你自摸胡牌！');
    this.sync();
    this.finish();
  },

  /** 人类点击「提 / 跑」：4 张同字成面子并自动补一张牌（补牌后仍可继续提/跑/自摸/出牌） */
  onDeclareTap(e) {
    const g = this._game;
    if (!g || g.phase !== 'discard' || g.turn !== g.humanIndex) return;
    if (this._pending || this._discardLocked || g.result) return;
    const kind = Number(e.currentTarget.dataset.kind);
    const type = e.currentTarget.dataset.type;
    if (type !== 'ti' && type !== 'pao') return;
    if (this.data.tingMode) this.setData({ tingMode: false, selectedId: -1 });
    const card = engine.declareSelf(g, g.humanIndex, kind, type);
    if (card === null) {
      if (g.phase === 'over') {
        // 补牌时牌墩已空 → 流局
        this.pushLog('牌墩摸完，本局流局。');
        this.sync();
        this.finish();
      }
      return;
    }
    this.pushLog((type === 'ti' ? '你提「' : '你跑「') + engine.charOf(kind)
      + '」，补到「' + engine.charOf(engine.cardKind(card)) + '」。');
    this.sync();
    if (engine.canSelfWin(g, g.humanIndex)) this.pushLog('可以自摸胡牌，也可以继续打。');
  },

  /* ------------------------------ 结算 ------------------------------ */

  finish() {
    const g = this._game;
    if (!g) return;
    const r = g.result;
    if (!r) return;

    // 记录本地战绩（纯娱乐积分）
    if (!this._recorded) {
      this._recorded = true;
      const stats = storage.getZhipaiStats();
      stats.games += 1;
      if (r.type === 'win' && r.winner === g.humanIndex) stats.wins += 1;
      stats.score += r.deltas[g.humanIndex];
      storage.saveZhipaiStats(stats);
    }

    const names = g.players.map(function (p) { return p.name; });
    const lines = g.players.map(function (p, i) {
      return {
        name: p.name,
        deltaText: deltaText(r.deltas[i]),
        total: p.score,
        isWinner: r.type === 'win' && r.winner === i
      };
    });

    let title = '';
    let isWin = false;
    let isDraw = false;
    if (r.type === 'draw') {
      title = '流局';
      isDraw = true;
    } else if (r.selfDraw) {
      title = (r.winner === g.humanIndex ? '你' : names[r.winner]) + '自摸胡牌';
      isWin = r.winner === g.humanIndex;
    } else {
      title = (r.winner === g.humanIndex ? '你' : names[r.winner]) + '胡牌';
      isWin = r.winner === g.humanIndex;
    }
    // 番数与加番说明：fan = 提/跑个数 + 报听（1）
    const winnerPlayer = r.type === 'win' ? g.players[r.winner] : null;
    const setCount = winnerPlayer ? engine.tripletSetCount(winnerPlayer) : 0;
    const tingBonus = winnerPlayer && winnerPlayer.reportedTing ? 1 : 0;
    const fan = winnerPlayer ? engine.fanCount(winnerPlayer) : 0;
    let fanNote = '';
    if (fan > 0) {
      const parts = [];
      if (setCount > 0) parts.push('提/跑 ' + setCount);
      if (tingBonus > 0) parts.push('报听 1');
      fanNote = '（加番：' + parts.join(' + ') + '，共 ' + fan + ' 番）';
    }
    let sub = '';
    if (r.type === 'draw') sub = '牌墩摸完，无人胡牌';
    else if (!r.selfDraw) sub = names[r.from] + ' 点炮包三家' + fanNote;
    else sub = '自摸' + fanNote;

    this.sync();
    this.setData({
      resultVisible: true,
      result: {
        title: title,
        sub: sub,
        isWin: isWin,
        isDraw: isDraw,
        lines: lines
      }
    });
  },

  /* ------------------------------ 视图同步 ------------------------------ */

  sync() {
    const g = this._game;
    if (!g) return;
    const hi = g.humanIndex;
    const me = g.players[hi];
    const selectedId = this.data.selectedId;
    const humanTurn = g.turn === hi && g.phase !== 'over';
    const canDiscard = g.phase === 'discard' && humanTurn && !this._pending && !g.result;
    const meReported = !!me.reportedTing;

    // 报听相关：打出哪些字后手牌能听牌；是否可报听；当前是否在「报听选牌」模式
    const tingDiscardKinds = canDiscard && !meReported ? engine.tingDiscardOptions(g, hi) : [];
    const canReportTing = canDiscard && !meReported && tingDiscardKinds.length > 0;
    const tingMode = !!(canDiscard && this.data.tingMode && canReportTing);
    const tingableSet = {};
    for (let i = 0; i < tingDiscardKinds.length; i++) tingableSet[tingDiscardKinds[i]] = true;

    const hand = me.hand.map(function (id) {
      const k = engine.cardKind(id);
      const tingable = tingMode && !!tingableSet[k];
      // 已报听：只能打摸到的那张；报听选牌模式：只有能听牌的张可选
      const disabled = canDiscard && (meReported ? id !== me.lastDrawn : (tingMode && !tingableSet[k]));
      return {
        id: id,
        ch: engine.charOf(k),
        red: k < 3, // 「上大人」三字用红色牌面，便于辨认
        selected: id === selectedId,
        tingable: tingable,
        disabled: disabled
      };
    });

    const opponents = [];
    for (let i = 0; i < g.players.length; i++) {
      if (i === hi) continue;
      const p = g.players[i];
      opponents.push({
        name: p.name,
        avatar: p.name.slice(0, 1),
        handCount: p.hand.length,
        score: p.score,
        isTurn: g.turn === i && g.phase !== 'over',
        reportedTing: !!p.reportedTing,
        melds: meldViews(p.melds)
      });
    }

    const ting = g.phase === 'discard' && humanTurn && !g.result ? engine.tingKinds(g, hi) : [];
    let hint = '';
    if (g.result) hint = '本局结束';
    else if (this._pending) hint = '别家打出的牌你能要，请选择';
    else if (humanTurn) {
      if (tingMode) hint = '报听：选一张打出后能听牌的牌（金边）';
      else if (meReported) hint = '已报听：摸什么打什么';
      else hint = g.phase === 'draw' ? '轮到你摸牌' : '轮到你出牌';
    } else hint = g.players[g.turn].name + ' 思考中…';

    const last = g.lastDiscard;
    let lastView = { show: false, ch: '', red: false, fromName: '' };
    if (last) {
      const lastKind = engine.cardKind(last.card);
      lastView = {
        show: true,
        ch: engine.charOf(lastKind),
        red: lastKind < 3,
        fromName: g.players[last.player].name
      };
    }
    // 自己回合可声明「提 / 跑」的选项：手牌 4 张同字（提）、碰后摸到第 4 张（跑）；报听后为空
    const declareOptions = canDiscard
      ? engine.selfDeclareOptions(g, hi).map(function (o) {
          return {
            id: o.type + '_' + o.kind,
            kind: o.kind,
            type: o.type,
            label: (o.type === 'ti' ? '提 ' : '跑 ') + engine.charOf(o.kind)
          };
        })
      : [];
    this.setData({
      me: { name: me.name, score: me.score, melds: meldViews(me.melds), hand: hand },
      opponents: opponents,
      wallCount: g.wall.length,
      hint: hint,
      tingText: ting.length > 0 ? '听：' + ting.map(engine.charOf).join(' ') : '',
      canDiscard: canDiscard,
      canSelfWin: canDiscard && engine.canSelfWin(g, hi),
      declareOptions: declareOptions,
      reportedTing: meReported,
      canReportTing: canReportTing,
      tingMode: tingMode,
      selectedId: canDiscard ? selectedId : -1,
      lastDiscard: lastView
    });
  }
});
