'use strict';
/* F/X PROTOCOL — 平台无关业务引擎
   行情、撮合、新闻、剧情、强平、结算与存档规则对齐原站 game.js；
   不含任何 DOM / 浏览器 API，小程序页面通过 snapshot() 渲染。 */
const D = require('./data.js');
const F = require('./format.js');
const store = require('./storage.js');

const {
  SYMBOLS, SYM_KEYS, notionalPerLot, NEWS_BANK, MAG, SOURCES, SOURCE_POOL,
  STORY_DEFS, STORY_MAP, GUIDE_STEPS
} = D;
const money = F.money, signed = F.signed, kmb = F.kmb, pad2 = F.pad2;

const LIQ_RATIO = 0.25;
const LIQ_FULL_SPACE = 5;
const STRESS_SPREAD = 1.7;
const REC_MAX = 30;
const LEDGER_MAX = 600;
const SAVE_VER = 1;
const PNL_FX_MIN = 0.02;
const PNL_FX_HUGE = 0.06;
const LEVELS = [1, 5, 10, 20, 50, 100, 200, 500];

let S = null;
let tickMs = 400;
let lastRec = null;
let pnlBatch = null;
let currentStory = null;

const H = { toast() {}, pnl() {}, story() {}, end() {} };
function setHandlers(h) { Object.assign(H, h); }
function emitToast(msg, kind) { H.toast(msg, kind); }
function syncState() { D.setS(S); }

D.setBridge({
  recalc: () => recalc(),
  closePosition: id => closePosition(id, false),
  toast: (m, k) => emitToast(m, k)
});

/* ---------------- 基础工具 ---------------- */
function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rnd(a, b) { return a + Math.random() * (b - a); }
function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/* ---------------- 初始化 / 存档 ---------------- */
function seedSymbol(sym) {
  const s = SYMBOLS[sym];
  const arr = [];
  let px = s.px * (1 + rnd(-0.0015, 0.0015));
  const mvCandle = s.vol * Math.sqrt(30) * s.point;
  for (let i = 0; i < 100; i++) {
    const o = px;
    const c = o + gauss() * mvCandle;
    const h = Math.max(o, c) + Math.abs(gauss()) * mvCandle * 0.35;
    const l = Math.min(o, c) - Math.abs(gauss()) * mvCandle * 0.35;
    arr.push({ o, h, l, c });
    px = c;
  }
  s.candles = arr;
  s.px = arr[arr.length - 1].c;
  s.open = arr[0].o;
}

function makeState(capital, maxLev) {
  return {
    phase: 'live',
    capital, balance: capital, maxLev,
    positions: [], usedMargin: 0, float: 0, equity: capital,
    symbol: 'EURUSD', lev: Math.min(100, maxLev),
    marginIn: Math.max(200, Math.round(capital * 0.05 / 50) * 50),
    tickCount: 0, simTime: 9 * 3600 + 30 * 60,
    regime: { type: 'range', sym: null, dir: 0, strength: 0 },
    regimeUntil: 60, nextNewsAt: 28,
    pending: null, shock: null, after: null, fakeLeft: 0,
    news: [], insider: 1,
    stats: {
      wins: 0, losses: 0, trades: 0,
      streakWin: 0, streakLoss: 0,
      bestWin: 0, worstLoss: 0,
      peak: capital, maxDD: 0, forced: 0,
      maxLots: 0, maxHold: 0, revenge: 0, newsOpen: 0,
      insiderUsed: 0, insiderWin: 0, goldTrades: 0, fakeLoss: 0, fakeWin: 0,
      longWins: 0, shortWins: 0, flatSince: 0, partials: 0, cost: 0
    },
    lastClose: null, flags: {},
    stories: new Set(), storyQueue: [], storyOpen: false, guideOpen: false,
    confirmOpen: false, rescueUsed: false, posSeq: 1, hintShown: false
  };
}

function init(capital, maxLev, ms) {
  clearSave();
  SYM_KEYS.forEach(seedSymbol);
  tickMs = ms || 400;
  S = makeState(capital, maxLev);
  syncState();
  pushNews('系统', '账户已接入 F/X PROTOCOL 模拟撮合引擎。初始净值 ' + money(capital) + '。', 'sys');
  pushNews('系统', '行情由新闻快讯驱动:预告发布后约 6 秒,价格开始剧烈波动。', 'sys');
  pushNews('系统', '读懂标题暗示的方向,就是你在这张桌子上的全部技术含量。', 'sys');
  updateRegime(true);
  return S;
}

function resume(d) {
  SYM_KEYS.forEach(k => {
    const q = d.sym[k], s = SYMBOLS[k];
    if (q && Array.isArray(q.candles) && q.candles.length) {
      s.candles = q.candles; s.px = q.px; s.open = q.open;
    } else seedSymbol(k);
  });
  S = d.S;
  S.stories = new Set(Array.isArray(d.S.stories) ? d.S.stories : []);
  S.storyQueue = Array.isArray(S.storyQueue) ? S.storyQueue : [];
  S.phase = 'live';
  S.storyOpen = false; S.guideOpen = false; S.confirmOpen = false;
  S.fakeLeft = 0;
  tickMs = d.ms || 400;
  syncState();
  emitToast('已读取存档 · 净值 ' + money(S.equity) + ' · 行情从上次的位置继续', 'ok');
  return S;
}

function snapState() {
  const sym = {};
  SYM_KEYS.forEach(k => {
    const s = SYMBOLS[k];
    sym[k] = { px: s.px, open: s.open, candles: s.candles };
  });
  const st = {};
  for (const k in S) st[k] = S[k];
  st.stories = Array.from(S.stories);
  return { v: SAVE_VER, at: Date.now(), ms: tickMs, sym, S: st };
}
function saveProgress() {
  if (!S || S.phase !== 'live') return false;
  return store.set(store.KEYS.save, snapState());
}
function loadSave() {
  const d = store.get(store.KEYS.save, null);
  if (!d || d.v !== SAVE_VER || !d.S || !d.sym || d.S.phase !== 'live') return null;
  return d;
}
function clearSave() { store.remove(store.KEYS.save); }
function quitToLobby() {
  if (!S || S.phase !== 'live') return false;
  if (!saveProgress()) return false;
  S.phase = 'paused';
  emitToast('这一局已存好 · 净值 ' + money(S.equity) + ' · 下次接着打', 'ok');
  return true;
}
function saveSummary() {
  const d = loadSave();
  if (!d) return null;
  const st = d.S;
  return {
    at: d.at,
    text: F.recDate(d.at, false) + ' · 净值 ' + money(st.equity) +
      ' · ' + (st.positions && st.positions.length ? st.positions.length + ' 笔持仓' : '空仓') +
      ' · ×' + st.maxLev
  };
}

/* ---------------- 行情引擎 ---------------- */
function updateRegime(force) {
  if (!force && S.tickCount < S.regimeUntil) return;
  S.regimeUntil = S.tickCount + Math.floor(rnd(46, 92));
  if (Math.random() < 0.53) S.regime = { type: 'range', sym: null, dir: 0, strength: 0 };
  else S.regime = { type: 'trend', sym: pick(SYM_KEYS), dir: Math.random() < 0.5 ? 1 : -1, strength: rnd(0.05, 0.14) };
}

function movePrices() {
  SYM_KEYS.forEach(k => {
    const s = SYMBOLS[k];
    let vol = s.vol;
    if (S.shock && S.shock.sym === k) vol *= S.shock.volMult;
    if (S.after && S.after.sym === k) vol *= 1.9;
    if (S.pending && S.pending.sym === k) vol *= 1.35;
    let drift = S.regime.sym === k ? S.regime.dir * S.regime.strength : 0;
    let d = gauss() * vol + drift;
    if (S.shock && S.shock.sym === k) {
      const sg = S.shock.segs[S.shock.segIdx];
      d += sg.dir * sg.rate;
      if (--S.shock.segLeft <= 0) {
        S.shock.segIdx++;
        if (S.shock.segIdx >= S.shock.segs.length) {
          S.after = { sym: k, left: 26, total: 26, pull: -sg.dir * (S.shock.mag || 0) * 1.15 };
          S.shock = null;
        } else {
          S.shock.segLeft = S.shock.segs[S.shock.segIdx].ticks;
          onShockFlip(S.shock);
        }
      }
    } else if (S.after && S.after.sym === k) {
      d += (S.after.pull || 0) / Math.max(1, S.after.total || S.after.left);
      S.after.left--;
      if (S.after.left <= 0) S.after = null;
    }
    s.px = Math.max(s.point * 40, s.px + d * s.point);
  });
}

function onShockFlip(shock) {
  if (!shock || !shock.fake || shock.fakeNoted) return;
  shock.fakeNoted = true;
  const code = SYMBOLS[shock.sym].cn;
  pushNews('消息澄清', '该报道被证实不实,消息源已撤回 — ' + code + ' 价格正在快速反向修正', 'fake', '假消息 · 追单者已被埋');
  emitToast('那条消息是假的', 'warn');
  S.fakeLeft = 12;
}

function updateCandles() {
  SYM_KEYS.forEach(k => {
    const s = SYMBOLS[k];
    const cur = s.candles[s.candles.length - 1];
    cur.c = s.px;
    if (s.px > cur.h) cur.h = s.px;
    if (s.px < cur.l) cur.l = s.px;
    if (S.tickCount % 30 === 0) {
      s.candles.push({ o: s.px, h: s.px, l: s.px, c: s.px });
      if (s.candles.length > 130) s.candles.shift();
    }
  });
}

/* ---------------- 新闻引擎 ---------------- */
function pushNews(tag, text, kind, meta) {
  const t = S ? S.simTime : 0;
  S.news.unshift({
    tag, text, kind: kind || 'normal', meta: meta || '',
    time: pad2(Math.floor(t / 3600) % 24) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60)
  });
  if (S.news.length > 40) S.news.pop();
}
function updateNews() {
  if (S.pending) {
    S.pending.left--;
    if (S.pending.left <= 0) fireNews();
    return;
  }
  if (S.shock) return;
  if (S.tickCount >= S.nextNewsAt) issueNews();
}
function issueNews() {
  const sym = pick(SYM_KEYS);
  const item = pick(NEWS_BANK[sym]);
  const src = pick(SOURCE_POOL);
  const fakeP = SOURCES[src] || 0.1;
  const roll = Math.random();
  let kind;
  if (roll < fakeP) kind = 'fake';
  else if (roll < fakeP + 0.22) kind = 'flip';
  else kind = 'truth';
  const fake = kind === 'fake', flip = kind === 'flip';
  const dir = item.d * (kind === 'truth' ? 1 : -1);
  const range = MAG[item.m];
  const mag = Math.round(rnd(range[0], range[1]) * (SYMBOLS[sym].newsScale || 1));
  S.pending = { sym, text: item.t, dir, dir0: item.d, mag, flip, fake, src,
    left: Math.floor(rnd(26, 34)), total: 0, reveal: false };
  S.pending.total = S.pending.left;
  pushNews('快讯预告', item.t, 'alert', sym + ' · 来源 ' + src + ' · 预估影响 ' + mag + ' 点');
  S.nextNewsAt = S.tickCount + Math.floor(rnd(54, 86));
  if (!S.hintShown) { S.hintShown = true; emitToast('快讯已发布 · 数秒后行情将剧烈波动', 'ok'); }
}
function fireNews() {
  const p = S.pending;
  S.pending = null;
  let segs;
  if (p.fake) segs = [
    { dir: p.dir0, ticks: 5, rate: p.mag * 0.30 / 5 },
    { dir: -p.dir0, ticks: 7, rate: p.mag * 1.25 / 7 }
  ];
  else segs = [{ dir: p.dir, ticks: 9, rate: p.mag / 9 }];
  S.shock = { sym: p.sym, segs, segIdx: 0, segLeft: segs[0].ticks, mag: p.mag,
    volMult: p.fake ? 4.2 : 3.4, fake: p.fake };
  pushNews('行情冲击', SYMBOLS[p.sym].cn + ' — 价格开始剧烈波动' +
    (p.flip ? ',市场解读与预期完全相反' : ''), 'shock',
    p.mag + ' 点位移 · 波动率放大 ' + (p.fake ? '4.2' : '3.4') + '×');
}

/* ---------------- 撮合 ---------------- */
const isStressed = () => !!(S && (S.pending || S.shock || S.after));
function spreadNow(s) { return (s.spread || 1.8) * (isStressed() ? STRESS_SPREAD : 1); }
function fillPrice(s, dir, stressed, closing) {
  const sp = spreadNow(s);
  let slip = 0;
  if (stressed) slip = sp * rnd(0.40, 1.20);
  else if (Math.random() < 0.28) slip = sp * rnd(0.15, 0.55);
  const sign = closing ? -dir : dir;
  return s.px + sign * (sp * 0.5 + slip) * s.point;
}
function costOf(s, fill, mid, lots) { return Math.abs(fill - mid) / s.point * s.pointVal * lots; }
function currentMargin(lots, lev) { return notionalPerLot(S.symbol, SYMBOLS[S.symbol].px) * lots / lev; }
function lotsFromMargin(margin, lev, sym, px) {
  const key = sym || S.symbol;
  return margin * lev / notionalPerLot(key, px || SYMBOLS[key].px);
}
function roundLots(v) { return Math.max(0.01, Math.floor(v * 100 + 1e-6) / 100); }
function orderLots() { return roundLots(lotsFromMargin(S.marginIn, S.lev, S.symbol, SYMBOLS[S.symbol].px)); }

function openPosition(dir) {
  if (!S || S.phase !== 'live') return false;
  const lev = S.lev, s = SYMBOLS[S.symbol], lots = orderLots();
  if (lots < 0.01) { emitToast('手数过小', 'warn'); return false; }
  const margin = currentMargin(lots, lev);
  const free = S.equity - S.usedMargin;
  if (margin > free) {
    emitToast('保证金不足:这笔要 ' + money(margin) + ',可用 ' + money(free), 'warn');
    return false;
  }
  const stressed = isStressed();
  const entryPx = fillPrice(s, dir, stressed, false);
  S.stats.cost += costOf(s, entryPx, s.px, lots);
  const p = {
    id: S.posSeq++, sym: S.symbol, dir, lots, lev,
    entry: entryPx, entryMid: s.px, margin, pnl: 0,
    openTick: S.tickCount,
    atNews: !!(S.pending || S.shock),
    fakeNews: !!((S.pending && S.pending.fake) || (S.shock && S.shock.fake))
  };
  S.positions.push(p);
  S.usedMargin += margin;
  if (lots > S.stats.maxLots) S.stats.maxLots = lots;
  if (p.atNews) S.stats.newsOpen++;
  if (S.symbol === 'XAUUSD') S.stats.goldTrades++;
  if (lev >= 500) S.flags.used500 = true;
  const lc = S.lastClose;
  if (lc && lc.pnl < 0 && lc.sym === S.symbol && S.tickCount - lc.tick <= 30) S.stats.revenge++;
  S.stats.flatSince = 0;
  const filled = costOf(s, entryPx, s.px, lots);
  pushNews('成交', (dir > 0 ? '买入' : '卖出') + ' ' + s.cn + ' ' + lots.toFixed(2) + ' 手 @ ' +
    entryPx.toFixed(s.digits) + ' · ×' + lev +
    (filled > 0.005 ? ' · 点差滑点 -' + money(filled, 2) : ''), dir > 0 ? 'buy' : 'sell');
  emitToast((dir > 0 ? '买入' : '卖出') + ' ' + s.cn + ' 已成交' + (stressed ? ' · 点差张开' : ''), 'ok');
  if (!S.flags.spreadNoted && filled >= 0.05) {
    S.flags.spreadNoted = true;
    setTimeout(() => emitToast('你已经浮亏 ' + money(filled) + ' —— 那是点差，不是行情', 'warn'), 1100);
  }
  return true;
}

function closePosition(id, silent, lots) {
  if (!S) return;
  const i = S.positions.findIndex(p => p.id === id);
  if (i < 0) return;
  const p = S.positions[i], s = SYMBOLS[p.sym];
  let qty = (lots === undefined || lots === null) ? p.lots : Number(lots);
  if (!isFinite(qty) || qty <= 0) return;
  qty = Math.min(qty, p.lots);
  qty = Math.round(qty * 100) / 100;
  if (qty < 0.01) qty = 0.01;
  const isFull = qty >= p.lots - 1e-9;

  const exitPx = fillPrice(s, p.dir, isStressed(), true);
  S.stats.cost += costOf(s, exitPx, s.px, qty);
  const pnl = (exitPx - p.entry) / s.point * s.pointVal * qty * p.dir;
  const marginPart = isFull ? p.margin : p.margin * (qty / p.lots);
  S.balance += pnl;
  S.usedMargin = Math.max(0, S.usedMargin - marginPart);

  if (!isFull) {
    p.lots = Math.round((p.lots - qty) * 100) / 100;
    p.margin = Math.max(0, p.margin - marginPart);
    p.realized = (p.realized || 0) + pnl;
    p.partials = (p.partials || 0) + 1;
    S.stats.partials++;
    if (!silent) {
      emitToast('减仓 ' + qty.toFixed(2) + ' 手 · ' + signed(pnl), pnl >= 0 ? 'ok' : 'warn');
      pushNews('减仓', s.cn + ' 平掉 ' + qty.toFixed(2) + ' 手,剩 ' + p.lots.toFixed(2) +
        ' 手 · 本次 ' + signed(pnl), pnl >= 0 ? 'buy' : 'sell');
    }
    recalc(); checkStories();
    if (pnlBatch) { pnlBatch.sum += pnl; pnlBatch.n++; }
    else if (!silent) flashPnl(pnl, { tag: '减仓 · ' + s.cn, sub: qty.toFixed(2) + ' 手 · 剩 ' + p.lots.toFixed(2) + ' 手' });
    return;
  }

  const totalPnl = (p.realized || 0) + pnl;
  S.positions.splice(i, 1);
  S.stats.trades++;
  const held = S.tickCount - (p.openTick || S.tickCount);
  if (held > S.stats.maxHold) S.stats.maxHold = held;
  S.lastClose = { sym: p.sym, dir: p.dir, pnl: totalPnl, tick: S.tickCount };
  if (totalPnl >= 0) {
    S.stats.wins++; S.stats.streakWin++; S.stats.streakLoss = 0;
    S.stats.bestWin = Math.max(S.stats.bestWin, totalPnl);
    if (p.dir > 0) S.stats.longWins++; else S.stats.shortWins++;
    if (p.atNews) S.stats.insiderWin++;
    if (p.fakeNews) S.stats.fakeWin++;
  } else {
    if (p.fakeNews) S.stats.fakeLoss++;
    S.stats.losses++; S.stats.streakLoss++; S.stats.streakWin = 0;
    S.stats.worstLoss = Math.min(S.stats.worstLoss, totalPnl);
  }
  if (!silent) {
    emitToast((totalPnl >= 0 ? '平仓盈利 ' : '平仓亏损 ') + signed(totalPnl), totalPnl >= 0 ? 'ok' : 'warn');
    pushNews('平仓', s.cn + ' ' + qty.toFixed(2) + ' 手 平仓 · ' + signed(totalPnl), totalPnl >= 0 ? 'buy' : 'sell');
  }
  recalc(); checkStories(); checkEnd();
  if (pnlBatch) { pnlBatch.sum += pnl; pnlBatch.n++; }
  else if (!silent) flashPnl(pnl, { tag: '平仓 · ' + s.cn, sub: qty.toFixed(2) + ' 手 · ×' + p.lev });
}

function forceCloseAll(reason) {
  const ids = S.positions.map(p => p.id);
  pnlBatch = { sum: 0, n: 0 };
  ids.forEach(id => closePosition(id, true));
  const b = pnlBatch;
  pnlBatch = null;
  S.stats.forced++;
  if (b.n) flashPnl(b.sum, { forced: true, tag: '强制平仓', sub: b.n + ' 笔持仓被一次性了结' });
  if (reason === 'margin') pushNews('风险事件', '保证金比例触及强平线,所有持仓已被系统强制平仓。', 'shock', '强制平仓');
}

function floating() {
  let sum = 0;
  S.positions.forEach(p => {
    const s = SYMBOLS[p.sym];
    p.pnl = (s.px - p.entry) / s.point * s.pointVal * p.lots * p.dir;
    p.mark = s.px;
    sum += p.pnl;
  });
  S.float = sum;
  return sum;
}
function recalc() {
  S.equity = S.balance + floating();
  S.stats.peak = Math.max(S.stats.peak, S.equity);
  const dd = S.stats.peak > 0 ? (S.stats.peak - S.equity) / S.stats.peak : 0;
  if (dd > S.stats.maxDD) S.stats.maxDD = dd;
}

function netPerPointOf(sym) {
  let net = 0, n = 0;
  S.positions.forEach(p => {
    if (p.sym !== sym) return;
    net += p.dir * SYMBOLS[sym].pointVal * p.lots;
    n++;
  });
  return n ? net : 0;
}
function liqOf(sym) {
  if (!S || !S.positions.length) return null;
  const s = SYMBOLS[sym], net = netPerPointOf(sym);
  if (!net) return null;
  const buffer = S.equity - S.usedMargin * LIQ_RATIO;
  const pts = buffer / net;
  return { price: s.px - pts * s.point, pts: Math.abs(pts), perPoint: Math.abs(net) };
}
function liqSpacePct(sym, lq) { return lq.pts * SYMBOLS[sym].point / SYMBOLS[sym].px * 100; }
function worstLiq() {
  if (!S || !S.positions.length) return null;
  let best = null;
  SYM_KEYS.forEach(k => {
    const lq = liqOf(k);
    if (!lq) return;
    const sp = liqSpacePct(k, lq);
    if (!best || sp < best.sp) best = { sym: k, lq, sp };
  });
  return best;
}
function checkMargin() {
  if (!S.positions.length) return;
  if (S.equity <= S.usedMargin * LIQ_RATIO) forceCloseAll('margin');
}

function flashPnl(pnl, meta) {
  if (!S || !isFinite(pnl) || S.phase !== 'live') return;
  const pct = Math.abs(pnl) / Math.max(1, S.capital);
  const info = meta || {};
  if (!info.forced && pct < PNL_FX_MIN) return;
  if (S.storyOpen || S.guideOpen) return;
  H.pnl({
    value: signed(pnl), up: pnl >= 0,
    huge: !!info.forced || pct >= PNL_FX_HUGE,
    tag: info.tag || '平仓', sub: info.sub || ''
  });
}

/* ---------------- 内幕 / 剧情 ---------------- */
function useInsider() {
  if (!S.pending || S.insider <= 0 || S.pending.reveal) return;
  S.insider--;
  S.stats.insiderUsed++;
  S.pending.reveal = true;
  if (S.pending.fake) {
    pushNews('内幕', '情报:这条消息的来源不可靠,预计会被证伪,' + SYMBOLS[S.pending.sym].cn +
      ' 实际将' + (S.pending.dir > 0 ? '上行' : '下行') + '。', 'alert', '来源保密');
  } else {
    pushNews('内幕', '情报确认:' + SYMBOLS[S.pending.sym].cn + ' 将' +
      (S.pending.dir > 0 ? '上行' : '下行') + ',请自行把握。', 'alert', '来源保密');
  }
  emitToast('情报已解锁', 'ok');
}

function checkStories() {
  if (!S || S.storyOpen || S.storyQueue.length) return;
  STORY_DEFS.forEach(d => {
    if (S.stories.has(d.id)) return;
    let ok = false;
    try { ok = d.cond(); } catch (e) { ok = false; }
    if (ok) { S.stories.add(d.id); S.storyQueue.push(d.id); }
  });
  pumpStory();
}
function pumpStory() {
  if (!S || S.storyOpen || !S.storyQueue.length) return;
  const id = S.storyQueue.shift();
  const d = STORY_MAP[id];
  if (!d) return;
  S.storyOpen = true;
  currentStory = d;
  if (d.reward) { try { d.reward(); } catch (e) {} }
  const bad = d.tone === 'bad' || d.id === 'big_loss' || d.id === 'first_loss' || d.id === 'margin_warn';
  H.story({
    id, kicker: d.kicker, title: d.title, bad,
    body: d.body.map(p => '<p>' + p + '</p>').join(''),
    choices: (d.choices || []).map((c, i) => ({ i, label: c.label })),
    foot: '继续交易'
  });
}
function chooseStory(i) {
  if (!currentStory) { closeStory(); return; }
  const c = (currentStory.choices || [])[Number(i)];
  if (c) {
    if (c.run) { try { c.run(); } catch (e) {} }
    if (c.toast) emitToast(c.toast, 'ok');
  }
  closeStory();
}
function closeStory() {
  currentStory = null;
  if (!S) return;
  S.storyOpen = false;
  setTimeout(() => { pumpStory(); checkEnd(); }, 320);
}

/* ---------------- 战绩 / 结算 ---------------- */
function recLoad() {
  const a = store.get(store.KEYS.records, []);
  return Array.isArray(a) ? a.filter(x => x && x.id) : [];
}
function recWrite(list) { return store.set(store.KEYS.records, list.slice(0, REC_MAX)); }
function ledLoad() {
  const a = store.get(store.KEYS.ledger, []);
  return Array.isArray(a) ? a.filter(x => x && x.id && isFinite(x.pnl)) : [];
}
function ledWrite(list) { return store.set(store.KEYS.ledger, list.slice(0, LEDGER_MAX)); }
function ledRow(rec) {
  return { id: rec.id, ts: rec.ts, win: !!rec.win, cap: rec.cap, equity: rec.equity,
    pnl: Math.round((rec.equity - rec.cap) * 100) / 100, ret: rec.ret, trades: rec.trades || 0 };
}
function ledPush(rec) {
  const l = ledLoad();
  if (l.some(x => x.id === rec.id)) return true;
  l.unshift(ledRow(rec));
  return ledWrite(l);
}
function ledDrop(id) {
  const l = ledLoad(), out = l.filter(x => x.id !== id);
  if (out.length === l.length) return false;
  ledWrite(out); return true;
}
function ledSeed() {
  if (store.get(store.KEYS.ledger, null)) return;
  ledWrite(recLoad().map(ledRow));
}
function pnlStats() {
  const list = ledLoad();
  let pnl = 0, cap = 0, wins = 0, trades = 0, best = 0, worst = 0;
  let run = 0, peak = 0, dd = 0;
  const curve = [0];
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    pnl += r.pnl; cap += r.cap; trades += r.trades || 0;
    if (r.pnl > 0) wins++;
    if (r.pnl > best) best = r.pnl;
    if (r.pnl < worst) worst = r.pnl;
    run += r.pnl;
    if (run > peak) peak = run;
    if (peak - run > dd) dd = peak - run;
    curve.push(Math.round(run * 100) / 100);
  }
  return { n: list.length, pnl: Math.round(pnl * 100) / 100, cap: Math.round(cap * 100) / 100,
    roi: cap ? pnl / cap * 100 : 0, wins, trades, best, worst,
    dd: Math.round(dd * 100) / 100, curve };
}
function buildRecord(win) {
  const ret = (S.equity - S.capital) / S.capital * 100;
  return {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    ts: Date.now(), win: !!win,
    cap: Math.round(S.capital * 100) / 100,
    equity: Math.round(S.equity * 100) / 100,
    ret: Math.round(ret * 100) / 100,
    trades: S.stats.trades, wins: S.stats.wins,
    bestWin: Math.round(S.stats.bestWin * 100) / 100,
    maxDD: Math.round(S.stats.maxDD * 1000) / 10,
    cost: Math.round(S.stats.cost * 100) / 100,
    forced: S.stats.forced, lev: S.maxLev, ms: tickMs || 400
  };
}
function saveResult(win) {
  const rec = buildRecord(win);
  lastRec = rec;
  const list = recLoad();
  list.unshift(rec);
  return recWrite(list) && ledPush(rec);
}
function clearRecords() {
  store.remove(store.KEYS.records);
  store.remove(store.KEYS.ledger);
}
function deleteRecord(id) {
  recWrite(recLoad().filter(r => r.id !== id));
  ledDrop(id);
}
function historyView() {
  const list = recLoad(), st = pnlStats();
  return {
    count: list.length,
    total: {
      pnl: signed(st.pnl, 0), roi: (st.roi >= 0 ? '+' : '') + st.roi.toFixed(1) + '%',
      n: st.n, wins: st.wins, best: money(st.best, 0), worst: money(st.worst, 0),
      dd: money(st.dd, 0), curve: st.curve
    },
    list: list.map(r => ({
      id: r.id, date: F.recDate(r.ts, true), win: r.win,
      pnl: signed(r.equity - r.cap, 0),
      ret: (r.ret >= 0 ? '+' : '') + r.ret.toFixed(1) + '%',
      sub: '投入 ' + money(r.cap, 0) + ' · 净值 ' + money(r.equity, 0) +
        ' · ' + r.trades + ' 笔 · ×' + r.lev + ' · ' + F.recPace(r.ms)
    }))
  };
}
function historyBadge() {
  const st = pnlStats();
  return { count: st.n ? st.n + ' 局' : '0 条', pnl: st.n ? signed(st.pnl, 0) : '', up: st.pnl >= 0 };
}

function endGame(type) {
  if (!S || S.phase !== 'live') return;
  S.phase = 'over';
  const win = type === 'win';
  const ret = (S.equity - S.capital) / S.capital * 100;
  const winRate = S.stats.trades ? S.stats.wins / S.stats.trades * 100 : 0;
  const cost = S.stats.cost;
  const costLine = cost >= 1
    ? '<br><br>账面上还有一个不会出现在新闻里的数字：<b>' + money(cost) +
      '</b> 的点差与滑点。你下的每一单，进场先亏半个点，出场再亏半个点。' +
      '<br><i>"没有人靠点差赚钱，但所有人都在为它付钱。"</i>'
    : '';
  const para = win
    ? '你在还来得及的时候关掉了屏幕。行情还在继续,新闻还在刷新,那些数字和你已经没有关系了。<br><br>Lily 最后发来一句:<i>"大部分人不缺一次好运气。缺的是在好运气里走出去的力气。"</i>' + costLine
    : '最后一笔强平之后,页面安静下来了。账户里剩下的钱不多,但还够你明天早上买一杯咖啡。<br><br>窗外的城市照常运转。市场不会记得你来过——但它确实拿走了你的一些东西,又不完全是钱。' + costLine;
  if (!S.flags.resultSaved) {
    S.flags.resultSaved = true;
    S.flags.saveOk = saveResult(win);
  }
  clearSave();
  const st = pnlStats();
  const result = {
    win,
    kicker: win ? 'SESSION CLOSED · 主动退场' : 'SESSION CLOSED · 强制清算',
    title: win ? '你把钱带走了' : '你被市场请出去了',
    sub: win ? '净值达到入场资金的 3 倍 —— 系统自动结算' : '净值低于入场资金的 12% —— 系统自动结算',
    grid: [
      ['最终净值', money(S.equity)], ['收益率', (ret >= 0 ? '+' : '') + ret.toFixed(2) + '%'],
      ['交易笔数', S.stats.trades], ['胜率', winRate.toFixed(0) + '%'],
      ['最大单笔盈利', signed(S.stats.bestWin)], ['最大回撤', (S.stats.maxDD * 100).toFixed(1) + '%'],
      ['点差 + 滑点', money(S.stats.cost)],
      ['每笔平均成本', S.stats.trades ? money(S.stats.cost / S.stats.trades) : '—'],
      ['被强平', S.stats.forced + ' 次']
    ].map(x => ({ k: x[0], v: String(x[1]) })),
    para,
    savedOk: !!S.flags.saveOk,
    saved: S.flags.saveOk ? '已存档 · 累计 ' + signed(st.pnl, 0) + ' · ' + st.n + ' 局'
      : '本地存储不可用，这条结果没能存下来'
  };
  H.end(result);
}
function checkEnd() {
  if (!S || S.phase !== 'live' || S.storyOpen) return;
  if (S.equity >= S.capital * 3) endGame('win');
  else if (S.equity <= S.capital * 0.12) endGame('bust');
}
function exportResultText() {
  const r = lastRec || (S && S.phase === 'over' ? buildRecord(S.equity >= S.capital * 3) : null);
  return r ? { name: 'fx-result-' + F.recStamp() + '.txt', text: F.resultSheet(r) } : null;
}
function exportCsvText() {
  const list = recLoad();
  if (!list.length) return null;
  return { name: 'fx-records-' + F.recStamp() + '.csv', text: F.recordsCsv(list, pnlStats()) };
}

/* ---------------- 设置与帧 ---------------- */
function setSymbol(k) { if (S && SYMBOLS[k]) S.symbol = k; }
function setMargin(v) { if (S) S.marginIn = clamp(Number(v) || 10, 10, Math.max(10, Math.round(S.equity))); }
function setLev(v) { if (S && v <= S.maxLev) S.lev = v; }
function setGuideOpen(v) { if (S) S.guideOpen = !!v; }
function setConfirmOpen(v) { if (S) S.confirmOpen = !!v; }

function tick() {
  if (!S || S.phase !== 'live') return;
  if (S.storyOpen || S.guideOpen || S.confirmOpen) return;
  S.tickCount++;
  S.simTime += 10;
  if (S.fakeLeft > 0) S.fakeLeft--;
  updateRegime();
  updateNews();
  movePrices();
  updateCandles();
  recalc();
  S.stats.flatSince = S.positions.length ? 0 : S.stats.flatSince + 1;
  checkMargin();
  checkStories();
  checkEnd();
}

/* ---------------- 视图模型 ---------------- */
function snapshot() {
  if (!S) return null;
  const s = SYMBOLS[S.symbol];
  const view = s.candles.slice(-64);
  let hi = -Infinity, lo = Infinity;
  view.forEach(d => { if (d.h > hi) hi = d.h; if (d.l < lo) lo = d.l; });
  const openPx = view.length ? view[0].o : s.px;
  const chg = (s.px - openPx) / s.point;
  const chgPct = (s.px - openPx) / openPx * 100;
  const t = S.simTime % 86400;

  const lots = orderLots();
  const notional = notionalPerLot(S.symbol, s.px) * lots;
  const margin = notional / S.lev;
  const pipVal = s.pointVal * lots;
  const squeeze = margin > S.marginIn * 1.02;
  const free = S.equity - S.usedMargin;
  const stressed = isStressed();
  const spPts = spreadNow(s);
  const spCost = spPts * s.pointVal * lots;

  let netPerPoint = 0, hasPos = false;
  S.positions.forEach(p => {
    if (p.sym !== S.symbol) return;
    netPerPoint += p.dir * SYMBOLS[p.sym].pointVal * p.lots;
    hasPos = true;
  });
  if (!hasPos) netPerPoint = pipVal;
  const buffer = S.equity - S.usedMargin * LIQ_RATIO;
  const risk = netPerPoint !== 0 ? Math.abs(buffer / netPerPoint) : 0;
  const spacePct = risk * s.point / s.px * 100;

  const baseLabel = s.baseCur === 'XAU' ? '金价' : s.base;
  let regimeText = '区间震荡 · 低波动', regimeCls = '';
  if (S.shock) { regimeText = '新闻冲击 · ' + SYMBOLS[S.shock.sym].cn; regimeCls = 'wild'; }
  else if (S.regime.type === 'trend') {
    regimeCls = S.regime.dir > 0 ? 'up' : 'down';
    regimeText = (S.regime.dir > 0 ? '趋势上行 · ' : '趋势下行 · ') + SYMBOLS[S.regime.sym].cn;
  }

  const w = worstLiq();
  let liq = { idle: true, val: '—', sub: '', tag: S.positions.length ? '免强平' : '空仓',
    tagCls: '', ptr: 0, ptrCls: '', bad: false };
  if (w) {
    const bad = w.sp < 0.35, warn = w.sp >= 0.35 && w.sp < 1.2;
    liq = {
      idle: false, bad,
      val: w.sp < 0.01 ? '不足 0.01%' : w.sp.toFixed(2) + '%',
      sub: SYMBOLS[w.sym].short + ' · 还差 ' + Math.round(w.lq.pts) + ' 点',
      tag: bad ? '危险' : (warn ? '偏紧' : '安全'),
      tagCls: bad ? 'bad' : (warn ? 'warn' : 'ok'),
      ptr: Math.min(1, w.sp / LIQ_FULL_SPACE) * 100,
      ptrCls: bad ? 'bad' : (warn ? 'warn' : '')
    };
  }

  const positions = S.positions.map(p => {
    const ps = SYMBOLS[p.sym];
    const pnl = p.pnl || 0;
    const lq = liqOf(p.sym);
    return {
      id: p.id, dir: p.dir > 0 ? '多' : '空', dirCls: p.dir > 0 ? 'long' : 'short',
      cn: ps.cn, lots: p.lots.toFixed(2), partial: !!p.partials,
      entry: p.entry.toFixed(ps.digits), mark: ps.px.toFixed(ps.digits), lev: p.lev,
      pnl: signed(pnl), pnlCls: pnl >= 0 ? 'up' : 'down',
      realized: p.realized ? signed(p.realized) : '',
      canSplit: p.lots > 0.11,
      liq: lq ? '距强平 ' + Math.round(lq.pts) + ' 点 · ' + lq.price.toFixed(ps.digits) : '多空对冲 · 不触发强平',
      liqCls: lq && liqSpacePct(p.sym, lq) < 0.35 ? 'bad' : (lq && liqSpacePct(p.sym, lq) < 1.2 ? 'warn' : ''),
      splitOptions: [
        { label: '平 0.1 手', lots: Math.min(0.1, p.lots) },
        { label: '平一半', lots: Math.round(p.lots / 2 * 100) / 100 },
        { label: '全部平仓', lots: p.lots }
      ]
    };
  });

  let banner = null;
  if (S.pending) {
    const p = S.pending;
    banner = {
      cls: 'alert', tag: '快讯预警', sym: SYMBOLS[p.sym].cn, src: p.src,
      rumor: (SOURCES[p.src] || 0) >= 0.3,
      cd: (p.left * tickMs / 1000).toFixed(1) + 's',
      text: p.text + (p.reveal ? (p.fake ? '  →  情报:该消息不实,实际方向相反'
        : '  →  确认方向:' + (p.dir > 0 ? '上行 ▲' : '下行 ▼')) : ''),
      bar: p.left / p.total,
      insiderEnabled: S.insider > 0 && !p.reveal,
      insiderText: p.reveal ? '方向已确认' : (S.insider > 0 ? '使用内幕消息 (' + S.insider + ')' : '无可用情报')
    };
  } else if (S.fakeLeft > 0) {
    banner = { cls: 'fake', tag: '消息反转', sym: '', src: '已证伪', rumor: false,
      cd: '', text: '报道被撤回:此前方向完全错误,价格正在反向修正', bar: 0,
      insiderEnabled: false, insiderText: '' };
  } else if (S.shock) {
    banner = { cls: 'hit', tag: '正在消化', sym: SYMBOLS[S.shock.sym].cn, src: '', rumor: false,
      cd: '', text: '价格开始剧烈波动，市场正在消化这条消息', bar: 0,
      insiderEnabled: false, insiderText: '' };
  }

  return {
    phase: S.phase,
    equity: money(S.equity), equityDim: S.equity < S.capital ? 'down' : '',
    free: money(Math.max(0, free)), margin: money(S.usedMargin),
    float: S.positions.length ? signed(S.float) : '—',
    floatCls: !S.positions.length ? '' : (S.float >= 0 ? 'up' : 'down'),
    clock: pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60),
    regimeText, regimeCls,
    tabs: SYM_KEYS.map(k => ({ key: k, cn: SYMBOLS[k].cn, code: SYMBOLS[k].code, on: k === S.symbol })),
    sym: {
      cn: s.cn, code: s.code, read: s.read, hint: s.hint, lotTxt: s.lotTxt,
      price: s.px.toFixed(s.digits),
      change: (chg >= 0 ? '+' : '') + chg.toFixed(0) + ' 点 (' + (chgPct >= 0 ? '+' : '') + chgPct.toFixed(2) + '%)',
      changeCls: chg >= 0 ? 'up' : 'down',
      high: hi.toFixed(s.digits), low: lo.toFixed(s.digits),
      amp: ((hi - lo) / lo * 100).toFixed(2) + '%',
      reverse: S.symbol === 'USDJPY',
      buySub: '押' + baseLabel + '涨', sellSub: '押' + baseLabel + '跌',
      buyDir: '<b class="up">买入 = 押' + (s.baseCur === 'XAU' ? '金价' : s.base + '涨') + ' ▲</b><i>/</i><b class="down">卖出 = 押' + (s.baseCur === 'XAU' ? '金价' : s.base + '跌') + ' ▼</b>'
    },
    marginIn: S.marginIn, marginInLabel: money(S.marginIn, 0),
    lev: S.lev, levLabel: '×' + S.lev,
    levList: LEVELS.filter(v => v <= S.maxLev).map(v => ({ v, on: v === S.lev })),
    lotsHint: squeeze ? '杠杆太低:' + money(S.marginIn, 0) + ' 撬不动最小 0.01 手,把杠杆调高'
      : '≈ ' + lots.toFixed(2) + ' 手（' + s.lotTxt + '）',
    calc: {
      notional: '$' + kmb(notional), margin: money(margin),
      pip: money(pipVal, 2) + ' / 点',
      risk: Math.abs(netPerPoint) > 0 ? '≈ ' + Math.round(risk) + ' 点' : '—',
      riskCls: Math.abs(netPerPoint) <= 0 ? '' : (spacePct < 0.35 ? 'bad' : (spacePct < 1.2 ? 'warn' : '')),
      spread: spPts.toFixed(1) + ' 点',
      cost: money(spCost, 2) + (stressed ? ' ↑' : ''),
      stressed
    },
    canTrade: !(margin > free || squeeze),
    posCount: S.positions.length, positions,
    liq,
    news: S.news.slice(0, 40).map((n, i) => ({ id: i, time: n.time, text: n.text, meta: n.meta, cls: n.kind })),
    banner,
    insider: S.insider,
    insiderBtn: S.insider <= 0 ? '情报已用尽' : (!S.pending ? '等待快讯' : (S.pending.reveal ? '方向已确认' : '使用情报')),
    insiderEnabled: S.insider > 0 && !!S.pending && !S.pending.reveal
  };
}

function chartData() {
  if (!S) return null;
  const s = SYMBOLS[S.symbol];
  return {
    candles: s.candles.slice(-64),
    digits: s.digits,
    price: s.px,
    lq: liqOf(S.symbol),
    lines: S.positions.filter(p => p.sym === S.symbol)
      .map(p => ({ price: p.entry, dir: p.dir })),
    shock: !!S.shock
  };
}

module.exports = {
  setHandlers, init, resume, tick, snapshot, chartData,
  openPosition, closePosition, forceCloseAll, useInsider,
  setSymbol, setMargin, setLev, setGuideOpen, setConfirmOpen,
  chooseStory, closeStory,
  saveProgress, loadSave, clearSave, quitToLobby, saveSummary,
  historyView, historyBadge, clearRecords, deleteRecord, ledSeed,
  exportResultText, exportCsvText,
  GUIDE_STEPS, SYM_KEYS, LEVELS,
  get state() { return S; },
  get tickMs() { return tickMs; }
};
