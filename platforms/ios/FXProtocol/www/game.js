'use strict';

/* ============================================================
   F/X PROTOCOL — 模拟外汇交易终端
   ============================================================ */

const $ = id => document.getElementById(id);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);
const pad2 = n => String(n).padStart(2, '0');

function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function money(n, d = 2) {
  return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: d, maximumFractionDigits: d
  });
}
function signed(n, d = 2) {
  return (n >= 0 ? '+$' : '-$') + Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: d, maximumFractionDigits: d
  });
}
/**
 * 把数字文本逐字符拆成 <span>，对发生变化的「数字位」附加 .roll 让其跳动/滚动，
 * 实现「金额数字在跳，而不是整块在闪」的效果（替代旧的整卡 flashPnl）。
 */
function rollDigits(el, text) {
  if (!el) return;
  const prev = (el.getAttribute('data-roll') || '').split('');
  const next = String(text).split('');
  let html = '';
  for (let i = 0; i < next.length; i++) {
    const ch = next[i];
    const isDigit = ch >= '0' && ch <= '9';
    const changed = prev[i] !== ch;
    if (isDigit) {
      html += '<span class="d' + (changed ? ' roll' : '') + '">' + ch + '</span>';
    } else {
      html += '<span class="d-sep">' + (ch === ' ' ? '&nbsp;' : ch) + '</span>';
    }
  }
  el.setAttribute('data-roll', text);
  el.innerHTML = html;
}
/** 以金额格式写入并让变化的数位跳动。 */
function setMoney(el, value, d) {
  if (!el) return;
  if (d === undefined) d = 2;
  rollDigits(el, money(value, d));
}
function kmb(n) {
  if (Math.abs(n) >= 1000000) return (n / 1000000).toFixed(2) + 'M';
  if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + 'K';
  return n.toFixed(0);
}

/* ============================================================
   品种
   vol    = 每 tick(2 模拟秒)的价格标准差,单位 point
            按真实年化波动率反推:EUR/USD ≈7.5%、GBP/USD ≈9%、
            USD/JPY ≈9.5%、XAU/USD ≈16%,再折算到 1 分钟窗口,
            使「1 分钟 ≈ 1~2 pip、1 小时 ≈ 12~16 pip」与历史一致
   newsScale = 新闻冲击的品种系数(黄金按美元计,幅度天然更大)
   ============================================================ */
const SYMBOLS = {
  EURUSD: {
    code: 'EUR/USD', cn: '欧元 / 美元', short: '欧元',
    base: '欧元', baseCur: 'EUR', quoteCur: 'USD',
    read: '1 欧元 = 1.0842 美元',
    up: '欧元变强（美元变弱）', down: '欧元变弱（美元变强）',
    hint: '最主流的品种，成交量大、走势相对温和。适合练手。',
    lotTxt: '1 手 = 10 万欧元',
    px: 1.0842, point: 0.0001, digits: 5, pointVal: 10, vol: 0.26, newsScale: 1.00, spread: 1.8
  },
  GBPUSD: {
    code: 'GBP/USD', cn: '英镑 / 美元', short: '英镑',
    base: '英镑', baseCur: 'GBP', quoteCur: 'USD',
    read: '1 英镑 = 1.2684 美元',
    up: '英镑变强（美元变弱）', down: '英镑变弱（美元变强）',
    hint: '外号「妖镑」，脾气比欧元躁，同样的消息它动得更凶。',
    lotTxt: '1 手 = 10 万英镑',
    px: 1.2684, point: 0.0001, digits: 5, pointVal: 10, vol: 0.31, newsScale: 1.15, spread: 2.4
  },
  USDJPY: {
    code: 'USD/JPY', cn: '美元 / 日元', short: '日元',
    base: '美元', baseCur: 'USD', quoteCur: 'JPY',
    read: '1 美元 = 151.24 日元',
    up: '美元变强（日元变弱）', down: '美元变弱（日元变强）',
    hint: '注意：这里美元在前，所以数字变大＝美元更强，和欧美正好相反。',
    lotTxt: '1 手 = 10 万美元',
    px: 151.24, point: 0.01, digits: 3, pointVal: 6.6, vol: 0.29, newsScale: 1.10, spread: 2.0
  },
  XAUUSD: {
    code: 'XAU/USD', cn: '黄金 / 美元', short: '黄金',
    base: '黄金', baseCur: 'XAU', quoteCur: 'USD',
    read: '1 盎司黄金 = 2384.50 美元',
    up: '金价上涨（避险情绪升温）', down: '金价下跌（避险情绪退潮）',
    hint: '不是货币，是贵金属。波动是外汇的 2 倍以上，仓位要更小。',
    lotTxt: '1 手 = 100 盎司黄金',
    px: 2384.5, point: 0.1, digits: 2, pointVal: 10, vol: 0.46, newsScale: 2.20, spread: 5.6
  }
};
const SYM_KEYS = Object.keys(SYMBOLS);

function notionalPerLot(sym, price) {
  if (sym === 'USDJPY') return 100000;
  if (sym === 'XAUUSD') return 100 * price;
  return 100000 * price;
}

/* ============================================================
   新闻库
   d = 预期方向(+1 涨 / -1 跌)   m = 幅度
   ============================================================ */
const NEWS_BANK = {
  EURUSD: [
    { t: 'ECB 管委 Stournaras:若通胀继续回落,6 月降息是合理选项', d: -1, m: 'm' },
    { t: '欧元区 3 月 CPI 同比 +2.4%,低于市场预期的 2.6%', d: -1, m: 'l' },
    { t: '德国 4 月 IFO 商业景气指数升至 89.4,创一年新高', d: 1, m: 's' },
    { t: '美联储官员沃勒:不排除年内再加息一次的可能', d: -1, m: 'm' },
    { t: '美国非农新增 18.7 万,大幅高于预期 12 万', d: -1, m: 'l' },
    { t: '欧元区 3 月失业率降至 6.4%,为历史最低水平', d: 1, m: 's' },
    { t: '法国制造业 PMI 跌破荣枯线至 48.1', d: -1, m: 's' },
    { t: 'ECB 执委施纳贝尔:不应过早放松货币政策', d: 1, m: 'm' },
    { t: '欧元区 ZEW 经济景气指数大幅回升至 42.9', d: 1, m: 'm' }
  ],
  GBPUSD: [
    { t: '英国央行维持利率 5.25% 不变,但有两票支持降息', d: -1, m: 'm' },
    { t: '英国 2 月 GDP 环比 +0.2%,好于预期的 +0.1%', d: 1, m: 's' },
    { t: '英国 CPI 同比 +3.4%,降幅快于市场预期', d: -1, m: 'l' },
    { t: '英国央行行长贝利:降息仍需要更多证据', d: 1, m: 'm' },
    { t: '英国 3 月零售销售环比 -0.4%,连续两个月下滑', d: -1, m: 's' },
    { t: '北爱尔兰贸易安排达成新协议,政治风险溢价回落', d: 1, m: 'm' },
    { t: '英国薪资增速放缓至 5.6%,为近两年最低', d: -1, m: 'm' }
  ],
  USDJPY: [
    { t: '日本央行审议委员:YCC 政策调整已进入讨论范围', d: -1, m: 'l' },
    { t: '日本财务省官员:对过度波动"深感忧虑",不排除任何手段', d: -1, m: 'm' },
    { t: '美债 10 年期收益率突破 4.65%,创年内新高', d: 1, m: 'm' },
    { t: '日本 3 月核心 CPI 同比 +2.6%,高于市场预期', d: -1, m: 's' },
    { t: '美联储 3 月会议纪要显示官员对降息保持耐心', d: 1, m: 'm' },
    { t: '日本一季度短观大型制造业景气指数下滑', d: 1, m: 's' },
    { t: '东京方面确认已就汇率问题与美方保持密切联系', d: -1, m: 'm' }
  ],
  XAUUSD: [
    { t: '中东局势骤然升级,避险资金涌入贵金属', d: 1, m: 'l' },
    { t: '全球最大黄金 ETF 单日增持 8.2 吨', d: 1, m: 'm' },
    { t: '美债实际收益率上行,压制无息资产估值', d: -1, m: 'm' },
    { t: '美元指数站上 106,创五个月新高', d: -1, m: 'm' },
    { t: '多国央行连续第七个月净增持黄金储备', d: 1, m: 's' },
    { t: '美国 CPI 超预期,市场推迟首次降息押注', d: -1, m: 'l' },
    { t: '瑞士精炼厂数据显示亚洲实物金需求回暖', d: 1, m: 's' }
  ]
};

/* 新闻冲击幅度(point),基准以 EUR/USD 为准,再乘品种系数
   s 一般数据 / m 重要数据 / l 央行决议级 */
const MAG = { s: [10, 20], m: [26, 48], l: [56, 88] };

/* ============================================================
   全局状态
   ============================================================ */
let S = null;
let canvas, cctx;
let tickMs = 400;
let tickTimer = null;

/* ============================================================
   初始化
   ============================================================ */
function seedSymbol(sym) {
  const s = SYMBOLS[sym];
  const arr = [];
  let px = s.px * (1 + rnd(-0.0015, 0.0015));
  // 一根 K 线 = 1 模拟分钟(30 ticks),按分钟级真实波动生成
  const mvCandle = s.vol * Math.sqrt(30) * s.point;
  for (let i = 0; i < 100; i++) {
    // 纯随机游走:不外加趋势,布朗运动本身就会走出自然的波段与回撤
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

function startGame(capital, maxLev, ms) {
  clearSave();          // 新开一局,旧存档作废
  SYM_KEYS.forEach(seedSymbol);
  tickMs = ms || 400;
  startLoop();
  S = {
    phase: 'live',
    capital,
    balance: capital,
    maxLev,
    positions: [],
    usedMargin: 0,
    float: 0,
    equity: capital,
    symbol: 'EURUSD',
    lev: Math.min(100, maxLev),
    marginIn: Math.max(200, Math.round(capital * 0.05 / 50) * 50),
    tickCount: 0,
    simTime: 9 * 3600 + 30 * 60,
    regime: { type: 'range', sym: null, dir: 0, strength: 0 },
    regimeUntil: 60,
    nextNewsAt: 28,
    pending: null,
    shock: null,
    after: null,
    news: [],
    newsDirty: true,
    insider: 1,
    stats: {
      wins: 0, losses: 0, trades: 0,
      streakWin: 0, streakLoss: 0,
      bestWin: 0, worstLoss: 0,
      peak: capital, maxDD: 0, forced: 0,
      maxLots: 0, maxHold: 0, revenge: 0, newsOpen: 0,
      insiderUsed: 0, insiderWin: 0, goldTrades: 0, fakeLoss: 0, fakeWin: 0,
      longWins: 0, shortWins: 0, flatSince: 0, partials: 0,
      cost: 0
    },
    lastClose: null,
    flags: {},
    stories: new Set(),
    storyQueue: [],
    storyOpen: false,
    guideOpen: false,
    rescueUsed: false,
    posSeq: 1
  };

  $('lobby').classList.remove('show');
  $('resultLayer').classList.remove('show');
  $('storyLayer').classList.remove('show');
  $('banner').classList.remove('show');

  renderTabs();
  renderLevers();
  syncLotInputs();
  renderHUD();
  renderPositions();
  renderNews();
  pushNews('系统', '账户已接入 F/X PROTOCOL 模拟撮合引擎。初始净值 ' + money(capital) + '。', 'sys');
  pushNews('系统', '行情由新闻快讯驱动:预告发布后约 6 秒,价格开始剧烈波动。', 'sys');
  pushNews('系统', '读懂标题暗示的方向,就是你在这张桌子上的全部技术含量。', 'sys');
  updateRegime(true);
}

/* ============================================================
   行情引擎
   ============================================================ */
function updateRegime(force) {
  if (!force && S.tickCount < S.regimeUntil) return;
  // 震荡占多数：大部分时间市场没有方向，追趋势的人在这里反复被打脸
  S.regimeUntil = S.tickCount + Math.floor(rnd(46, 92));
  if (Math.random() < 0.53) {
    S.regime = { type: 'range', sym: null, dir: 0, strength: 0 };
  } else {
    S.regime = {
      type: 'trend',
      sym: pick(SYM_KEYS),
      dir: Math.random() < 0.5 ? 1 : -1,
      strength: rnd(0.05, 0.14)
    };
  }
  renderRegime();
}

function movePrices() {
  for (const k of SYM_KEYS) {
    const s = SYMBOLS[k];
    let vol = s.vol;
    if (S.shock && S.shock.sym === k) vol *= S.shock.volMult;
    if (S.after && S.after.sym === k) vol *= 1.9;
    if (S.pending && S.pending.sym === k) vol *= 1.35;

    let drift = 0;
    if (S.regime.sym === k) drift = S.regime.dir * S.regime.strength;

    let d = gauss() * vol + drift;

    if (S.shock && S.shock.sym === k) {
      const sg = S.shock.segs[S.shock.segIdx];
      d += sg.dir * sg.rate;
      if (--S.shock.segLeft <= 0) {
        S.shock.segIdx++;
        if (S.shock.segIdx >= S.shock.segs.length) {
          // 冲击结束：把位移还回去(retrace),追在末端的人被套在这里
          S.after = {
            sym: k,
            left: 26,
            total: 26,
            pull: -sg.dir * (S.shock.mag || 0) * 1.15
          };
          S.shock = null;
        } else {
          S.shock.segLeft = S.shock.segs[S.shock.segIdx].ticks;
          onShockFlip(S.shock);
        }
      }
    } else if (S.after && S.after.sym === k) {
      // 消息消化完，价格把这些位移还回去 —— 追在最末端的人正好被套在这里
      // 均匀摊到 total 个 tick（旧写法用递减的 left 做分母，累加会放大到 4 倍）
      d += (S.after.pull || 0) / Math.max(1, S.after.total || S.after.left);
      S.after.left--;
      if (S.after.left <= 0) S.after = null;
    }

    s.px = Math.max(s.point * 40, s.px + d * s.point);
  }
}

function onShockFlip(shock) {
  if (!shock || !shock.fake || shock.fakeNoted) return;
  shock.fakeNoted = true;
  const code = SYMBOLS[shock.sym].cn;
  pushNews('消息澄清', '该报道被证实不实,消息源已撤回 — ' + code + ' 价格正在快速反向修正',
    'fake', '假消息 · 追单者已被埋');
  toast('那条消息是假的', 'warn');

  const b = $('banner');
  b.classList.add('show', 'fake');
  $('bannerTag').textContent = '消息反转';
  $('bannerSym').textContent = code;
  $('bannerSrc').textContent = '已证伪';
  $('bannerText').textContent = '报道被撤回:此前方向完全错误,价格正在反向修正';
  $('bannerCd').textContent = '';

  setTimeout(() => {
    if (!S || S.pending) return;
    b.classList.remove('show');
  }, 3000);
}

function updateCandles() {
  for (const k of SYM_KEYS) {
    const s = SYMBOLS[k];
    const cur = s.candles[s.candles.length - 1];
    cur.c = s.px;
    if (s.px > cur.h) cur.h = s.px;
    if (s.px < cur.l) cur.l = s.px;
    if (S.tickCount % 30 === 0) {
      s.candles.push({ o: s.px, h: s.px, l: s.px, c: s.px });
      if (s.candles.length > 130) s.candles.shift();
    }
  }
}

/* ============================================================
   新闻引擎
   ============================================================ */
/* 消息来源:不同来源的可信度不同(传闻类更容易是假消息)
   越靠近"内部消息",标题与真实方向的偏离越常见 —— 这就是散户常踩的那一脚 */
const SOURCES = {
  '官方数据': 0.04,
  '央行公告': 0.07,
  '主流通讯社': 0.17,
  '未具名消息人士': 0.45,
  '社交媒体传闻': 0.66
};
const SOURCE_POOL = [
  '官方数据', '官方数据', '官方数据',
  '央行公告', '央行公告',
  '主流通讯社', '主流通讯社', '主流通讯社',
  '未具名消息人士', '未具名消息人士',
  '社交媒体传闻'
];

function pushNews(tag, text, kind, meta) {
  const t = S ? S.simTime : 0;
  S.news.unshift({
    tag,
    text,
    kind: kind || 'normal',
    meta: meta || '',
    time: pad2(Math.floor(t / 3600) % 24) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60)
  });
  if (S.news.length > 40) S.news.pop();
  S.newsDirty = true;
}

function updateNews() {
  // 预告倒计时
  if (S.pending) {
    S.pending.left--;
    if (S.pending.left <= 0) fireNews();
    return;
  }
  // 冲击余波
  if (S.shock) return;

  if (S.tickCount >= S.nextNewsAt) {
    issueNews();
  }
}

function issueNews() {
  const sym = pick(SYM_KEYS);
  const item = pick(NEWS_BANK[sym]);

  // 来源决定这条消息有多可能是假的
  const src = pick(SOURCE_POOL);
  const fakeP = SOURCES[src] || 0.1;
  const roll = Math.random();

  let kind;                     // truth | flip | fake
  if (roll < fakeP) kind = 'fake';
  else if (roll < fakeP + 0.22) kind = 'flip';
  else kind = 'truth';

  const fake = kind === 'fake';
  const flip = kind === 'flip';
  const dir = item.d * (kind === 'truth' ? 1 : -1);   // 最终真实方向
  const range = MAG[item.m];
  const mag = Math.round(rnd(range[0], range[1]) * (SYMBOLS[sym].newsScale || 1));

  S.pending = {
    sym,
    text: item.t,
    dir,
    dir0: item.d,          // 标题暗示的方向(假消息的诱多阶段用)
    mag,
    flip,
    fake,
    src,
    left: Math.floor(rnd(26, 34)),   // 约 6.5 - 8.5 秒
    total: 0,
    reveal: false
  };
  S.pending.total = S.pending.left;

  pushNews('快讯预告', item.t, 'alert',
    sym + ' · 来源 ' + src + ' · 预估影响 ' + mag + ' 点');

  S.nextNewsAt = S.tickCount + Math.floor(rnd(54, 86));
  $('banner').classList.add('show');
  $('banner').classList.remove('hit');
  $('banner').classList.remove('fake');

  if (!S.hintShown) {
    S.hintShown = true;
    toast('快讯已发布 · 数秒后行情将剧烈波动', 'ok');
  }
}

function fireNews() {
  const p = S.pending;
  S.pending = null;

  let segs;
  if (p.fake) {
    // 假消息:先小幅顺着标题走(诱多/诱空),再突然反向吞回去
    segs = [
      { dir: p.dir0, ticks: 5, rate: p.mag * 0.30 / 5 },
      { dir: -p.dir0, ticks: 7, rate: p.mag * 1.25 / 7 }
    ];
  } else {
    segs = [{ dir: p.dir, ticks: 9, rate: p.mag / 9 }];
  }

  S.shock = {
    sym: p.sym,
    segs,
    segIdx: 0,
    segLeft: segs[0].ticks,
    mag: p.mag,
    volMult: p.fake ? 4.2 : 3.4,
    fake: p.fake
  };

  pushNews('行情冲击', SYMBOLS[p.sym].cn + ' — 价格开始剧烈波动' + (p.flip ? ',市场解读与预期完全相反' : ''),
    'shock', p.mag + ' 点位移 · 波动率放大 ' + (p.fake ? '4.2' : '3.4') + '×');

  const b = $('banner');
  b.classList.add('hit');
  $('bannerTag').textContent = '正在消化';
  $('bannerCd').textContent = '';

  setTimeout(() => {
    if (!S || S.pending) return;
    b.classList.remove('show');
  }, 4200);
}

/* ============================================================
   交易
   ============================================================ */
/* 撮合成本：点差 + 滑点
   真实盘口里你永远买在卖价、卖在买价，中间那道缝就是成本；
   新闻窗口里点差还会张开，滑点也更狠 —— 追单的人付两份钱。 */
function spreadOf(s) { return s.spread || 1.8; }
const isStressed = () => !!(S && (S.pending || S.shock || S.after));
/* 新闻窗口里点差会张开:报价变稀、做市商撤单,进出两道缝一起变宽 */
const STRESS_SPREAD = 1.7;
function spreadNow(s) { return spreadOf(s) * (isStressed() ? STRESS_SPREAD : 1); }

function fillPrice(s, dir, stressed, closing) {
  const sp = spreadNow(s);
  const half = sp * 0.5;
  let slip = 0;
  if (stressed) slip = sp * rnd(0.40, 1.20);         // 高波动时滑点明显
  else if (Math.random() < 0.28) slip = sp * rnd(0.15, 0.55);
  const sign = closing ? -dir : dir;                  // 平仓同样吃不利方向
  return s.px + sign * (half + slip) * s.point;
}

function costOf(s, fill, mid, lots) {
  return Math.abs(fill - mid) / s.point * s.pointVal * lots;
}

function currentMargin(lots, lev) {
  const s = SYMBOLS[S.symbol];
  return notionalPerLot(S.symbol, s.px) * lots / lev;
}

/* ---------- 杠杆的真正作用 ----------
   你决定的是「押多少保证金」,杠杆决定这笔钱能撬动多大的名义仓位:
     仓位(手) = 保证金 × 杠杆 ÷ 每手名义价值
   ×20 和 ×500 差 25 倍 —— 同样的钱,同样的行情,盈亏也差 25 倍,
   而强平距离被压缩到 1/25。这才是杠杆:它不制造机会,只放大结果。 */
function lotsFromMargin(margin, lev, sym, px) {
  const key = sym || S.symbol;
  return margin * lev / notionalPerLot(key, px || SYMBOLS[key].px);
}
function roundLots(v) {
  // 向下取到 0.01 手:宁可少开一点,也不让实际占用的保证金超过玩家押的那笔钱
  return Math.max(0.01, Math.floor(v * 100 + 1e-6) / 100);
}
// 当前下单参数换算出的手数
function orderLots() {
  return roundLots(lotsFromMargin(S.marginIn, S.lev, S.symbol, SYMBOLS[S.symbol].px));
}

function openPosition(dir) {
  if (!S || S.phase !== 'live') return;
  const lev = S.lev;
  const s = SYMBOLS[S.symbol];
  const lots = orderLots();
  if (lots < 0.01) { toast('手数过小', 'warn'); return; }

  const margin = currentMargin(lots, lev);
  const free = S.equity - S.usedMargin;

  if (margin > free) {
    toast('保证金不足:这笔要 ' + money(margin) + ',可用 ' + money(free) +
      (margin > S.marginIn ? '（杠杆太低,' + money(S.marginIn, 0) + ' 撬不动最小 0.01 手）' : ''), 'warn');
    return;
  }

  const stressed = isStressed();
  const entryPx = fillPrice(s, dir, stressed, false);
  S.stats.cost += costOf(s, entryPx, s.px, lots);
  const p = {
    id: S.posSeq++,
    sym: S.symbol,
    dir,
    lots,
    lev,
    entry: entryPx,
    entryMid: s.px,
    margin,
    pnl: 0,
    openTick: S.tickCount,
    atNews: !!(S.pending || S.shock),
    fakeNews: !!((S.pending && S.pending.fake) || (S.shock && S.shock.fake))
  };
  S.positions.push(p);
  S.usedMargin += margin;

  // —— 行为统计,供剧情条件使用 ——
  if (lots > S.stats.maxLots) S.stats.maxLots = lots;
  if (p.atNews) S.stats.newsOpen++;
  if (S.symbol === 'XAUUSD') S.stats.goldTrades++;
  if (lev >= 500) S.flags.used500 = true;
  const lc = S.lastClose;
  if (lc && lc.pnl < 0 && lc.sym === S.symbol && S.tickCount - lc.tick <= 30) {
    S.stats.revenge++;   // 亏损后十秒内原地反手
  }
  S.stats.flatSince = 0;

  const filled = costOf(s, entryPx, s.px, lots);
  pushNews('成交', (dir > 0 ? '买入' : '卖出') + ' ' + s.cn + ' ' + lots.toFixed(2) + ' 手 @ ' +
    entryPx.toFixed(s.digits) + ' · ×' + lev +
    (filled > 0.005 ? ' · 点差滑点 -' + money(filled, 2) : ''), dir > 0 ? 'buy' : 'sell');
  toast((dir > 0 ? '买入' : '卖出') + ' ' + s.cn + ' 已成交' +
    (stressed ? ' · 点差张开' : ''), 'ok');
  // 第一次开仓点破「一进场就亏」的那点钱
  if (!S.flags.spreadNoted && filled >= 0.05) {
    S.flags.spreadNoted = true;
    setTimeout(() => toast('你已经浮亏 ' + money(filled) + ' —— 那是点差，不是行情', 'warn'), 1100);
  }
  renderPositions();
  renderHUD();
}

function closePosition(id, silent, lots) {
  if (!S) return;
  const i = S.positions.findIndex(p => p.id === id);
  if (i < 0) return;
  const p = S.positions[i];
  const s = SYMBOLS[p.sym];

  // 平仓手数:不传或超出剩余手数即全平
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

  /* ---------- 部分平仓:仓位保留,盈亏先落袋 ---------- */
  if (!isFull) {
    p.lots = Math.round((p.lots - qty) * 100) / 100;
    p.margin = Math.max(0, p.margin - marginPart);
    p.realized = (p.realized || 0) + pnl;
    p.partials = (p.partials || 0) + 1;
    S.stats.partials++;

    if (!silent) {
      toast('减仓 ' + qty.toFixed(2) + ' 手 · ' + signed(pnl), pnl >= 0 ? 'ok' : 'warn');
      pushNews('减仓', s.cn + ' 平掉 ' + qty.toFixed(2) + ' 手,剩 ' + p.lots.toFixed(2) +
        ' 手 · 本次 ' + signed(pnl), pnl >= 0 ? 'buy' : 'sell');
    }

    recalc();
    renderPositions();
    renderHUD();
    checkStories();

    if (pnlBatch) {
      pnlBatch.sum += pnl;
      pnlBatch.n++;
      pnlBatch.sym = s.cn;
    } else if (!silent) {
      flashPnl(pnl, {
        tag: '减仓 · ' + s.cn,
        sub: qty.toFixed(2) + ' 手 · 剩 ' + p.lots.toFixed(2) + ' 手 · 占账户 ' + pnlPct(pnl)
      });
    }
    return;
  }

  /* ---------- 全部平仓:累计已实现盈亏后结算 ---------- */
  const totalPnl = (p.realized || 0) + pnl;
  const totalLots = qty;
  S.positions.splice(i, 1);

  S.stats.trades++;
  const held = S.tickCount - (p.openTick || S.tickCount);
  if (held > S.stats.maxHold) S.stats.maxHold = held;
  S.lastClose = { sym: p.sym, dir: p.dir, pnl: totalPnl, tick: S.tickCount };
  if (totalPnl >= 0) {
    S.stats.wins++;
    S.stats.streakWin++;
    S.stats.streakLoss = 0;
    S.stats.bestWin = Math.max(S.stats.bestWin, totalPnl);
    if (p.dir > 0) S.stats.longWins++; else S.stats.shortWins++;
    if (p.atNews) S.stats.insiderWin++;
    if (p.fakeNews) S.stats.fakeWin++;
  } else {
    if (p.fakeNews) S.stats.fakeLoss++;
    S.stats.losses++;
    S.stats.streakLoss++;
    S.stats.streakWin = 0;
    S.stats.worstLoss = Math.min(S.stats.worstLoss, totalPnl);
  }

  if (!silent) {
    toast((totalPnl >= 0 ? '平仓盈利 ' : '平仓亏损 ') + signed(totalPnl),
      totalPnl >= 0 ? 'ok' : 'warn');
    pushNews('平仓', s.cn + ' ' + totalLots.toFixed(2) + ' 手 平仓 · ' + signed(totalPnl),
      totalPnl >= 0 ? 'buy' : 'sell');
  }

  recalc();
  renderPositions();
  renderHUD();
  checkStories();
  checkEnd();

  if (pnlBatch) {
    pnlBatch.sum += pnl;
    pnlBatch.n++;
    pnlBatch.sym = s.cn;
  } else if (!silent) {
    flashPnl(pnl, {
      tag: '平仓 · ' + s.cn,
      sub: totalLots.toFixed(2) + ' 手 · ×' + p.lev + ' · 占账户 ' + pnlPct(pnl)
    });
  }
}

function forceCloseAll(reason) {
  const ids = S.positions.map(p => p.id);
  pnlBatch = { sum: 0, n: 0, sym: '' };
  ids.forEach(id => closePosition(id, true));
  const batch = pnlBatch;
  pnlBatch = null;

  S.stats.forced++;
  if (batch.n) {
    flashPnl(batch.sum, {
      forced: true,
      tag: '强制平仓',
      sub: batch.n + ' 笔持仓被一次性了结 · 占账户 ' + pnlPct(batch.sum)
    });
  }
  if (reason === 'margin') {
    pushNews('风险事件', '保证金比例触及强平线,所有持仓已被系统强制平仓。', 'shock', '强制平仓');
  }
}

function floating() {
  let sum = 0;
  for (const p of S.positions) {
    const s = SYMBOLS[p.sym];
    p.pnl = (s.px - p.entry) / s.point * s.pointVal * p.lots * p.dir;
    p.mark = s.px;
    sum += p.pnl;
  }
  S.float = sum;
  return sum;
}

function recalc() {
  S.equity = S.balance + floating();
  S.stats.peak = Math.max(S.stats.peak, S.equity);
  const dd = S.stats.peak > 0 ? (S.stats.peak - S.equity) / S.stats.peak : 0;
  if (dd > S.stats.maxDD) S.stats.maxDD = dd;
}

/* ============================================================
   强制平仓线
   规则：净值 ≤ 已用保证金 × LIQ_RATIO 时，所有持仓被一次性了结。
   下面把这些数字换算成玩家看得懂的两个量：
     · 保证金水平（净值 ÷ 已用保证金，1 = 100%）
     · 强平价（假设其它品种不动，本品种单独要走到哪个价位）
   ============================================================ */
const LIQ_RATIO = 0.25;

/* 本品种的净敞口：每 1 点价格变动推动净值多少美元（含方向） */
function netPerPointOf(sym) {
  let net = 0, n = 0;
  for (const p of S.positions) {
    if (p.sym !== sym) continue;
    net += p.dir * SYMBOLS[sym].pointVal * p.lots;
    n++;
  }
  return n ? net : 0;
}

function liqOf(sym) {
  if (!S || !S.positions.length) return null;
  const s = SYMBOLS[sym];
  const net = netPerPointOf(sym);
  if (!net) return null;          // 同品种多空对冲，单独走价格不会爆
  const buffer = S.equity - S.usedMargin * LIQ_RATIO;   // 还能亏掉多少美元
  const pts = buffer / net;       // > 0 → 净多头需要下跌这么多点
  return {
    price: s.px - pts * s.point,
    pts: Math.abs(pts),
    perPoint: Math.abs(net)
  };
}

/* 价格空间（%）：还要走掉现价的百分之几才碰到强平 */
function liqSpacePct(sym, lq) {
  const s = SYMBOLS[sym];
  return lq.pts * s.point / s.px * 100;
}

function checkMargin() {
  if (!S.positions.length) return;
  const eq = S.equity;
  if (eq <= S.usedMargin * LIQ_RATIO) {
    forceCloseAll('margin');
  }
}

/* ============================================================
   HUD 渲染
   ============================================================ */
function renderHUD() {
  if (!S) return;
  setMoney($('s-equity'), S.equity);
  setMoney($('s-free'), Math.max(0, S.equity - S.usedMargin));
  setMoney($('s-margin'), S.usedMargin);

  const f = $('s-float');
  if (S.positions.length) setMoney(f, S.float);
  else { f.textContent = '—'; f.removeAttribute('data-roll'); }
  f.style.color = !S.positions.length ? 'var(--dim)' : (S.float >= 0 ? 'var(--up)' : 'var(--down)');

  const eq = $('s-equity');
  eq.style.color = S.equity >= S.capital ? '#e3eaf5' : '#ff9aa4';

  // 时钟
  const t = S.simTime % 86400;
  $('clock').textContent =
    pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60);

  // 报价(区间口径:与图表可见范围一致)
  const s = SYMBOLS[S.symbol];
  const view = s.candles.slice(-64);
  $('q-price').textContent = s.px.toFixed(s.digits);
  const openPx = view[0].o;
  const chg = (s.px - openPx) / s.point;
  const chgPct = (s.px - openPx) / openPx * 100;
  const qc = $('q-change');
  qc.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(0) + ' 点 (' + (chgPct >= 0 ? '+' : '') + chgPct.toFixed(2) + '%)';
  qc.style.color = chg >= 0 ? 'var(--up)' : 'var(--down)';

  // 区间高/低/振幅
  let hi = -Infinity, lo = Infinity;
  for (const d of view) {
    if (d.h > hi) hi = d.h;
    if (d.l < lo) lo = d.l;
  }
  $('o-high').textContent = hi.toFixed(s.digits);
  $('o-low').textContent = lo.toFixed(s.digits);
  $('o-amp').textContent = ((hi - lo) / lo * 100).toFixed(2) + '%';

  // 下单面板计算：保证金 × 杠杆 = 名义仓位,盈亏跟着杠杆走
  const lev = S.lev;
  const lots = orderLots();
  const notional = notionalPerLot(S.symbol, s.px) * lots;
  const margin = notional / lev;
  const pipVal = s.pointVal * lots;
  // 杠杆太低:最小 0.01 手占用的保证金都比投入的多得多
  const squeeze = margin > S.marginIn * 1.02;

  $('calcNotional').textContent = '$' + kmb(notional);
  $('calcMargin').textContent = money(margin);
  $('calcPip').textContent = money(pipVal, 2) + ' / 点';
  // 点差成本：往返一次买卖两道缝，高波动时还要再加滑点
  const spPts = spreadNow(s);
  const spCost = spPts * s.pointVal * lots;
  const stressedNow = S.pending || S.shock || S.after;
  const spEl = $('calcSpread');
  spEl.textContent = spPts.toFixed(1) + ' 点';
  spEl.style.color = stressedNow ? 'var(--gold)' : 'var(--text)';
  const ce = $('calcCost');
  ce.textContent = money(spCost, 2) + (stressedNow ? ' ↑' : '');
  ce.style.color = stressedNow ? 'var(--gold)' : 'var(--text)';
  ce.title = '点差成本（进出各一次，往返合计）' + (stressedNow ? '，当前新闻窗口另有滑点，实际更高' : '');
  $('lotsLabel').textContent = money(S.marginIn, 0);
  $('levLabel').textContent = '×' + lev;
  $('orderSym').textContent = s.cn;
  $('lotsHint').textContent = squeeze
    ? '杠杆太低:' + money(S.marginIn, 0) + ' 撬不动最小 0.01 手,把杠杆调高'
    : '≈ ' + lots.toFixed(2) + ' 手（' + s.lotTxt + '）';
  renderSymIntro();

  const baseLabel = s.baseCur === 'XAU' ? '金价' : s.base;
  $('btnBuySub').textContent = '押' + baseLabel + '涨';
  $('btnSellSub').textContent = '押' + baseLabel + '跌';

  // 强平距离:没有同品种持仓时,按「按下这一单」估算 —— 杠杆越高,这个数字越小
  let netPerPoint = 0, hasPos = false;
  for (const p of S.positions) {
    if (p.sym !== S.symbol) continue;
    netPerPoint += p.dir * SYMBOLS[p.sym].pointVal * p.lots;
    hasPos = true;
  }
  const estimating = !hasPos;
  if (estimating) netPerPoint = pipVal;
  const buffer = S.equity - S.usedMargin * LIQ_RATIO;
  const risk = netPerPoint !== 0 ? Math.abs(buffer / netPerPoint) : 0;
  const riskEl = $('calcRisk');
  if (Math.abs(netPerPoint) > 0) {
    const spacePct = risk * s.point / s.px * 100;   // 还要走掉现价的百分之几
    const critical = spacePct < 0.35, tight = spacePct < 1.2;
    riskEl.textContent = '≈ ' + Math.round(risk) + ' 点';
    riskEl.style.color = critical ? '#ff5f45' : (tight ? 'var(--gold)' : 'var(--text)');
    riskEl.title = (estimating ? '按下这一单后：' : '按当前持仓净头寸：') +
      '价格反向走 ' + Math.round(risk) + ' 点（' + spacePct.toFixed(2) +
      '%）触及强平线，全部持仓被强制了结';
  } else {
    riskEl.textContent = '—';
    riskEl.style.color = 'var(--dim)';
    riskEl.title = '同品种多空对冲，价格单独走不会触发强平';
  }

  const free = S.equity - S.usedMargin;
  const dis = margin > free;
  // 杠杆太低时,最小 0.01 手都比投入的保证金大得多 —— 这种单不该放出去
  $('btnBuy').disabled = dis || squeeze;
  $('btnSell').disabled = dis || squeeze;

  // 情报
  $('insiderCount').textContent = S.insider;
  const barBtn = $('btnInsiderBar');
  barBtn.disabled = S.insider <= 0 || !S.pending || S.pending.reveal;
  barBtn.textContent = S.insider <= 0
    ? '情报已用尽'
    : (!S.pending ? '等待快讯' : (S.pending.reveal ? '方向已确认' : '使用情报'));

  syncLotInputs();          // 可用资金变了,滑块量程跟着变
  renderLiq();

  // 实时评级：随收益率 / 胜率 / 强平次数动态浮动（仅游戏中显示）
  const gEl = $('s-grade');
  if (gEl) {
    const curRet = S.capital > 0 ? (S.equity - S.capital) / S.capital * 100 : 0;
    const cg = computeGrade({ ret: curRet, trades: S.stats.trades, wins: S.stats.wins, forced: S.stats.forced });
    gEl.textContent = cg.grade;
    gEl.className = 'grade-' + cg.grade;
    gEl.title = cg.label + ' · 实时评级随战况浮动';
  }
}

/* 保证金水位条：把「离强平还有多远」画成一条会缩短的条 */
/* 全账户里最接近强平的那个品种（标尺显示的就是它） */
function worstLiq() {
  if (!S || !S.positions.length) return null;
  let best = null;
  for (const k of SYM_KEYS) {
    const lq = liqOf(k);
    if (!lq) continue;
    const sp = liqSpacePct(k, lq);
    if (!best || sp < best.sp) best = { sym: k, lq, sp };
  }
  return best;
}

/* 离强平标尺：满格 = 5% 价格空间，越短越危险 */
const LIQ_FULL_SPACE = 5;

function renderLiq() {
  const bar = $('liqBar');
  if (!bar) return;
  const valEl = $('liqVal'), subEl = $('liqSub'), tagEl = $('liqTag'), ptrEl = $('liqPtr');
  const w = worstLiq();
  if (!w) {
    // 有持仓但完全对冲：价格单独走不会触发强平，跟空仓区分开
    const hedged = !!(S && S.positions.length);
    bar.classList.add('idle');
    bar.classList.remove('bad');
    valEl.textContent = '—';
    valEl.style.color = '';
    subEl.textContent = hedged ? '多空对冲' : '';
    tagEl.textContent = hedged ? '免强平' : '空仓';
    tagEl.className = 'lb-tag' + (hedged ? ' ok' : '');
    ptrEl.className = 'lb-ptr';
    return;
  }
  bar.classList.remove('idle');
  const bad = w.sp < 0.35, warn = w.sp >= 0.35 && w.sp < 1.2;
  ptrEl.style.left = (Math.min(1, w.sp / LIQ_FULL_SPACE) * 100).toFixed(1) + '%';
  ptrEl.className = 'lb-ptr' + (bad ? ' bad' : (warn ? ' warn' : ''));
  valEl.textContent = w.sp < 0.01 ? '不足 0.01%' : w.sp.toFixed(2) + '%';
  valEl.style.color = '';
  subEl.textContent = SYMBOLS[w.sym].short + ' · 还差 ' + Math.round(w.lq.pts) + ' 点';
  tagEl.className = 'lb-tag' + (bad ? ' bad' : (warn ? ' warn' : ' ok'));
  tagEl.textContent = bad ? '危险' : (warn ? '偏紧' : '安全');
  bar.classList.toggle('bad', bad);
}

function renderRegime() {
  if (!S) return;
  const el = $('regime');
  const span = el.querySelector('span');
  el.className = 'regime';
  if (S.shock) {
    el.classList.add('wild');
    span.textContent = '新闻冲击 · ' + SYMBOLS[S.shock.sym].cn;
    return;
  }
  if (S.regime.type === 'trend') {
    el.classList.add(S.regime.dir > 0 ? 'up' : 'down');
    span.textContent = S.regime.dir > 0
      ? '趋势上行 · ' + SYMBOLS[S.regime.sym].cn
      : '趋势下行 · ' + SYMBOLS[S.regime.sym].cn;
  } else {
    span.textContent = '区间震荡 · 低波动';
  }
}

function renderTabs() {
  const wrap = $('symbolTabs');
  wrap.innerHTML = '';
  SYM_KEYS.forEach(k => {
    const s = SYMBOLS[k];
    const b = document.createElement('button');
    b.className = 'stab' + (k === S.symbol ? ' on' : '');
    b.title = s.cn + '　' + s.read + '　' + s.hint;
    b.innerHTML = '<b>' + s.cn + '</b><em>' + s.code + '</em>';
    b.onclick = () => {
      S.symbol = k;
      renderTabs();
      renderHUD();
    };
    wrap.appendChild(b);
  });
}

function renderSymIntro() {
  const s = SYMBOLS[S.symbol];
  $('siCn').textContent = s.cn;
  $('siRead').textContent = s.read;
  $('siDir').innerHTML =
    '<b class="up">买入 = 押' + (s.baseCur === 'XAU' ? '金价' : s.base + '涨') + ' ▲</b>' +
    '<i>/</i>' +
    '<b class="down">卖出 = 押' + (s.baseCur === 'XAU' ? '金价' : s.base + '跌') + ' ▼</b>';
  $('symIntro').className = 'sym-intro' + (S.symbol === 'USDJPY' ? ' reverse' : '');
}

function renderLevers() {
  const wrap = $('levGroup');
  wrap.innerHTML = '';
  [1, 5, 10, 20, 50, 100, 200, 500].filter(v => v <= S.maxLev).forEach(v => {
    const b = document.createElement('button');
    b.className = 'lev' + (v === S.lev ? ' on' : '');
    b.textContent = '×' + v;
    b.title = '同样的保证金,撬动 ' + v + ' 倍名义仓位';
    b.onclick = () => {
      const prev = S.lev;
      S.lev = v;
      renderLevers();
      renderHUD();
      // 立刻告诉玩家:杠杆动了,仓位和每点盈亏一起动
      if (prev !== v && S.marginIn > 0) {
        const r = v / prev;
        const lots = orderLots();
        const mul = r >= 1
          ? '×' + (r >= 10 ? r.toFixed(0) : r.toFixed(1))
          : '÷' + (1 / r).toFixed(1);
        toast('×' + prev + ' → ×' + v + ' · 仓位 ' + mul + ' · ' + lots.toFixed(2) +
          ' 手,每点 ' + money(SYMBOLS[S.symbol].pointVal * lots, 2), r > 1 ? 'warn' : 'ok');
      }
    };
    wrap.appendChild(b);
  });
}

/* ---------- 部分平仓:手数选择面板 ---------- */
let closePopEl = null;
let closePopFor = null;

function closeClosePop() {
  if (closePopEl) { closePopEl.remove(); closePopEl = null; }
  closePopFor = null;
}

function openClosePop(btn) {
  if (!S) return;
  const id = Number(btn.dataset.id);
  const p = S.positions.find(x => x.id === id);
  if (!p) return;

  // 只剩一手以下就别问了,直接全平
  if (p.lots <= 0.11) { closeClosePop(); closePosition(id); return; }
  // 再点同一个按钮 = 收起
  if (closePopFor === id && closePopEl) { closeClosePop(); return; }

  closeClosePop();
  closePopFor = id;

  // 候选档位跟着仓位大小走:小仓给零点几,大仓给整数手
  const half = Math.round(p.lots / 2 * 100) / 100;
  const steps = p.lots > 3 ? [1, 2, 5, 10]
              : p.lots > 1 ? [1, 2, 0.5]
              : [0.1, 0.2, 0.5];
  const cands = steps
    .filter(v => v < p.lots - 0.01)
    .slice(0, 2)
    .map(v => ({ q: v, label: v.toFixed(2) + ' 手' }));
  if (half >= 0.01 && half < p.lots - 0.01 && !cands.some(c => Math.abs(c.q - half) < 0.011)) {
    cands.push({ q: half, label: '一半 ' + half.toFixed(2) });
  }
  cands.push({ q: p.lots, label: '全部 ' + p.lots.toFixed(2), all: true });

  const el = document.createElement('div');
  el.className = 'close-pop';
  el.innerHTML =
    '<div class="cp-head">平掉多少手 <b>剩 ' + p.lots.toFixed(2) + ' 手</b></div>' +
    '<div class="cp-opts">' +
    cands.map(c => '<button class="' + (c.all ? 'all' : '') + '" data-q="' + c.q + '">' +
      c.label + '</button>').join('') +
    '</div>';
  document.body.appendChild(el);
  closePopEl = el;

  // 贴着按钮定位,并夹紧在视口内
  const r = btn.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  let left = Math.max(8, Math.min(r.right - w, vw - w - 8));
  let top = r.bottom + 6;
  if (top + h > vh - 8) top = r.top - h - 6;
  top = Math.max(8, Math.min(top, vh - h - 8));
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  void el.offsetWidth;   // 强制重排,让过渡从起始位置开始
  el.classList.add('show');

  el.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-q]');
    if (!b) return;
    const q = Number(b.dataset.q);
    closeClosePop();
    closePosition(id, false, q);
  });
}

/* ---------- 一键全部平仓(两段确认) ---------- */
let closeAllTimer = null;

function disarmCloseAll() {
  const btn = $('btnCloseAll');
  if (!btn) return;
  btn.dataset.armed = '0';
  btn.classList.remove('armed');
  btn.textContent = '全部平仓';
}

function doCloseAll() {
  const ids = S.positions.map(p => p.id);
  if (!ids.length) return;
  const before = S.balance;
  pnlBatch = { sum: 0, n: 0, sym: '' };
  for (const id of ids) {
    if (!S || S.phase !== 'live') break;
    if (!S.positions.some(p => p.id === id)) continue;
    closePosition(id, true);
  }
  const batch = pnlBatch;
  pnlBatch = null;
  const total = S.balance - before;
  if (!S || S.phase !== 'live') return;
  toast('已平掉全部 ' + ids.length + ' 笔持仓 · ' + signed(total), total >= 0 ? 'ok' : 'warn');
  pushNews('平仓', '一键平掉全部 ' + ids.length + ' 笔持仓 · ' + signed(total),
    total >= 0 ? 'buy' : 'sell');
  if (batch.n) {
    flashPnl(batch.sum, {
      tag: '全部平仓',
      sub: batch.n + ' 笔持仓 · 占账户 ' + pnlPct(batch.sum)
    });
  }
}

function onCloseAllClick() {
  const btn = $('btnCloseAll');
  if (!S || !S.positions.length) return;
  if (btn.dataset.armed === '1') {
    clearTimeout(closeAllTimer);
    disarmCloseAll();
    doCloseAll();
    return;
  }
  btn.dataset.armed = '1';
  btn.classList.add('armed');
  btn.textContent = '确认全平?';
  closeAllTimer = setTimeout(disarmCloseAll, 2800);
}

function posRowHtml(p) {
  const s = SYMBOLS[p.sym];
  const pnl = p.pnl || 0;
  const color = pnl >= 0 ? 'var(--up)' : 'var(--down)';
  const canSplit = p.lots > 0.11;
  const lq = liqOf(p.sym);
  let liqHtml = '';
  if (lq) {
    const sp = liqSpacePct(p.sym, lq);
    const cls = sp < 0.35 ? ' bad' : (sp < 1.2 ? ' warn' : '');
    liqHtml = '<div class="pos-liq' + cls + '">距强平 <b>' + Math.round(lq.pts) +
      '</b> 点 · ' + lq.price.toFixed(s.digits) + '</div>';
  } else if (netPerPointOf(p.sym) === 0) {
    liqHtml = '<div class="pos-liq">多空对冲 · 不触发强平</div>';
  }
  return '<div class="pos" data-id="' + p.id + '">' +
    '<span class="pos-tag ' + (p.dir > 0 ? 'long' : 'short') + '">' +
    (p.dir > 0 ? '多' : '空') + '</span>' +
    '<div class="pos-mid">' +
    '<div class="r1">' + s.cn + ' <em class="lots">' +
    (p.partials ? '剩 ' : '') + p.lots.toFixed(2) + ' 手</em></div>' +
    '<div class="r2">@' + p.entry.toFixed(s.digits) + ' · ×' + p.lev +
    ' · 现价 ' + s.px.toFixed(s.digits) + '</div>' +
    liqHtml +
    (p.realized ? '<div class="r3">已落袋 ' + signed(p.realized) + '</div>' : '') +
    '</div>' +
    '<div class="pos-right">' +
    '<div class="pos-pl" style="color:' + color + '">' + signed(pnl) + '</div>' +
    '<button class="pos-close' + (canSplit ? ' split' : '') + '" data-id="' + p.id +
    '" data-lots="' + p.lots + '">' + (canSplit ? '平仓 ▾' : '平仓') + '</button>' +
    '</div></div>';
}

function renderPositions() {
  const list = $('posList');
  $('posCount').textContent = S.positions.length;
  const allBtn = $('btnCloseAll');
  if (allBtn) allBtn.style.display = S.positions.length ? '' : 'none';

  if (!S.positions.length) {
    closeClosePop();
    list._posSig = '';
    list.innerHTML = '<div class="pos-empty">暂无持仓<br><span style="color:#56657a">新闻预告出现时,是你唯一的机会窗口</span></div>';
    return;
  }
  // 持仓结构变了(开/平仓),关掉可能残留的手数面板,并整块重建(新行入场动画只播一次)
  if (closePopFor && !S.positions.some(p => p.id === closePopFor)) closeClosePop();
  const sig = S.positions.map(p => p.id).join(',');
  if (list._posSig !== sig) {
    list._posSig = sig;
    list.innerHTML = S.positions.map(posRowHtml).join('');
    return;
  }
  // 结构没变:原地只更新会变的那几个数字,不再整行重播 slidein(避免「整个在闪」)
  S.positions.forEach(p => {
    const row = list.querySelector('.pos[data-id="' + p.id + '"]');
    if (!row) return;
    const s = SYMBOLS[p.sym];
    const pnl = p.pnl || 0;
    const plEl = row.querySelector('.pos-pl');
    if (plEl) {
      plEl.style.color = pnl >= 0 ? 'var(--up)' : 'var(--down)';
      rollDigits(plEl, signed(pnl));
    }
    const r2 = row.querySelector('.r2');
    if (r2) r2.textContent = '@' + p.entry.toFixed(s.digits) + ' · ×' + p.lev + ' · 现价 ' + s.px.toFixed(s.digits);
    const r3 = row.querySelector('.r3');
    if (r3) r3.textContent = '已落袋 ' + signed(p.realized);
    const liq = row.querySelector('.pos-liq');
    if (liq) {
      const lq = liqOf(p.sym);
      if (lq) {
        const sp = liqSpacePct(p.sym, lq);
        const cls = sp < 0.35 ? ' bad' : (sp < 1.2 ? ' warn' : '');
        liq.className = 'pos-liq' + cls;
        liq.innerHTML = '距强平 <b>' + Math.round(lq.pts) + '</b> 点 · ' + lq.price.toFixed(s.digits);
      } else if (netPerPointOf(p.sym) === 0) {
        liq.className = 'pos-liq';
        liq.textContent = '多空对冲 · 不触发强平';
      }
    }
  });
}

function renderNews() {
  if (!S.newsDirty) return;
  S.newsDirty = false;
  const list = $('newsList');
  list.innerHTML = S.news.map(n => {
    const cls = n.kind === 'alert' ? 'alert' : (n.kind === 'shock' ? 'shock' : (n.kind === 'fake' ? 'fake' : ''));
    return '<div class="news-item ' + cls + '">' +
      '<div class="news-time">' + n.time + '</div>' +
      '<div style="min-width:0">' +
      '<div class="news-text">' + n.text + '</div>' +
      (n.meta ? '<div class="news-meta">' + n.meta + '</div>' : '') +
      '</div></div>';
  }).join('');
}

function renderBanner() {
  const b = $('banner');
  if (!S.pending) return;
  const p = S.pending;
  b.classList.add('show');
  $('bannerTag').textContent = '快讯预警';
  $('bannerSym').textContent = SYMBOLS[p.sym].cn;
  const srcEl = $('bannerSrc');
  srcEl.textContent = p.src;
  // 传闻类来源用暗金色标出来 —— 这是玩家唯一能提前判断的线索
  srcEl.className = 'banner-src' + (SOURCES[p.src] >= 0.3 ? ' rumor' : '');
  $('bannerCd').textContent = (p.left * tickMs / 1000).toFixed(1) + 's';
  $('bannerText').textContent = p.text + (p.reveal
    ? (p.fake ? '  →  情报:该消息不实,实际方向相反' : '  →  确认方向:' + (p.dir > 0 ? '上行 ▲' : '下行 ▼'))
    : '');
  $('bannerBar').style.transform = 'scaleX(' + (p.left / p.total) + ')';

  $('btnInsider').disabled = S.insider <= 0 || p.reveal;
  $('btnInsider').textContent = p.reveal ? '方向已确认' : (S.insider > 0 ? '使用内幕消息 (' + S.insider + ')' : '无可用情报');
}

function useInsider() {
  if (!S.pending || S.insider <= 0 || S.pending.reveal) return;
  S.insider--;
  S.stats.insiderUsed++;
  S.pending.reveal = true;
  if (S.pending.fake) {
    pushNews('内幕', '情报:这条消息的来源不可靠,预计会被证伪,' +
      SYMBOLS[S.pending.sym].cn + ' 实际将' + (S.pending.dir > 0 ? '上行' : '下行') + '。', 'alert', '来源保密');
  } else {
    pushNews('内幕', '情报确认:' + SYMBOLS[S.pending.sym].cn + ' 将' +
      (S.pending.dir > 0 ? '上行' : '下行') + ',请自行把握。', 'alert', '来源保密');
  }
  renderBanner();
  toast('情报已解锁', 'ok');
}

/* ============================================================
   图表
   ============================================================ */
function fitCanvas() {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.floor(r.width * dpr));
  canvas.height = Math.max(1, Math.floor(r.height * dpr));
  cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawChart() {
  if (!S || !cctx) return;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  const ctx = cctx;
  ctx.clearRect(0, 0, W, H);

  const s = SYMBOLS[S.symbol];
  const padR = 64, padT = 14, padB = 20, padL = 6;
  const cw = W - padL - padR;
  const ch = H - padT - padB;
  const data = s.candles.slice(-64);
  if (!data.length) return;

  let hi = -Infinity, lo = Infinity;
  data.forEach(d => { if (d.h > hi) hi = d.h; if (d.l < lo) lo = d.l; });
  const range = hi - lo || s.point * 10;
  hi += range * 0.1; lo -= range * 0.1;

  const yOf = p => padT + (hi - p) / (hi - lo) * ch;

  // 网格
  ctx.strokeStyle = '#131c29';
  ctx.lineWidth = 1;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const gridN = 5;
  for (let i = 0; i <= gridN; i++) {
    const y = padT + ch / gridN * i;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + cw, y);
    ctx.stroke();
    const val = hi - (hi - lo) / gridN * i;
    ctx.fillStyle = '#3f4d60';
    ctx.fillText(val.toFixed(s.digits), padL + cw + 8, y);
  }

  // 蜡烛
  const step = cw / data.length;
  const bw = Math.max(1.2, step * 0.62);

  data.forEach((d, i) => {
    const x = padL + step * i + step / 2;
    const up = d.c >= d.o;
    const col = up ? '#ff4d63' : '#25d68c';
    ctx.strokeStyle = col;
    ctx.fillStyle = col;

    ctx.beginPath();
    ctx.moveTo(Math.round(x) + .5, yOf(d.h));
    ctx.lineTo(Math.round(x) + .5, yOf(d.l));
    ctx.lineWidth = 1;
    ctx.stroke();

    const yo = yOf(d.o), yc = yOf(d.c);
    const top = Math.min(yo, yc);
    const hgt = Math.max(1.2, Math.abs(yc - yo));
    ctx.fillRect(x - bw / 2, top, bw, hgt);
  });

  // 持仓入场线(仅当落在可视区间内时才绘制)
  S.positions.forEach(p => {
    if (p.sym !== S.symbol) return;
    if (p.entry < lo || p.entry > hi) return;
    const y = yOf(p.entry);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = p.dir > 0 ? 'rgba(77,156,255,.75)' : 'rgba(242,181,68,.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + cw, y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = p.dir > 0 ? 'rgba(77,156,255,.9)' : 'rgba(242,181,68,.9)';
    ctx.font = '8px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText((p.dir > 0 ? 'L ' : 'S ') + p.lots.toFixed(2), padL + 2, y - 7);
  });

  // 强平线：把「净值只剩 25% 保证金」翻译成一个具体价位
  const lq = liqOf(S.symbol);
  if (lq && lq.pts > 0 && isFinite(lq.price)) {
    const yNow = yOf(s.px);
    const yL = yOf(lq.price);
    const inView = lq.price >= lo && lq.price <= hi;
    ctx.textBaseline = 'middle';

    if (inView) {
      // 现价 → 强平价 之间就是你的呼吸空间
      const g = ctx.createLinearGradient(0, yNow, 0, yL);
      g.addColorStop(0, 'rgba(255,95,69,0)');
      g.addColorStop(1, 'rgba(255,95,69,.15)');
      ctx.fillStyle = g;
      ctx.fillRect(padL, Math.min(yNow, yL), cw, Math.abs(yL - yNow));

      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(255,95,69,.95)';
      ctx.lineWidth = 1.3;
      ctx.shadowColor = 'rgba(255,95,69,.5)';
      ctx.shadowBlur = 5;
      ctx.beginPath();
      ctx.moveTo(padL, yL);
      ctx.lineTo(padL + cw, yL);
      ctx.stroke();
      ctx.restore();

      const txt = '强平 ' + lq.price.toFixed(s.digits) +
        ' · 还差 ' + Math.round(lq.pts) + ' 点';
      ctx.font = '10px ui-monospace, monospace';
      ctx.textAlign = 'left';
      const tw2 = ctx.measureText(txt).width + 10;
      const ty = yL + (yL < yNow ? 11 : -11);
      ctx.fillStyle = 'rgba(255,95,69,.17)';
      ctx.fillRect(padL + 2, ty - 7.5, tw2, 15);
      ctx.fillStyle = '#ff6a4d';
      ctx.fillText(txt, padL + 7, ty);
    } else {
      // 视野外：只在边缘提示方向与距离
      const below = lq.price < lo;
      const txt = (below ? '▼ 强平 ' : '▲ 强平 ') + lq.price.toFixed(s.digits) +
        ' · 还差 ' + Math.round(lq.pts) + ' 点';
      ctx.font = '9.5px ui-monospace, monospace';
      ctx.textAlign = 'left';
      const tw2 = ctx.measureText(txt).width + 10;
      const ty = below ? padT + ch - 9 : padT + 9;
      ctx.fillStyle = 'rgba(255,95,69,.1)';
      ctx.fillRect(padL + 2, ty - 7, tw2, 14);
      ctx.fillStyle = 'rgba(255,95,69,.82)';
      ctx.fillText(txt, padL + 7, ty);
    }
  }

  // 当前价线
  const yc = yOf(s.px);
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(226,233,244,.28)';
  ctx.beginPath();
  ctx.moveTo(padL, yc);
  ctx.lineTo(padL + cw, yc);
  ctx.stroke();
  ctx.restore();

  const label = s.px.toFixed(s.digits);
  ctx.font = '10px ui-monospace, monospace';
  const tw = ctx.measureText(label).width + 12;
  const lastUp = s.candles[s.candles.length - 1].c >= s.candles[s.candles.length - 1].o;
  ctx.fillStyle = lastUp ? '#ff4d63' : '#25d68c';
  ctx.fillRect(padL + cw + 2, yc - 8, tw, 16);
  ctx.fillStyle = '#0a0f18';
  ctx.textAlign = 'left';
  ctx.fillText(label, padL + cw + 8, yc);

  // 价格空间被压到极薄时，在图顶压一条红色警示
  if (lq && lq.pts > 0) {
    const space = liqSpacePct(S.symbol, lq);
    if (space < 0.35) {
      const txt = '距离强制平仓 ' + Math.round(lq.pts) + ' 点 · ' +
        (space < 0.01 ? '<0.01' : space.toFixed(2)) + '%';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      const bw2 = ctx.measureText(txt).width + 22;
      const bx = padL + cw / 2 - bw2 / 2, by = padT + 5, bh = 21;
      ctx.fillStyle = 'rgba(255,74,52,.94)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw2, bh, 5);
      else ctx.rect(bx, by, bw2, bh);
      ctx.fill();
      ctx.fillStyle = '#1a0709';
      ctx.textAlign = 'center';
      ctx.fillText(txt, padL + cw / 2, by + bh / 2 + .5);
      ctx.textAlign = 'left';
    }
  }
}

/* ============================================================
   剧情
   ============================================================ */
const STORY_DEFS = [
  {
    id: 'first_win',
    kicker: '第一笔 · 入门',
    title: '屏幕亮着,你没开灯',
    cond: () => S.stats.wins === 1,
    body: [
      '平仓那一刻,数字跳了一下,变成盈利的红。',
      '不算多,但它是从空气里长出来的钱——从别人的判断、别人的恐慌、别人的贪婪里。你朝九晚五赚的每一块钱都有来处,这一笔没有。',
      '<i>右下角,Lily 的头像闪了一下。</i>"看到你的第一笔了。恭喜。刚入行的人通常都会在这儿犯一个错误——觉得自己懂了。"'
    ],
    reward: () => { S.insider += 1; }
  },
  {
    id: 'first_loss',
    kicker: '第一笔 · 学费',
    title: '你盯着那条曲线看了很久',
    cond: () => S.stats.losses === 1,
    body: [
      '平仓之后,图表还在走。它没有表情,也不会因为你亏了而停一下。',
      '你开始复盘:如果早三秒平,如果仓位小一半,如果刚才那条新闻你根本没看见。',
      '<i>但市场不接受"如果"。</i>它只接受成交价。'
    ]
  },
  {
    id: 'big_win',
    kicker: '单笔 · 超额收益',
    title: '你在半小时里赚到了一年的工资',
    cond: () => S.stats.bestWin >= S.capital * 0.18,
    body: [
      '手指悬在平仓键上,抖了一下。',
      '这种感觉很危险。不是钱危险——是你开始觉得自己懂了。',
      '<i>Lily 发来一句:</i>"赢钱的时候人最蠢。你现在看到的不是行情,是镜子。"'
    ],
    reward: () => { S.insider += 1; }
  },
  {
    id: 'streak3',
    kicker: '连续盈利 ×3',
    title: '你开始在群里说话',
    cond: () => S.stats.streakWin >= 3,
    body: [
      '三次全对。你开始用"仓位结构""流动性扫单"这样的词,语气自然地像用了很多年。',
      '有人私信问你要单子。有人叫你老师。',
      '<i>而市场正在另一边,安静地攒着一次谁也没预料到的行情。</i>'
    ],
    reward: () => { S.insider += 1; }
  },
  {
    id: 'big_loss',
    kicker: '单笔 · 重大回撤',
    title: '手机在桌上震了一下',
    cond: () => S.stats.worstLoss <= -S.capital * 0.18,
    body: [
      '是房东。你把它翻过去,屏幕朝下。',
      '账户里少掉的那个数字,够交三个月房租。而它消失只用了四十秒——你甚至没有听见声音。',
      '<i>你想起开户时看到的那行小字:杠杆放大收益,也放大你所有的错误。</i>'
    ]
  },
  {
    id: 'margin_warn',
    kicker: '风险提示',
    title: '追加保证金通知',
    cond: () => S.positions.length > 0 && S.usedMargin > 0 && S.equity < S.usedMargin * 1.9,
    body: [
      '系统发来一封标准格式的邮件,用词礼貌得让人想吐。',
      '<i>"尊敬的客户,您的账户保证金比例已接近预警线,请及时追加资金或减少持仓。"</i>',
      '你还有一点空间。问题是,你打算用它来降风险,还是再赌一次?'
    ]
  },
  {
    id: 'rescue',
    kicker: '来自 Lily 的消息',
    title: '"先别死。"',
    cond: () => S.equity < S.capital * 0.32 && !S.rescueUsed && S.stats.trades >= 3,
    body: [
      '账户曲线像一把倒过来的刀。你正准备关掉页面。',
      '<i>"我看了你的单子。"</i>Lily 说,<i>"不是让你翻本。是让你还有资格坐在这张桌子上。"</i>',
      '一笔钱转进了你的账户。不多,刚好够你重新呼吸。'
    ],
    reward: () => {
      S.rescueUsed = true;
      const add = S.capital * 0.25;
      S.balance += add;
      recalc();
      toast('Lily 注资 ' + money(add), 'ok');
    }
  },
  {
    id: 'double',
    kicker: '净值翻倍',
    title: '有人想见你',
    cond: () => S.equity >= S.capital * 2,
    body: [
      '你盯着那个数字看了很久,确认它不是幻觉。',
      '两个小时前它还只是你输入的一个试探性的数字,现在它变成了某种证据——证明你能从没有形状的东西里,取出钱来。',
      '<i>Lily 发来一段语音,背景很吵:</i>"老板想见你。他说他不常看新人的账户。"'
    ],
    reward: () => { S.insider += 2; }
  },

  /* ---------- 行为类:关于你怎么下注 ---------- */
  {
    id: 'heavy_lots',
    kicker: '重仓 · 生理反应',
    title: '你现在能听见自己的心跳',
    tone: 'bad',
    cond: () => S.stats.maxLots >= 3,
    body: [
      '三手,一百倍杠杆。名义头寸是你账户的几十倍——你其实没有在"买卖",你是在用别人的钱押一个方向。',
      '价格每动一个点,你的呼吸就换一次节奏。你忽然理解为什么这行干久了的人都说要练心:不是因为境界高,是因为心脏受不了。',
      '<i>Lily 说过一句话:</i>"仓位大到让你睡不着的时候,你就不是在交易了,你是在祈祷。"'
    ]
  },
  {
    id: 'revenge',
    kicker: '行为 · 报复性交易',
    title: '同一根 K 线,你按了第三次',
    cond: () => S.stats.revenge >= 2,
    body: [
      '止损刚被打掉,你几乎立刻就按了反方向。理由很充分:它明显过头了,这里不该破。',
      '但你没注意到,你已经不看新闻了,也不看结构了。你只是在跟一根蜡烛较劲——而那根蜡烛根本不知道你存在。',
      '<i>同一个位置反复进出两次以上,通常不是策略,是情绪。</i>'
    ],
    choices: [
      { label: '把手从键盘上拿开', run: () => { S.insider += 2; }, toast: '你起身接了杯水,回来时行情已经走远了' },
      { label: '再来一次', run: () => {
        const before = S.lev;
        S.lev = Math.min(S.maxLev, S.lev * 2);
        if (S.lev !== before) { renderLevers(); renderHUD(); }
      }, toast: '你把杠杆推高了,理由是"这次不一样"——同样的保证金,仓位翻了一倍' }
    ]
  },
  {
    id: 'hold_long',
    kicker: '持仓 · 扛单',
    title: '这笔单子已经开了八分钟',
    cond: () => S.positions.some(p => S.tickCount - p.openTick >= 480),
    body: [
      '入场理由早就失效了。新闻过去了,趋势换了方向,连当初那条让你下单的快讯,现在读起来都不太站得住。',
      '你还在等回本。等的不是行情,是一个能让你体面地承认自己错了的价格。',
      '<i>市场没有义务提供这个价格。</i>'
    ]
  },
  {
    id: 'news_junkie',
    kicker: '行为 · 条件反射',
    title: '你开始等那声提示音',
    cond: () => S.stats.newsOpen >= 4,
    body: [
      '第四次在快讯弹出后两秒内下单。这一次你甚至没读完标题,只扫到了"低于预期"四个字。',
      '这已经不算判断了,是反射。铃声一响,你的手比脑子快半秒——而在杠杆市场里,半秒钟足够决定一笔单子的死活。',
      '<i>你不是在交易新闻,你是在被新闻交易。</i>'
    ]
  },
  {
    id: 'gold',
    kicker: '品种 · XAU/USD',
    title: '黄金不跟你讲道理',
    cond: () => S.stats.goldTrades >= 1,
    body: [
      '你把图表切到黄金,第一眼就发现它和外汇不是同一种动物。',
      '它没有央行,没有利差,没有能算出来的"公允价值"。它只有恐惧——有人怕通胀,有人怕战争,有人只是怕手里的钱在贬值。所有这些恐惧叠在一起,就是你屏幕上那根跳动的线。',
      '<i>你忽然理解为什么老一辈喜欢它:它至少是块金属。</i>'
    ]
  },
  {
    id: 'lever500',
    kicker: '杠杆 · 五百倍',
    title: '你按下了那个数字',
    tone: 'bad',
    cond: () => !!S.flags.used500,
    body: [
      '系统沉默地接受了。五百倍意味着价格反向走 0.2%,你的保证金就归零。',
      '0.2% 在外汇里不算行情,那叫呼吸。你刚才做的不是加杠杆,是把生死决定权交给了振幅。',
      '<i>你不是变勇敢了,你只是把赔率交给了运气。</i>'
    ]
  },

  /* ---------- 亏损与回吐 ---------- */
  {
    id: 'streak_loss3',
    kicker: '连续亏损 ×3',
    title: '第三次止损之后',
    cond: () => S.stats.streakLoss >= 3,
    body: [
      '你开始怀疑每一个信号。之前觉得清晰的结构,现在看全是陷阱;之前觉得可靠的逻辑,现在听着像自己在骗自己。',
      '更麻烦的是,你开始想"反正已经这样了"。这句话在赌场门口和在交易终端前的发音,是完全一样的。',
      '<i>三连亏之后最该做的事,是关掉屏幕。而你正准备加仓。</i>'
    ]
  },
  {
    id: 'giveback',
    kicker: '净值 · 浮盈回吐',
    title: '它都还回去了',
    tone: 'bad',
    cond: () => S.stats.peak >= S.capital * 1.55 && S.equity <= S.capital * 1.12,
    body: [
      '账户最高的时候,你看过一个数字。现在那个数字不见了,像从来没存在过。',
      '你没做过任何一笔明显的蠢交易——你只是没在最该走的时候走。',
      '<i>这就是这个市场最温柔的死法:不是一刀,是一点点地还。</i>'
    ]
  },
  {
    id: 'half',
    kicker: '净值 · 腰斩',
    title: '一半',
    tone: 'bad',
    cond: () => S.equity <= S.capital * 0.55 && S.equity > S.capital * 0.14,
    body: [
      '没有警报,没有电话。只是一个数字,从五位数变成四位数,然后又少了一点。',
      '入场时你算过最坏情况:亏光。当时觉得那是个可以接受的假设——因为你不相信它会发生。',
      '<i>所有爆仓的人,都是这么想的。</i>'
    ]
  },
  {
    id: 'forced_survive',
    kicker: '风险事件 · 幸存',
    title: '被抬出去一次',
    cond: () => S.stats.forced >= 1 && S.equity > S.capital * 0.5,
    body: [
      '强平那一刻其实很安静——没有提示音,没有红字,只是持仓列表突然空了。',
      '你愣了十几秒才反应过来:不是平了,是被平了。',
      '<i>现在你还坐在桌前,账户还活着。这不是本事,是运气给了你第二次机会。</i>'
    ]
  },

  /* ---------- 时间与状态 ---------- */
  {
    id: 'noon',
    kicker: '时间 · 12:00',
    title: '你忘了吃饭',
    cond: () => S.simTime >= 12 * 3600,
    body: [
      '楼下有人在收废品,声音很规律。窗外太阳很好。',
      '你已经坐了两个多小时,期间没喝一口水。屏幕上那个数字涨涨跌跌,和你身体里发生的事情毫无关系。',
      '<i>你忽然想不起来今天是星期几。</i>'
    ]
  },
  {
    id: 'afternoon',
    kicker: '时间 · 15:00',
    title: '盘面开始变薄',
    cond: () => S.simTime >= 15 * 3600,
    body: [
      '欧洲盘还没真正开起来,美国的钱在睡觉。这个时段的行情最像水:量小,盘子薄,一笔大单就能把价格顶出去很远,然后又慢慢滑回来。',
      '你注意到自己已经不再读新闻标题了,只看价格的形状。这算进步,也算麻木,你分不清是哪种。',
      '<i>屏幕角落的时间跳了一下。你已经在这儿坐了很久,久到想不起来上一次站起来是什么时候。</i>'
    ]
  },
  {
    id: 'idle',
    kicker: '空仓 · 观察者',
    title: '你在看,但没在做',
    cond: () => S.stats.flatSince >= 900 && S.stats.trades >= 1,
    body: [
      '你已经空仓一段时间了。没有持仓的时候,行情显得格外清晰——每一条支撑都完美,每一次回踩都标准。',
      '这是错觉。清晰感来自你不用承担后果。',
      '<i>真正的判断力,是手上有单子、心里有恐惧的时候,还能看清东西。</i>'
    ]
  },
  {
    id: 'trades20',
    kicker: '交易 · 第二十笔',
    title: '你不再数第几笔了',
    cond: () => S.stats.trades >= 20,
    body: [
      '最初那几笔,你记得每一笔的入场价、理由,以及当时手指的温度。',
      '现在你只记得总盈亏。数字变大了,故事变小了。',
      '<i>你正在变成一个"交易员"——这个词的准确含义是:你开始对疼痛脱敏。</i>'
    ]
  },

  /* ---------- 分支剧情 ---------- */
  {
    id: 'lily_call',
    kicker: '来自 Lily 的电话',
    title: '"你今晚有空吗?"',
    cond: () => S.equity >= S.capital * 1.35 && S.stats.trades >= 5 && !S.flags.lilyCalled,
    body: [
      '电话那头很吵,像在某个饭局上。她走开了一段距离,声音才清楚起来。',
      '<i>"老板那边有个位置。不用你出钱,用他的账户,按比例分成。"</i>她停了一秒,<i>"但我得提醒你——用别人的钱交易,亏的时候你赔的不只是钱。"</i>',
      '你没立刻回答。窗外有辆车按了两下喇叭,很快就远了。'
    ],
    choices: [
      {
        label: '答应她', run: () => { S.flags.lilyCalled = true; const add = S.capital * 0.15; S.balance += add; recalc(); },
        toast: '一笔外部资金进入账户 +15% 本金'
      },
      {
        label: '先不接', run: () => { S.flags.lilyCalled = true; S.insider += 2; },
        toast: '你说"再等等",换来了两条情报'
      }
    ]
  },
  {
    id: 'flush',
    kicker: '接近终点',
    title: '离带走只差三成',
    cond: () => S.equity >= S.capital * 2.5,
    body: [
      '按规则,净值到本金三倍就可以结账走人。现在还差三成。',
      '三成,在这个杠杆下可能只需要一条新闻;也可能只需要一条方向相反的新闻。',
      '<i>键盘上,平仓和加仓只隔了两个键的距离。</i>'
    ],
    choices: [
      {
        label: '全部平掉,先落袋', run: () => { S.positions.slice().forEach(p => closePosition(p.id)); },
        toast: '仓位已清空'
      },
      { label: '再等等', run: null, toast: '你把手从平仓键上移开了' }
    ]
  },
  {
    id: 'insider_win',
    kicker: '情报 · 命中',
    title: '情报是对的,这让你更危险',
    cond: () => S.stats.insiderUsed >= 1 && S.stats.insiderWin >= 1,
    body: [
      '方向准了,钱进来了。你本该高兴,但心里有个很小的声音在提醒:这次不是你看懂了,是有人告诉了你。',
      '而你已经把"有人告诉我"当成常态。下一回没人告诉你的时候,你还会等——等到价格已经走完。',
      '<i>最坏的不是亏钱,是养成一种赚了钱却不可复制的习惯。</i>'
    ],
    reward: () => { S.insider += 1; }
  },
  {
    id: 'fooled',
    kicker: '假消息 · 被耍',
    title: '那条消息是假的',
    tone: 'bad',
    cond: () => S.stats.fakeLoss >= 1,
    body: [
      '价格先按标题走了一段,你顺势进场,甚至已经开始算赚多少。然后它毫无预兆地掉头,把你整笔单子吞了回去。',
      '几分钟后,快讯里多出一行小字:该报道已撤回,消息源无法证实。没有道歉,没有赔偿,只有你的止损价。',
      '<i>假消息从来不是为了让你相信,是为了让你在最快的那一秒动手。</i>'
    ]
  },
  {
    id: 'rumor_reader',
    kicker: '假消息 · 识破',
    title: '你看了来源那一栏',
    cond: () => S.stats.fakeWin >= 1,
    body: [
      '下单前你多看了一眼来源:未具名消息人士。于是你把仓位减半,方向反着做。',
      '几秒后价格掉头,你没欢呼,只是确认了一件事——在这个市场里,信息的出处比信息本身更值钱。',
      '<i>从今天起,你看快讯的顺序变了:先看谁说的,再看说了什么。</i>'
    ],
    reward: () => { S.insider += 1; }
  },
  {
    id: 'half_close',
    kicker: '操作 · 分批平仓',
    title: '你只平掉了一半',
    cond: () => S.stats.partials >= 1,
    body: [
      '你没有一次全平。平掉一半,是因为你已经怕了;留一半,是因为你还想让它再跑一会儿。',
      '这两个念头从来没分开过。所谓仓位管理,不过是把它们同时承认下来。',
      '<i>剩下的那一半,现在归市场管了。</i>'
    ]
  },
  {
    id: 'ran_away',
    kicker: '操作 · 全平',
    title: '你按了那个按钮',
    cond: () => S.stats.partials >= 2 && S.stats.trades >= 2,
    body: [
      '这一局你已经拆过好几次仓了。先落一半,再落一半,最后剩一点点,像退潮时留下的水洼。',
      '真正难的不是平仓这个动作,是承认自己已经赚够了。',
      '<i>大部分人的利润,都是在"再等一下"里还回去的。</i>'
    ]
  }
];

const STORY_MAP = {};
STORY_DEFS.forEach(d => STORY_MAP[d.id] = d);

function checkStories() {
  if (!S || S.storyOpen || S.storyQueue.length) return;
  for (const d of STORY_DEFS) {
    if (S.stories.has(d.id)) continue;
    let ok = false;
    try { ok = d.cond(); } catch (e) { ok = false; }
    if (ok) {
      S.stories.add(d.id);
      S.storyQueue.push(d.id);
    }
  }
  pumpStory();
}

function pumpStory() {
  if (!S || S.storyOpen || !S.storyQueue.length) return;
  const id = S.storyQueue.shift();
  const d = STORY_MAP[id];
  if (!d) return;
  S.storyOpen = true;

  if (d.reward) d.reward();

  const card = $('storyCard');
  const bad = d.tone === 'bad' || d.id === 'big_loss' || d.id === 'first_loss' || d.id === 'margin_warn';
  card.className = 'story-card' + (bad ? ' bad' : '');
  card.classList.remove('show');
  void card.offsetWidth;   // 强制重排,让每段剧情的入场动画都重新播放
  card.classList.add('show');
  $('storyKicker').textContent = d.kicker;
  $('storyTitle').textContent = d.title;
  $('storyBody').innerHTML = d.body.map(p => '<p>' + p + '</p>').join('');

  if (d.choices && d.choices.length) {
    $('storyFoot').innerHTML = d.choices.map((c, i) =>
      '<button class="sbtn' + (i === 0 ? ' primary' : '') + '" data-i="' + i + '">' + c.label + '</button>'
    ).join('');
    $('storyFoot').querySelectorAll('button').forEach(btn => {
      btn.onclick = () => {
        const c = d.choices[Number(btn.dataset.i)];
        try { if (c && c.run) c.run(); } catch (e) { }
        if (c && c.toast) toast(c.toast, 'ok');
        renderHUD();
        closeStory();
      };
    });
  } else {
    $('storyFoot').innerHTML = '<button class="sbtn primary" id="storyOk">继续交易</button>';
    $('storyOk').onclick = closeStory;
  }
  $('storyLayer').classList.add('show');
}

function closeStory() {
  $('storyLayer').classList.remove('show');
  S.storyOpen = false;
  renderHUD();
  setTimeout(() => {
    pumpStory();
    checkEnd();
    flushPnlPending();     // 剧情刚关掉,把那笔没来得及闪的盈亏补上
  }, 320);
}

/* ============================================================
   新手引导
   ============================================================ */
const GUIDE_KEY = 'fx_guide_v1';

const GUIDE_STEPS = [
  {
    sels: ['.stats'],
    title: '① 账户 · 只看四个数字',
    body: [
      '<b>净值</b>是账户真实价值,已经算进手上持仓的浮动盈亏;<b>可用</b>是还能拿去开新仓的钱;<b>保证金</b>是已经押出去的部分。',
      '净值到入场资金的 <b>3 倍</b>你就赢了,跌破 <b>12%</b> 直接被请出场。中间没有人拦你。'
    ]
  },
  {
    sels: ['.chart-head', '.sym-intro'],
    title: '② 品种 · 这一串字母怎么读',
    body: [
      '<b>EUR/USD</b> 读作「欧元对美元」,意思是 1 欧元值多少美元。<b>斜杠前面那个,才是你在赌的东西</b>。',
      '所以<b>买入 = 押欧元涨</b>(同时等于押美元跌),卖出 = 押欧元跌。下面那条说明带会实时告诉你现在这个品种在赌什么。',
      '<i>有个例外:</i>USD/JPY 是美元写在前,数字变大表示<b>美元变强</b>,和欧美相反。看到金色「美元在前」标签就别搞反。',
      'XAU/USD 不是货币,是黄金,波动大约是外汇的两倍。'
    ]
  },
  {
    sels: ['.chart-body'],
    title: '③ 核心机制 · 新闻先行,价格后动',
    body: [
      '每隔 20~40 秒,这块区域会弹出一条<b>快讯预告</b>(橙色横幅,带倒计时条)。标题本身就暗示方向:「CPI 低于预期」→ 该货币走弱。',
      '约 <b>6~13 秒后</b>价格才真正开始冲击,波动率放大数倍。这几秒就是你全部的决策时间。',
      '<i>但不是每条都可信:</i>横幅上标着<b>来源</b>。「官方数据」基本可靠,「未具名消息人士」「社交媒体传闻」有五到七成是<b>假消息</b>——先顺着标题走一小段,再突然反向,专骗手快的人。',
      '还有一件事:冲击走完,大部分位移会<b>被还回去</b>,常常一路退到起点附近。追在最后一秒进去的人,正好接在那口回抽上。'
    ]
  },
  {
    sels: ['.order-body'],
    title: '④ 保证金 · 杠杆 · 你会死在哪',
    body: [
      '你决定的是<b>押多少保证金</b>,<b>杠杆</b>决定这笔钱能撬动多大的仓位:×20 撬 20 倍,×500 撬 500 倍。名义仓位 = 保证金 × 杠杆 —— 所以同样的钱、同样的行情,<b>盈亏也差同样的倍数</b>。',
      '调高杠杆不是「赚得更快」,是<b>同样的本金,输赢一起放大</b>:×500 下价格反向 0.2%,你的一半就没了。左侧图上那条<b>橙色虚线</b>就是强平价——价格走到那里,所有持仓被一次性了结。',
      '持仓面板顶上的标尺量的是它离你还有多远:满格 5% 价格空间,掉进左端红区(0.35% 以下,美元货币约 38 点)时,你已经在赌了。'
    ]
  },
  {
    sels: ['.trade-btns'],
    title: '⑤ 下单 · 没有确认弹窗',
    body: [
      '按钮下面那行小字会直接告诉你:<b>买入 = 押欧元涨 / 押英镑涨 / 押金价涨</b>,不会让你猜。',
      '点一下立刻按市价成交,没有二次确认。下单前回头看一眼「每点盈亏」,乘上你认为可能的波动点数,就是这一笔的生死区间。',
      '再看一眼<b>点差成本</b>:你买在卖价、卖在买价,进出各吃一道缝。新闻窗口里点差还会张开到 1.7 倍、滑点另算 —— 它从不写在新闻标题里,但每一笔都在悄悄扣钱。'
    ]
  },
  {
    sels: ['#posList', '.insider-bar'],
    title: '⑥ 持仓 · 可以分批平',
    body: [
      '每条持仓都能单独平仓。按国内习惯:<b>盈利红、亏损绿</b>。',
      '平仓按钮是<b>金色</b>的时候,说明这笔仓可以拆:点开能只平 0.1 手、平一半,或者全部。落袋的盈亏会记在「<b>已落袋</b>」那一行,剩下的继续跟着行情跑。',
      '标题栏的<b>全部平仓</b>要点两下才生效(第一下会变成「确认全平?」),防止手滑。',
      '下面的<b>内幕消息</b>能提前确认真实方向,靠剧情奖励获得。'
    ]
  },
  {
    sels: ['.topright', '.news-head'],
    title: '⑦ 市场状态 · 快讯记录',
    body: [
      '右上角标签显示现在是被哪个品种、朝哪个方向推动,或者干脆在震荡。趋势里顺势拿单,震荡里别追——这是全场唯一的「技术」。',
      '下方是快讯流,你的每一笔成交、平仓、风险事件都会留在上面。',
      '<i>随时可以点右上角的 ? 重看这份指引。</i>'
    ]
  },
  {
    sels: null,
    title: '准备好了',
    body: [
      '净值 <b>3 倍</b>带走,跌破 <b>12%</b> 出局。没有止损线,没有裁判,只有你自己决定什么时候收手。',
      '剧情弹窗出现时行情会暂停,不用担心边看字边被埋。',
      '<i>第一笔建议小一点。真的。</i>'
    ]
  }
];

let guideOn = false;
let guideIdx = 0;

function guideDone() {
  try { return localStorage.getItem(GUIDE_KEY) === '1'; } catch (e) { return false; }
}

function startGuide() {
  if (!S) return;
  guideOn = true;
  guideIdx = 0;
  S.guideOpen = true;
  $('guideLayer').classList.add('show');
  renderGuideStep();
}

function endGuide(finished) {
  guideOn = false;
  $('guideLayer').classList.remove('show');
  if (S) S.guideOpen = false;
  if (finished) {
    try { localStorage.setItem(GUIDE_KEY, '1'); } catch (e) { }
    if (window.Cloud && Cloud.enabled) { try { Cloud.saveSettings(); } catch (err) { } }
    if (S) S.tutorialDone = true;
  }
  renderHUD();
  renderPositions();
  setTimeout(flushPnlPending, 340);
}

function renderGuideStep() {
  const st = GUIDE_STEPS[guideIdx];
  const last = guideIdx === GUIDE_STEPS.length - 1;
  $('gStep').textContent = (guideIdx + 1) + ' / ' + GUIDE_STEPS.length;
  $('gTitle').textContent = st.title;
  $('gBody').innerHTML = st.body.map(p => '<p>' + p + '</p>').join('');
  $('gPrev').disabled = guideIdx === 0;
  $('gNext').textContent = last ? '开始交易' : '下一步';
  $('gClose').style.visibility = last ? 'hidden' : 'visible';

  // 移动端需要先把目标滚动到视野内(桌面端整屏不滚动,不做处理)
  if (st.sels && window.innerWidth <= 900) {
    for (const sel of st.sels) {
      const el = document.querySelector(sel);
      if (el) {
        try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { }
        break;
      }
    }
  }
  requestAnimationFrame(placeGuide);
}

function placeGuide() {
  if (!guideOn) return;
  const st = GUIDE_STEPS[guideIdx];
  const ring = $('gRing'), tip = $('gTip'), dim = $('gDim');

  let box = null;
  if (st.sels) {
    let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
    for (const sel of st.sels) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 && r.height < 2) continue;
      L = Math.min(L, r.left); T = Math.min(T, r.top);
      R = Math.max(R, r.right); B = Math.max(B, r.bottom);
    }
    if (R > L) box = { l: L - 7, t: T - 7, w: R - L + 14, h: B - T + 14 };
  }

  if (box) {
    dim.style.display = 'none';
    ring.style.display = 'block';
    ring.style.left = box.l + 'px';
    ring.style.top = box.t + 'px';
    ring.style.width = box.w + 'px';
    ring.style.height = box.h + 'px';
  } else {
    dim.style.display = 'block';
    ring.style.display = 'none';
  }

  const tw = tip.offsetWidth, th = tip.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  let tx, ty;

  if (box) {
    const below = box.t + box.h + 16;
    const above = box.t - 16 - th;
    if (below + th < vh - 10) ty = below;
    else if (above > 8) ty = above;
    else ty = Math.max(8, Math.min(vh - th - 10, box.t + box.h + 16));
    tx = box.l + box.w / 2 - tw / 2;
    tx = Math.max(13, Math.min(vw - tw - 13, tx));
  } else {
    tx = (vw - tw) / 2;
    ty = (vh - th) / 2;
  }

  if (vw <= 900) {
    // 窄屏:底部整条,不跟随
    ty = Math.max(8, Math.min(vh - th - 12, vh - th - 12));
  }

  tip.style.left = tx + 'px';
  tip.style.top = ty + 'px';
}

function guideNext() {
  if (guideIdx >= GUIDE_STEPS.length - 1) { endGuide(true); return; }
  guideIdx++;
  renderGuideStep();
}

function guidePrev() {
  if (guideIdx === 0) return;
  guideIdx--;
  renderGuideStep();
}

function bindGuide() {
  $('gNext').addEventListener('click', guideNext);
  $('gPrev').addEventListener('click', guidePrev);
  $('gClose').addEventListener('click', () => endGuide(true));
  $('btnHelp').addEventListener('click', () => {
    if (!S) return;
    if (guideOn) { endGuide(false); return; }
    startGuide();
  });
  window.addEventListener('resize', () => { if (guideOn) placeGuide(); });
  document.addEventListener('keydown', e => {
    if (!guideOn) return;
    if (e.key === 'Escape') endGuide(true);
    else if (e.key === 'ArrowRight' || e.key === 'Enter') guideNext();
    else if (e.key === 'ArrowLeft') guidePrev();
  });
}

/* ============================================================
   结局
   ============================================================ */
function checkEnd() {
  if (!S || S.phase !== 'live' || S.storyOpen) return;
  if (S.equity >= S.capital * 3) endGame('win');
  else if (S.equity <= S.capital * 0.12) endGame('bust');
}

/* ============================================================
   战绩档案 —— 每次结算自动存一条，只留在本机 localStorage
   ============================================================ */
const REC_KEY = 'fx_records_v1';
const REC_MAX = 30;
let lastRec = null;          // 本次结算的那条，导出结算单时用

function recLoad() {
  try {
    const a = JSON.parse(localStorage.getItem(REC_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => x && x.id) : [];
  } catch (e) { return []; }
}

function recWrite(list) {
  try { localStorage.setItem(REC_KEY, JSON.stringify(list.slice(0, REC_MAX))); return true; }
  catch (e) { return false; }
}

function recCount() { return recLoad().length; }

/* ---------- 累计盈亏账本 ----------
   战绩档案只留最近 30 条,账本留全部历史(上限 600 局)。
   累计盈亏以账本为准:删掉一条战绩,账本里同一局也同步扣掉,
   这样「档案里看到的」和「累计出来的」永远对得上。 */
const LEDGER_KEY = 'fx_ledger_v1';
const LEDGER_MAX = 600;

function ledLoad() {
  try {
    const a = JSON.parse(localStorage.getItem(LEDGER_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => x && x.id && isFinite(x.pnl)) : [];
  } catch (e) { return []; }
}

function ledWrite(list) {
  try { localStorage.setItem(LEDGER_KEY, JSON.stringify(list.slice(0, LEDGER_MAX))); return true; }
  catch (e) { return false; }
}

function ledRow(rec) {
  return {
    id: rec.id,
    ts: rec.ts,
    win: !!rec.win,
    cap: rec.cap,
    equity: rec.equity,
    pnl: Math.round((rec.equity - rec.cap) * 100) / 100,
    ret: rec.ret,
    trades: rec.trades || 0
  };
}

function ledPush(rec) {
  const l = ledLoad();
  if (l.some(x => x.id === rec.id)) return true;
  l.unshift(ledRow(rec));
  return ledWrite(l);
}

function ledDrop(id) {
  const l = ledLoad();
  const out = l.filter(x => x.id !== id);
  if (out.length === l.length) return false;
  ledWrite(out);
  return true;
}

/* 老版本只有战绩档案、没有账本:第一次打开时把旧记录补进来,累计不从零开始 */
function ledSeed() {
  try {
    if (localStorage.getItem(LEDGER_KEY)) return;
    ledWrite(recLoad().map(ledRow));
  } catch (e) { }
}

/* 累计口径:pnl = 所有局 (最终净值 - 入场资金) 之和
   roi = 累计盈亏 / 累计投入本金 */
function pnlStats() {
  const list = ledLoad();          // 新 → 旧
  let pnl = 0, cap = 0, wins = 0, trades = 0, best = 0, worst = 0;
  let run = 0, peak = 0, dd = 0;
  const curve = [0];
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    pnl += r.pnl;
    cap += r.cap;
    trades += r.trades || 0;
    if (r.pnl > 0) wins++;
    if (r.pnl > best) best = r.pnl;
    if (r.pnl < worst) worst = r.pnl;
    run += r.pnl;
    if (run > peak) peak = run;
    if (peak - run > dd) dd = peak - run;
    curve.push(Math.round(run * 100) / 100);
  }
  return {
    n: list.length,
    pnl: Math.round(pnl * 100) / 100,
    cap: Math.round(cap * 100) / 100,
    roi: cap ? pnl / cap * 100 : 0,
    wins, trades, best, worst,
    dd: Math.round(dd * 100) / 100,
    curve
  };
}

/* 评价等级:按收益率主轴,叠加强平惩罚与高胜率加成,给出 S~E 综合评级 */
function computeGrade(rec) {
  const ret = rec.ret || 0;
  const trades = rec.trades || 0;
  const wr = trades ? (rec.wins || 0) / trades * 100 : 0;
  const forced = rec.forced || 0;
  let score = ret;
  if (forced > 0) score -= forced * 12;          // 每次被强平显著扣分
  if (trades >= 3 && wr >= 60) score += 8;       // 交易够多且胜率高,加成
  let g, label;
  if (score >= 200) { g = 'SS'; label = '交易之神'; }
  else if (score >= 120) { g = 'S'; label = '顶级操盘手'; }
  else if (score >= 60) { g = 'A'; label = '稳健盈利者'; }
  else if (score >= 20) { g = 'B'; label = '小有斩获'; }
  else if (score >= 0) { g = 'C'; label = '保本过关'; }
  else if (score >= -40) { g = 'D'; label = '小幅亏损'; }
  else { g = 'E'; label = '重创离场'; }
  return { grade: g, label: label };
}

const GRADE_ORDER = ['E', 'D', 'C', 'B', 'A', 'S', 'SS'];
function gradeOrder(g) { const i = GRADE_ORDER.indexOf(g); return i < 0 ? -1 : i; }
/** 从历史战绩里取出最高评级（按收益/胜率/强平综合计算）。返回 {grade,label} 或 null。 */
function bestGrade() {
  const list = recLoad();
  let best = null, bestI = -1;
  for (const r of list) {
    const cg = computeGrade(r);
    const gi = gradeOrder(cg.grade);
    if (gi > bestI) { bestI = gi; best = cg; }
  }
  return best;
}

function buildRecord(win) {
  const ret = (S.equity - S.capital) / S.capital * 100;
  const rec = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    ts: Date.now(),
    win: !!win,
    cap: Math.round(S.capital * 100) / 100,
    equity: Math.round(S.equity * 100) / 100,
    ret: Math.round(ret * 100) / 100,
    trades: S.stats.trades,
    wins: S.stats.wins,
    bestWin: Math.round(S.stats.bestWin * 100) / 100,
    maxDD: Math.round(S.stats.maxDD * 1000) / 10,
    cost: Math.round(S.stats.cost * 100) / 100,
    forced: S.stats.forced,
    lev: S.maxLev,
    ms: tickMs || 400
  };
  rec.grade = computeGrade(rec).grade;
  return rec;
}

const two = n => (n < 10 ? '0' : '') + n;
function recDate(ts, withYear) {
  const d = new Date(ts);
  const md = two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
  return withYear ? d.getFullYear() + '-' + md : md;
}
function recStamp() {
  const d = new Date();
  return '' + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes());
}
const recPace = ms => (ms >= 500 ? '舒缓' : ms <= 300 ? '紧凑' : '标准');
const recWinRate = r => (r.trades ? Math.round(r.wins / r.trades * 100) : 0);

/* 结算时调一次：写进档案，并记下这次是第几条 */
function saveResult(win) {
  const rec = buildRecord(win);
  lastRec = rec;
  const list = recLoad();
  list.unshift(rec);
  const ok = recWrite(list);
  const lk = ledPush(rec);
  // 云端同步：结算成功后把这一条战绩与账本追加到云端（保留本地全量逻辑，仅增量同步）
  if (window.Cloud && Cloud.enabled) {
    try { Cloud.syncRecords([rec]); Cloud.syncLedger([ledRow(rec)]); } catch (e) { /* 云端失败不影响结算 */ }
  }
  refreshHistBadge();
  return ok && lk;
}

function refreshHistBadge() {
  const s = pnlStats();
  const el = $('lobbyHistCount');
  if (el) el.textContent = s.n ? s.n + ' 局' : '0 条';
  const p = $('lobbyHistPnl');
  if (p) {
    p.textContent = s.n ? signed(s.pnl, 0) : '';
    p.className = 'lh-pnl' + (s.n ? (s.pnl >= 0 ? ' up' : ' down') : '');
  }
  // 历史最佳评级：大厅常驻展示，让玩家一眼看到自己的最高成就
  const bg = bestGrade();
  const bgEl = $('lobbyBestGrade');
  if (bgEl) {
    if (bg) {
      bgEl.textContent = bg.grade;
      bgEl.className = 'lobby-best-grade hr-g-' + bg.grade;
      const lb = $('lobbyBestLabel');
      if (lb) lb.textContent = bg.label;
    } else {
      bgEl.textContent = '—';
      bgEl.className = 'lobby-best-grade';
      const lb = $('lobbyBestLabel');
      if (lb) lb.textContent = '完成一局解锁';
    }
  }
}

/* ---------- 主动存档（进行中的一局） ---------- */
const SAVE_KEY = 'fx_save_v1';
const SAVE_VER = 1;

/* 把当前局面拍成一份纯数据快照:S 本身都是可序列化的,
   只有 stories 是 Set,转成数组即可;行情在 SYMBOLS 里,单独存一份 */
function snapState() {
  const sym = {};
  for (const k of SYM_KEYS) {
    const s = SYMBOLS[k];
    sym[k] = { px: s.px, open: s.open, candles: s.candles };
  }
  const st = {};
  for (const k in S) st[k] = S[k];
  st.stories = [...S.stories];
  return { v: SAVE_VER, at: Date.now(), ms: tickMs, sym, S: st };
}

function saveProgress() {
  if (!S || S.phase !== 'live') return false;
  try {
    const snap = snapState();
    localStorage.setItem(SAVE_KEY, JSON.stringify(snap));
    if (window.Cloud && Cloud.enabled) Cloud.syncSave(snap);
    return true;
  } catch (e) { return false; }
}

function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || d.v !== SAVE_VER || !d.S || !d.sym) return null;
    if (d.S.phase !== 'live') return null;
    return d;
  } catch (e) { return null; }
}

function clearSave() {
  try { localStorage.removeItem(SAVE_KEY); } catch (e) { }
  if (window.Cloud && Cloud.enabled) { try { Cloud.clearCloudSave(); } catch (e) { } }
}

function fmtSaveTime(ts) {
  const d = new Date(ts);
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/* 大厅入口:有存档才出现 */
function renderResumeRow() {
  const row = $('resumeRow'), sub = $('resumeSub');
  if (!row || !sub) return;
  const d = loadSave();
  if (!d) { row.style.display = 'none'; return; }
  const st = d.S;
  const hold = st.positions ? st.positions.length : 0;
  sub.textContent = fmtSaveTime(d.at) + ' · 净值 ' + money(st.equity) +
    ' · ' + (hold ? hold + ' 笔持仓' : '空仓') + ' · ×' + st.maxLev;
  row.style.display = 'flex';
}

/* 读档:不走 startGame,免得行情被重新 seed */
function resumeGame(d) {
  for (const k of SYM_KEYS) {
    const q = d.sym[k], s = SYMBOLS[k];
    if (q && Array.isArray(q.candles) && q.candles.length) {
      s.candles = q.candles;
      s.px = q.px;
      s.open = q.open;
    } else {
      seedSymbol(k);
    }
  }

  S = d.S;
  S.stories = new Set(Array.isArray(d.S.stories) ? d.S.stories : []);
  S.phase = 'live';
  S.storyOpen = false;
  S.guideOpen = false;
  S.newsDirty = true;
  tickMs = d.ms || 400;

  $('lobby').classList.remove('show');
  $('resultLayer').classList.remove('show');
  $('storyLayer').classList.remove('show');
  $('guideLayer').classList.remove('show');
  $('banner').classList.remove('show');
  $('bgmPanel').classList.remove('show');

  renderTabs();
  renderLevers();
  syncLotInputs();
  renderHUD();
  renderPositions();
  renderNews();
  renderBanner();
  renderRegime();
  startLoop();

  toast('已读取存档 · 净值 ' + money(S.equity) + ' · 行情从上次的位置继续', 'ok');
}

/* 返回首页：把当前这局封存，退回大厅，下次从「继续上次进度」接着打 */
function quitToLobby() {
  if (!S || S.phase !== 'live') { toast('还没有进行中的交易', 'warn'); return; }
  if (S.storyOpen || S.guideOpen) { toast('先把弹窗关掉,再走', 'warn'); return; }
  const eq = money(S.equity);
  const hold = S.positions.length;
  if (!saveProgress()) {
    toast('浏览器不允许写入本地存储,这一局没能存下来', 'warn');
    return;
  }
  S.phase = 'paused';       // 行情就此冻结（存档里记的仍是 live）
  pnlPending = null;
  $('lobby').classList.add('show');
  renderResumeRow();
  toast('这一局已存好 · 净值 ' + eq +
    (hold ? ' · ' + hold + ' 笔持仓' : ' · 空仓') + ' · 下次接着打', 'ok');
}

/* ---------- 二次确认 ----------
   存档与离场都不可逆（存档会覆盖上一份），点一下就走太容易手滑，
   所以两个顶栏按钮都先弹一张确认卡：确认前行情冻结，不会「一边看弹窗一边被打爆」。 */
let cfOn = false;
let cfDone = null;

function openConfirm(o) {
  cfOn = true;
  cfDone = o.onOk || null;
  $('cfTitle').textContent = o.title;
  $('cfDesc').textContent = o.desc || '';
  $('cfYes').textContent = o.okText || '确定';
  $('confirmLayer').classList.add('show');
  if (S) S.confirmOpen = true;
  // 默认焦点落在「取消」上：回车不会误触发存档
  setTimeout(() => { const b = $('cfNo'); if (b) b.focus(); }, 40);
}

function closeConfirm() {
  cfOn = false;
  cfDone = null;
  $('confirmLayer').classList.remove('show');
  if (S) S.confirmOpen = false;
}

/* 只存档，人不离场 */
function saveStay() {
  if (!S || S.phase !== 'live') return;
  const ok = saveProgress();
  const btn = $('btnSave');
  if (btn) {
    btn.classList.remove('done', 'fail');
    btn.classList.add(ok ? 'done' : 'fail');
    setTimeout(() => btn.classList.remove('done', 'fail'), 1200);
  }
  if (ok) {
    const hold = S.positions.length;
    toast('进度已保存 · 净值 ' + money(S.equity) +
      (hold ? ' · ' + hold + ' 笔持仓' : ' · 空仓'), 'ok');
  } else {
    toast('浏览器不允许写入本地存储,这次没存上', 'warn');
  }
}

function bindSave() {
  const btnSave = $('btnSave');
  if (btnSave) btnSave.addEventListener('click', () => {
    if (!S || S.phase !== 'live') { toast('还没有进行中的交易', 'warn'); return; }
    if (S.storyOpen || S.guideOpen) { toast('先把弹窗关掉,再保存', 'warn'); return; }
    openConfirm({
      title: '保存当前进度？',
      desc: '存到这台浏览器里，存完继续这一局，行情不会停。下次在大厅点「继续上次进度」也能从这一刻接着打。',
      okText: '保存',
      onOk: saveStay
    });
  });

  const btnHome = $('btnHome');
  if (btnHome) btnHome.addEventListener('click', () => {
    if (!S || S.phase !== 'live') { toast('还没有进行中的交易', 'warn'); return; }
    if (S.storyOpen || S.guideOpen) { toast('先把弹窗关掉,再走', 'warn'); return; }
    openConfirm({
      title: '返回首页？',
      desc: '这一局会封存并冻结行情（持仓、保证金、交易统计都保留），回到大厅。想接着打就点大厅里的「继续上次进度」。',
      okText: '存档并返回',
      onOk: quitToLobby
    });
  });

  $('cfNo').addEventListener('click', closeConfirm);
  $('cfYes').addEventListener('click', () => {
    const fn = cfDone;
    closeConfirm();
    if (fn) fn();
  });
  $('confirmLayer').addEventListener('click', e => {
    if (e.target.id === 'confirmLayer') closeConfirm();   // 点遮罩取消
  });
  // Esc 取消：用捕获阶段，避免同时触发音乐面板等其他 Esc 逻辑
  document.addEventListener('keydown', e => {
    if (!cfOn) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      e.stopPropagation();
      closeConfirm();
    }
  }, true);

  document.addEventListener('keydown', e => {
    if (e.key !== 's' && e.key !== 'S') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (!S || S.phase !== 'live' || S.storyOpen || S.guideOpen || cfOn) return;
    e.preventDefault();
    // S 是快捷键：直接快存，不弹确认，人也不离场
    saveStay();
  });

  const go = $('btnResume');
  if (go) go.addEventListener('click', () => {
    const d = loadSave();
    if (!d) { toast('存档已不存在', 'warn'); renderResumeRow(); return; }
    $('lobby').classList.remove('show');
    resumeGame(d);
  });

  // 删除也要两下,和清空战绩保持同一套手感
  const drop = $('btnResumeDrop');
  if (drop) {
    let armedAt = 0;
    drop.addEventListener('click', () => {
      const now = Date.now();
      if (now - armedAt > 3200) {
        armedAt = now;
        drop.classList.add('arming');
        drop.textContent = '确认';
        setTimeout(() => {
          if (Date.now() - armedAt >= 3100) {
            drop.classList.remove('arming');
            drop.textContent = '×';
          }
        }, 3300);
        return;
      }
      clearSave();
      armedAt = 0;
      drop.classList.remove('arming');
      drop.textContent = '×';
      renderResumeRow();
      toast('存档已删除', 'ok');
    });
  }
}

/* ---------- 下载 ---------- */
function downloadFile(name, text, mime) {
  try {
    const blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
    return true;
  } catch (e) { return false; }
}

function pad(s, n) {
  s = String(s);
  let len = 0;
  for (const ch of s) len += ch.charCodeAt(0) > 255 ? 2 : 1;
  return s + ' '.repeat(Math.max(1, n - len));
}

function resultSheet(r) {
  const L = [];
  L.push('F/X PROTOCOL · 交易结算单');
  L.push('='.repeat(40));
  const W = 14;
  L.push(pad('时间', W) + recDate(r.ts, true));
  L.push(pad('结局', W) + (r.win ? '主动退场 · 净值达标' : '强制清算 · 净值不足'));
  L.push(pad('入场资金', W) + money(r.cap));
  L.push(pad('最终净值', W) + money(r.equity));
  L.push(pad('收益率', W) + (r.ret >= 0 ? '+' : '') + r.ret.toFixed(2) + '%');
  L.push('');
  L.push(pad('交易笔数', W) + r.trades);
  L.push(pad('胜率', W) + recWinRate(r) + '%');
  L.push(pad('最大单笔盈利', W) + money(r.bestWin));
  L.push(pad('最大回撤', W) + r.maxDD.toFixed(1) + '%');
  L.push(pad('被强平', W) + r.forced + ' 次');
  L.push('');
  L.push(pad('点差+滑点', W) + money(r.cost));
  L.push(pad('单笔均成本', W) + (r.trades ? money(r.cost / r.trades) : '—'));
  L.push('');
  L.push(pad('交易权限', W) + '杠杆上限 ×' + r.lev);
  L.push(pad('行情节奏', W) + recPace(r.ms));
  L.push('='.repeat(40));
  L.push('所有价格、新闻、机构与剧情均为模拟生成。');
  L.push('本结算单不构成任何投资建议。');
  return L.join('\n');
}

function exportResult() {
  const r = lastRec || (S && S.phase === 'over' ? buildRecord(S.equity >= S.capital * 3) : null);
  if (!r) { toast('还没有可导出的结算', 'warn'); return; }
  const ok = downloadFile('fx-result-' + recStamp() + '.txt', resultSheet(r), 'text/plain');
  toast(ok ? '结算单已导出' : '浏览器拦截了下载', ok ? 'ok' : 'warn');
}

function exportAllRecords() {
  const list = recLoad();
  if (!list.length) { toast('战绩档案还是空的', 'warn'); return; }
  const st = pnlStats();
  const head = ['时间', '结局', '入场资金', '最终净值', '收益率%', '交易笔数', '胜率%',
    '最大单笔盈利', '最大回撤%', '点差+滑点', '被强平', '杠杆上限', '行情节奏', '累计盈亏USD'];
  const rows = list.map(r => [
    recDate(r.ts, true), r.win ? '主动退场' : '强制清算', r.cap, r.equity, r.ret.toFixed(2),
    r.trades, recWinRate(r), r.bestWin, r.maxDD.toFixed(1), r.cost, r.forced, r.lev, recPace(r.ms), ''
  ]);
  rows.push(['合计 ' + st.n + ' 局', '', st.cap, '', st.roi.toFixed(2), st.trades,
    st.n ? Math.round(st.wins / st.n * 100) : 0, '', '', '', '', '', '', st.pnl.toFixed(2)]);
  const csv = '\ufeff' + [head, ...rows].map(a => a.join(',')).join('\r\n');
  const ok = downloadFile('fx-records-' + recStamp() + '.csv', csv, 'text/csv');
  toast(ok ? '已导出 ' + list.length + ' 条战绩 · 累计 ' + signed(st.pnl, 0) : '浏览器拦截了下载',
    ok ? 'ok' : 'warn');
}

/* ---------- 战绩面板 ---------- */
function renderHistory() {
  const box = $('histList');
  if (!box) return;
  const list = recLoad();
  const st = pnlStats();
  renderPnlTotal(st);
  const cnt = $('histCount');
  if (cnt) {
    cnt.textContent = !list.length
      ? '还没有战绩 · 每次结算会自动存一条'
      : (list.length < REC_MAX
        ? '累计 ' + st.n + ' 局 · 只在这台设备，不会上传'
        : '累计 ' + st.n + ' 局 · 明细保留最近 ' + list.length + ' 条');
  }
  box.textContent = '';
  if (!list.length) {
    const em = document.createElement('div');
    em.className = 'hist-empty';
    em.textContent = '打一局，结算结果就会出现在这里。';
    box.appendChild(em);
    return;
  }
  list.forEach(r => {
    const row = document.createElement('div');
    row.className = 'hist-row';

    const top = document.createElement('div');
    top.className = 'hr-top';
    const date = document.createElement('span');
    date.className = 'hr-date';
    date.textContent = recDate(r.ts, false);
    const badge = document.createElement('em');
    badge.className = 'hr-badge ' + (r.win ? 'win' : 'lose');
    badge.textContent = r.win ? '主动退场' : '强制清算';
    const ret = document.createElement('b');
    ret.className = 'hr-ret ' + (r.ret >= 0 ? 'up' : 'down');
    ret.textContent = (r.ret >= 0 ? '+' : '') + r.ret.toFixed(2) + '%';
    const grade = document.createElement('i');
    grade.className = 'hr-grade hr-g-' + (r.grade || 'C');
    grade.textContent = r.grade || 'C';
    top.append(date, badge, ret, grade);

    const bot = document.createElement('div');
    bot.className = 'hr-bot';
    const eq = document.createElement('span');
    eq.textContent = money(r.equity);
    const meta = document.createElement('span');
    meta.textContent = r.trades + ' 笔 · 胜率 ' + recWinRate(r) + '% · ×' + r.lev;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'hr-del';
    del.dataset.del = r.id;
    del.title = '删除这条战绩';
    del.textContent = '×';
    bot.append(eq, meta, del);

    row.append(top, bot);
    box.appendChild(row);
  });
}

/* ---------- 累计盈亏面板 ---------- */
function renderPnlTotal(st) {
  const s = st || pnlStats();
  const box = $('histTotal');
  if (!box) return;
  box.classList.toggle('up', s.n > 0 && s.pnl > 0);
  box.classList.toggle('down', s.n > 0 && s.pnl < 0);

  const v = $('htPnl');
  if (v) {
    v.textContent = s.n ? signed(s.pnl) : '—';
    v.className = 'ht-v' + (s.n && s.pnl ? (s.pnl > 0 ? ' up' : ' down') : '');
  }
  const roi = $('htRoi');
  if (roi) {
    roi.textContent = s.n ? 'ROI ' + (s.roi >= 0 ? '+' : '') + s.roi.toFixed(1) + '%' : '';
    roi.className = 'ht-roi' + (s.n ? (s.roi >= 0 ? ' up' : ' down') : '');
  }
  const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
  const setC = (id, txt, cls) => {
    const el = $(id);
    if (!el) return;
    el.textContent = txt;
    el.className = cls;
  };
  set('htN', s.n ? s.n : '—');
  set('htWin', s.n ? Math.round(s.wins / s.n * 100) + '%' : '—');
  setC('htBest', s.n ? signed(s.best, 0) : '—', s.n && s.best > 0 ? 'up' : '');
  setC('htWorst', s.n ? signed(s.worst, 0) : '—', s.n && s.worst < 0 ? 'down' : '');
  set('htDD', s.n ? '-' + money(s.dd, 0) : '—');

  drawSpark(s.curve);
}

/* 累计曲线:从 0 开始,每个点是一局的累计盈亏 */
function drawSpark(curve) {
  const cv = $('htSpark');
  if (!cv) return;
  const w = Math.round(cv.clientWidth || cv.parentNode.clientWidth || 300);
  const h = Math.round(cv.clientHeight || 40);
  if (!w) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.height = h + 'px';

  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);

  const draw = curve && curve.length > 1 ? curve : [0, 0];
  const padT = 4, padB = 4;
  let mn = Math.min.apply(null, draw), mx = Math.max.apply(null, draw);
  mn = Math.min(mn, 0); mx = Math.max(mx, 0);
  if (mx - mn < 1e-6) { mx = 1; mn = -1; }
  const rng = mx - mn;
  const yOf = v => h - padB - (v - mn) / rng * (h - padT - padB);
  const xOf = i => i / (draw.length - 1) * w;
  const y0 = yOf(0);

  // 0 轴
  c.beginPath();
  c.setLineDash([2, 3]);
  c.strokeStyle = 'rgba(255,255,255,.13)';
  c.lineWidth = 1;
  c.moveTo(0, y0 + .5);
  c.lineTo(w, y0 + .5);
  c.stroke();
  c.setLineDash([]);

  const last = draw[draw.length - 1];
  const up = last >= 0;
  const col = up ? '#ff4d63' : '#25d68c';
  const fillTop = up ? 'rgba(255,77,99,.24)' : 'rgba(37,214,140,.24)';
  const fillBot = up ? 'rgba(255,77,99,0)' : 'rgba(37,214,140,0)';

  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, fillTop);
  g.addColorStop(1, fillBot);
  c.beginPath();
  c.moveTo(0, y0);
  draw.forEach((v, i) => c.lineTo(xOf(i), yOf(v)));
  c.lineTo(w, y0);
  c.closePath();
  c.fillStyle = g;
  c.fill();

  c.beginPath();
  draw.forEach((v, i) => (i ? c.lineTo(xOf(i), yOf(v)) : c.moveTo(xOf(i), yOf(v))));
  c.strokeStyle = col;
  c.lineWidth = 1.6;
  c.lineJoin = 'round';
  c.stroke();

  c.beginPath();
  c.arc(xOf(draw.length - 1), yOf(last), 2.3, 0, Math.PI * 2);
  c.fillStyle = col;
  c.fill();
}

function histOpen(on) {
  const el = $('histLayer');
  if (!el) return;
  const want = on === undefined ? !el.classList.contains('show') : !!on;
  const was = el.classList.contains('show');
  el.classList.toggle('show', want);
  if (!want) return;
  renderHistory();
  // 面板刚从隐藏切到可见时,canvas 宽度可能还没算出来,再补画一次
  if (!was) requestAnimationFrame(() => drawSpark(pnlStats().curve));
}

function bindHistory() {
  refreshHistBadge();

  const open = $('btnOpenHist');
  if (open) open.addEventListener('click', () => histOpen(true));
  const lob = $('btnLobbyHist');
  if (lob) lob.addEventListener('click', () => histOpen(true));
  const close = $('btnHistClose');
  if (close) close.addEventListener('click', () => histOpen(false));
  const layer = $('histLayer');
  if (layer) layer.addEventListener('click', e => { if (e.target === layer) histOpen(false); });

  const exp = $('btnExportResult');
  if (exp) exp.addEventListener('click', exportResult);
  const expAll = $('btnHistExport');
  if (expAll) expAll.addEventListener('click', exportAllRecords);

  const list = $('histList');
  if (list) list.addEventListener('click', e => {
    const del = e.target.closest('.hr-del');
    if (!del) return;
    const id = del.dataset.del;
    recWrite(recLoad().filter(r => r.id !== id));
    ledDrop(id);
    renderHistory();
    refreshHistBadge();
    toast('已删除该条战绩 · 累计盈亏同步扣减', 'ok');
  });

  // 清空要按两次，避免误触
  const clear = $('btnHistClear');
  if (clear) {
    let armed = 0;
    clear.addEventListener('click', () => {
      if (!recLoad().length && !ledLoad().length) { toast('档案已经是空的', 'warn'); return; }
      if (Date.now() - armed > 3200) {
        armed = Date.now();
        clear.textContent = '再点一次·累计一起清';
        clear.classList.add('arming');
        setTimeout(() => {
          clear.textContent = '清空全部';
          clear.classList.remove('arming');
        }, 3200);
        return;
      }
      armed = 0;
      clear.textContent = '清空全部';
      clear.classList.remove('arming');
      recWrite([]);
      ledWrite([]);
      renderHistory();
      refreshHistBadge();
      toast('战绩档案与累计盈亏已清空', 'ok');
    });
  }

  // 面板开着时窗口尺寸变了,累计曲线要按新宽度重画
  let rzT = 0;
  window.addEventListener('resize', () => {
    const el = $('histLayer');
    if (!el || !el.classList.contains('show')) return;
    clearTimeout(rzT);
    rzT = setTimeout(() => drawSpark(pnlStats().curve), 120);
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const el = $('histLayer');
    if (el && el.classList.contains('show')) histOpen(false);
  });
}

function endGame(type) {
  S.phase = 'over';
  pnlPending = null;          // 结算页要来了,别再补闪
  const win = type === 'win';
  const ret = (S.equity - S.capital) / S.capital * 100;
  const winRate = S.stats.trades ? (S.stats.wins / S.stats.trades * 100) : 0;

  $('resKicker').textContent = win ? 'SESSION CLOSED · 主动退场' : 'SESSION CLOSED · 强制清算';
  $('resTitle').textContent = win ? '你把钱带走了' : '你被市场请出去了';
  $('resTitle').style.color = win ? 'var(--gold)' : 'var(--up)';
  $('resSub').textContent = win
    ? '净值达到入场资金的 3 倍 —— 系统自动结算'
    : '净值低于入场资金的 12% —— 系统自动结算';

  // 评价等级:综合收益率 / 胜率 / 强平次数,给出 S~E 评级
  const g = computeGrade({ ret: ret, wins: S.stats.wins, trades: S.stats.trades, forced: S.stats.forced });
  const ge = $('resGrade');
  if (ge) {
    ge.className = 'result-grade show top rg-' + g.grade;
    ge.innerHTML = '<span class="rg-badge">' + g.grade + '</span>' +
      '<div class="rg-meta"><b>' + g.label + '</b><span>综合评级 · ' +
      (ret >= 0 ? '+' : '') + ret.toFixed(1) + '%</span></div>';
  }

  $('resGrid').innerHTML = [
    ['最终净值', money(S.equity)],
    ['收益率', (ret >= 0 ? '+' : '') + ret.toFixed(2) + '%'],
    ['交易笔数', S.stats.trades],
    ['胜率', winRate.toFixed(0) + '%'],
    ['最大单笔盈利', signed(S.stats.bestWin)],
    ['最大回撤', (S.stats.maxDD * 100).toFixed(1) + '%'],
    ['点差 + 滑点', money(S.stats.cost)],
    ['每笔平均成本', S.stats.trades ? money(S.stats.cost / S.stats.trades) : '—'],
    ['被强平', S.stats.forced + ' 次']
  ].map(([k, v]) => '<div><span>' + k + '</span><b>' + v + '</b></div>').join('');

  const cost = S.stats.cost;
  const costLine = cost >= 1
    ? '<br><br>账面上还有一个不会出现在新闻里的数字：<b>' + money(cost) +
      '</b> 的点差与滑点。你下的每一单，进场先亏半个点，出场再亏半个点。' +
      '<br><i>"没有人靠点差赚钱，但所有人都在为它付钱。"</i>'
    : '';

  $('resPara').innerHTML = win
    ? '你在还来得及的时候关掉了屏幕。行情还在继续,新闻还在刷新,那些数字和你已经没有关系了。<br><br>Lily 最后发来一句:<i>"大部分人不缺一次好运气。缺的是在好运气里走出去的力气。"</i>' + costLine
    : '最后一笔强平之后,页面安静下来了。账户里剩下的钱不多,但还够你明天早上买一杯咖啡。<br><br>窗外的城市照常运转。市场不会记得你来过——但它确实拿走了你的一些东西,又不完全是钱。' + costLine;

  // 结算结果自动存一条，再走「再来一次」也不会丢
  if (!S.flags.resultSaved) {
    S.flags.resultSaved = true;
    S.flags.saveOk = saveResult(win);
  }
  // 这一局已经结束,进行中的存档作废
  clearSave();
  renderResumeRow();
  const sv = $('resSaved');
  if (sv) {
    if (S.flags.saveOk) {
      const st = pnlStats();
      sv.innerHTML = '<i>✓</i> 已存档 · 累计 <b class="' +
        (st.pnl >= 0 ? 'up' : 'down') + '">' + signed(st.pnl) + '</b> · ' + st.n + ' 局';
      sv.classList.remove('bad');
    } else {
      sv.innerHTML = '<i>!</i> 浏览器不允许写入本地存储，这条结果没能存下来';
      sv.classList.add('bad');
    }
    sv.classList.add('show');
  }

  // 结算时确保暂停角标已收起(此时行情已停)
  const mp = $('mktPaused');
  if (mp) mp.classList.remove('show');

  $('resultLayer').classList.add('show');
}

/* ============================================================
   Toast
   ============================================================ */
function toast(msg, kind) {
  const wrap = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .3s, transform .3s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    setTimeout(() => el.remove(), 320);
  }, 2200);
}

/* ============================================================
   平仓盈亏 · 砸在屏幕中央
   不是每笔都值得庆祝:单笔要达到本金的 1.2% 才闪,
   5% 以上(或强制平仓)走「大」档,字号和光晕都更狠
   ============================================================ */
const PNL_FX_MIN = 0.02;
const PNL_FX_HUGE = 0.06;
let pnlFxTimer = null;
let pnlBatch = null;        // 强平是多笔一起走的,先攒着,最后只闪一次
let pnlPending = null;      // 剧情 / 引导挡在上面时先记下,等它们退场再补

const pnlPct = v => (Math.abs(v) / Math.max(1, S.capital) * 100).toFixed(1) + '%';

function flashPnl(pnl, meta) {
  if (!S || !isFinite(pnl)) return;
  if (S.phase !== 'live') { pnlPending = null; return; }
  const el = $('pnlFlash');
  if (!el) return;

  const pct = Math.abs(pnl) / Math.max(1, S.capital);
  const info = meta || {};
  if (!info.forced && pct < PNL_FX_MIN) return;

  // 剧情 / 引导 / 开场正盖着:记一下,等它们关掉再砸出来
  if (S.storyOpen || S.guideOpen || IFX.running) {
    pnlPending = { pnl, meta: info };
    return;
  }

  const up = pnl >= 0;
  const huge = !!info.forced || pct >= PNL_FX_HUGE;
  // 不再让整张卡片大幅闪动；改为「数字跳动」：数字位变化处滚动，卡片只做轻微淡入
  el.className = 'pnl-flash show ' + (up ? 'win' : 'loss');
  el.querySelector('.pf-tag').textContent = info.tag || '平仓';
  rollDigits(el.querySelector('.pf-num'), signed(pnl));
  el.querySelector('.pf-sub').textContent = info.sub || '';

  // 重排一次,让卡片淡入动画能重播（数字位的滚动由 .d.roll 关键帧负责）
  const card = el.querySelector('.pf-card');
  card.style.animation = 'none';
  void card.offsetWidth;
  card.style.animation = '';

  clearTimeout(pnlFxTimer);
  pnlFxTimer = setTimeout(() => { el.className = 'pnl-flash'; }, 2050);
}

// 剧情读完 / 引导关掉后,把刚才那笔补上
function flushPnlPending() {
  const p = pnlPending;
  if (!p) return;
  pnlPending = null;
  flashPnl(p.pnl, p.meta);
}

/* ============================================================
   主循环
   ============================================================ */
function tick() {
  if (!S || S.phase !== 'live') return;
  if (S.storyOpen) return;   // 剧情阅读时行情暂停
  if (S.guideOpen) return;   // 新手引导期间同样冻结行情
  if (cfOn) return;          // 存档/返回首页的确认弹窗开着时，行情也停住
  S.tickCount++;
  S.simTime += 10;  // 模拟时钟按 6 倍速走,让「时间类」剧情在一局内能自然触发

  updateRegime();
  updateNews();
  movePrices();
  updateCandles();
  recalc();
  S.stats.flatSince = S.positions.length ? 0 : S.stats.flatSince + 1;

  if (!S.pending && S.tickCount % 4 === 0) renderRegime();
  if (S.shock && S.tickCount % 4 === 0) renderRegime();

  checkMargin();
  checkStories();

  renderHUD();
  renderPositions();
  renderNews();
  renderBanner();

  const f = $('s-float');
  if (S.positions.length) f.style.color = S.float >= 0 ? 'var(--up)' : 'var(--down)';

  checkEnd();
}

let rafId = null;
/* 行情暂停提示:剧情 / 新手引导 / 确认弹窗盖着时,行情其实已冻结,
   这里给图表一个明确的「已暂停」角标,避免玩家误以为市场还在走 */
function updatePauseBadge() {
  const el = $('mktPaused');
  if (!el || !S) return;
  const paused = !!(S.storyOpen || S.guideOpen || cfOn || S.confirmOpen);
  if (el.classList.contains('show') !== paused) el.classList.toggle('show', paused);
}

function raf() {
  if (S && S.phase === 'live') { drawChart(); updatePauseBadge(); }
  rafId = requestAnimationFrame(raf);
}

function startLoop() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(tick, tickMs);
}

/* ============================================================
   交互绑定
   ============================================================ */
let chosenCap = 20000;
let chosenLev = 100;
let chosenMs = 400;

function bindLobby() {
  $('capGrid').addEventListener('click', e => {
    const b = e.target.closest('.cap');
    if (!b) return;
    document.querySelectorAll('.cap').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    const v = b.dataset.cap;
    if (v === 'custom') {
      $('customRow').style.display = 'flex';
      $('customCap').focus();
      chosenCap = 0;
    } else {
      $('customRow').style.display = 'none';
      chosenCap = Number(v);
    }
  });

  $('levelGrid').addEventListener('click', e => {
    const b = e.target.closest('.level');
    if (!b) return;
    document.querySelectorAll('#levelGrid .level').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    chosenLev = Number(b.dataset.max);
  });

  $('speedGrid').addEventListener('click', e => {
    const b = e.target.closest('.level');
    if (!b) return;
    document.querySelectorAll('#speedGrid .level').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    chosenMs = Number(b.dataset.ms);
  });

  $('btnEnter').addEventListener('click', () => {
    let cap = chosenCap;
    if (!cap) {
      cap = Math.floor(Number($('customCap').value));
      if (!cap || cap < 100) {
        toast('请输入至少 $100 的入场资金', 'warn');
        return;
      }
      if (cap > 10000000) cap = 10000000;
    }
    const wantGuide = segGet('guideSeg');
    const hadSave = !!loadSave();   // 手动存下的那局会被新开局顶掉,提前记一笔
    // 开场动画放完(或被跳过)才真正开局
    ifxPlay(() => {
      startGame(cap, chosenLev, chosenMs);
      if (window.Cloud && Cloud.enabled) { try { Cloud.saveSettings(); } catch (e) { } }
      if (hadSave) toast('已开新局 · 上次那份存档作废', 'warn');
      if (wantGuide) setTimeout(startGuide, 520);
    });
  });

  $('btnRestart').addEventListener('click', () => {
    $('resultLayer').classList.remove('show');
    $('lobby').classList.add('show');
    renderResumeRow();
  });
}

function bindTrading() {
  // 投入保证金 —— 杠杆决定它能撬动多大的仓位
  const setMargin = v => {
    const m = Math.round(Number(v));
    if (!isFinite(m) || m <= 0) return;
    const free = Math.max(10, Math.floor(S.equity - S.usedMargin));
    S.marginIn = clamp(m, 10, Math.max(10, free));
  };
  $('lotsRange').addEventListener('input', e => {
    setMargin(e.target.value);
    syncLotInputs();
    renderHUD();
  });
  $('lotsInput').addEventListener('input', e => {
    const raw = Number(String(e.target.value).replace(/[^\d]/g, ''));
    if (!isFinite(raw) || raw <= 0) return;
    setMargin(raw);
    $('lotsLabel').textContent = money(S.marginIn, 0);
    renderHUD();
  });

  $('symIntro').addEventListener('click', () => {
    if (!S) return;
    const sy = SYMBOLS[S.symbol];
    toast(sy.cn + '：' + sy.hint, 'ok');
  });

  $('btnBuy').addEventListener('click', () => openPosition(1));
  $('btnSell').addEventListener('click', () => openPosition(-1));

  $('posList').addEventListener('click', e => {
    const b = e.target.closest('.pos-close');
    if (!b) return;
    openClosePop(b);
  });
  $('posList').addEventListener('scroll', closeClosePop);
  $('btnCloseAll').addEventListener('click', onCloseAllClick);

  // 点空白处收起手数面板
  document.addEventListener('click', e => {
    if (!closePopEl) return;
    if (e.target.closest('.close-pop') || e.target.closest('.pos-close')) return;
    closeClosePop();
  });

  $('btnInsider').addEventListener('click', useInsider);
  $('btnInsiderBar').addEventListener('click', useInsider);

  window.addEventListener('resize', fitCanvas);
}

function syncLotInputs() {
  if (!S) return;
  const free = Math.max(10, Math.floor(S.equity - S.usedMargin));
  const rg = $('lotsRange'), inp = $('lotsInput');
  const v = clamp(Math.round(S.marginIn), 10, free);
  if (rg) {
    rg.max = String(free);
    if (document.activeElement !== rg) rg.value = String(v);
  }
  if (inp && document.activeElement !== inp) inp.value = String(Math.round(S.marginIn));
  $('lotsLabel').textContent = money(S.marginIn, 0);
}

/* ============================================================
   BGM — 曲库 / 切换 / 添加本地音乐
   内置 audio/bgm-1.mp3《青春之火》、audio/bgm-2.mp3《真英雄》
   本地添加的曲子存 IndexedDB，只留在本机，不上传
   ============================================================ */
const BGM_KEY = 'fx_bgm_v1';
const BGM_IDX_KEY = 'fx_bgm_idx_v1';
const BGM_DB = 'fx_bgm_db';
const BGM_STORE = 'tracks';
const BGM_MAX_FILES = 12;                     // 本地曲目上限
const BGM_MAX_BYTES = 30 * 1024 * 1024;       // 单文件 30MB

const BGM_TRACKS = [
  { id: 'b1', src: 'audio/bgm-1.mp3', name: '青春之火' },
  { id: 'b2', src: 'audio/bgm-2.mp3', name: '真英雄' }
];
const BGM = {
  el: null, idx: 0, on: true, vol: 0.55, duck: false,
  fadeTimer: null, watchTimer: null, switchTimer: null, fails: 0, loaded: false
};
// 私有分享链接下静态资源要带 sharecode 才放行，否则音频会 403 静音
const BGM_SHARE = (() => {
  try { return new URLSearchParams(location.search).get('sharecode') || ''; } catch (e) { return ''; }
})();
const bgmSrc = t => t.src + (BGM_SHARE ? '?sharecode=' + encodeURIComponent(BGM_SHARE) : '');
const bgmUrl = t => (t.user ? (t.url || '') : bgmSrc(t));
const bgmTarget = () => (BGM.duck ? BGM.vol * 0.34 : BGM.vol);

/* ---------- 本地曲库存储（IndexedDB，不可用时退回内存） ---------- */
const BGM_MEM = new Map();
let bgmDB = null;

function bgmDBOpen() {
  if (bgmDB) return Promise.resolve(bgmDB);
  return new Promise(resolve => {
    if (!window.indexedDB) return resolve(null);
    let req;
    try { req = indexedDB.open(BGM_DB, 1); } catch (e) { return resolve(null); }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BGM_STORE)) {
        db.createObjectStore(BGM_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => { bgmDB = req.result; resolve(bgmDB); };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

async function bgmStoreGetAll() {
  const db = await bgmDBOpen();
  if (!db) return Array.from(BGM_MEM.values());
  return new Promise(resolve => {
    try {
      const r = db.transaction(BGM_STORE, 'readonly').objectStore(BGM_STORE).getAll();
      r.onsuccess = () => resolve(r.result || []);
      r.onerror = () => resolve([]);
    } catch (e) { resolve([]); }
  });
}

async function bgmStorePut(rec) {
  BGM_MEM.set(rec.id, rec);
  const db = await bgmDBOpen();
  if (!db) return false;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(BGM_STORE, 'readwrite');
      tx.objectStore(BGM_STORE).put(rec);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch (e) { resolve(false); }
  });
}

async function bgmStoreDel(id) {
  BGM_MEM.delete(id);
  const db = await bgmDBOpen();
  if (!db) return;
  try {
    const tx = db.transaction(BGM_STORE, 'readwrite');
    tx.objectStore(BGM_STORE).delete(id);
  } catch (e) {}
}

/* ---------- 索引持久化 ---------- */
function bgmSaveIdx() {
  try { localStorage.setItem(BGM_IDX_KEY, String(BGM.idx)); } catch (e) {}
}
function bgmRestoreIdx() {
  let i = 0;
  try { i = Number(localStorage.getItem(BGM_IDX_KEY)) || 0; } catch (e) {}
  const n = BGM_TRACKS.length;
  BGM.idx = ((i % n) + n) % n;
}

/* ---------- 曲库加载 ---------- */
async function bgmLoadLibrary() {
  if (BGM.loaded) return;
  BGM.loaded = true;
  let rows = [];
  try { rows = await bgmStoreGetAll(); } catch (e) { rows = []; }
  rows.sort((a, b) => (a.at || 0) - (b.at || 0));
  rows.forEach(r => {
    if (!r || !r.blob || !r.id) return;
    if (BGM_TRACKS.some(t => t.id === r.id)) return;
    BGM_TRACKS.push({
      id: r.id, name: r.name || '本地音乐', user: true,
      url: URL.createObjectURL(r.blob)
    });
  });
  bgmRestoreIdx();
  bgmPaint();
  bgmRenderList();
}

/* ---------- 播放器 ---------- */
function bgmInitEl() {
  if (BGM.el) return BGM.el;
  const el = document.createElement('audio');
  el.id = 'bgmAudio';
  el.preload = 'none';
  el.volume = 0;
  el.src = bgmUrl(BGM_TRACKS[BGM.idx]);
  el.addEventListener('ended', () => {
    // 放完歇 0.8 秒再切下一首，别硬切
    clearTimeout(BGM.switchTimer);
    BGM.switchTimer = setTimeout(() => bgmNext(false), 800);
  });
  el.addEventListener('canplay', () => { BGM.fails = 0; });
  el.addEventListener('error', () => {
    clearTimeout(BGM.switchTimer);
    BGM.switchTimer = setTimeout(() => bgmNext(true), 1000);
  });
  document.body.appendChild(el);
  BGM.el = el;
  return el;
}

function bgmFade(target, ms) {
  const el = BGM.el;
  if (!el) return;
  if (BGM.fadeTimer) { clearInterval(BGM.fadeTimer); BGM.fadeTimer = null; }
  const from = el.volume;
  if (Math.abs(from - target) < 0.01) { el.volume = target; return; }
  const steps = Math.max(1, Math.round(ms / 40));
  let i = 0;
  BGM.fadeTimer = setInterval(() => {
    i++;
    el.volume = clamp(from + (target - from) * (i / steps), 0, 1);
    if (i >= steps) { clearInterval(BGM.fadeTimer); BGM.fadeTimer = null; }
  }, 40);
}

// 片头动效：曲名翻一下、按钮推一下
function bgmFlash() {
  const btn = $('btnBgm');
  if (btn) {
    btn.classList.remove('switching');
    void btn.offsetWidth;
    btn.classList.add('switching');
    setTimeout(() => btn.classList.remove('switching'), 700);
  }
  const nx = $('btnBgmNext');
  if (nx) {
    nx.classList.remove('spin');
    void nx.offsetWidth;
    nx.classList.add('spin');
    setTimeout(() => nx.classList.remove('spin'), 560);
  }
}

/* 切到第 i 首；quiet 时不播动效（自动轮播用） */
function bgmPlayAt(i, opts) {
  opts = opts || {};
  const el = bgmInitEl();
  clearTimeout(BGM.switchTimer);
  BGM.fails = 0;
  const n = BGM_TRACKS.length;
  BGM.idx = ((i % n) + n) % n;
  bgmSaveIdx();
  bgmPaint();
  bgmRenderList();
  if (!opts.quiet) bgmFlash();

  const track = BGM_TRACKS[BGM.idx];
  const target = bgmTarget();
  const fadeIn = opts.fade || 760;

  const start = () => {
    const url = bgmUrl(track);
    if (!url) { toast('这首读不出来了，换一首试试', 'warn'); return; }
    el.src = url;
    el.volume = 0;
    if (BGM.on) {
      const p = el.play();
      if (p && p.catch) p.catch(() => {});
      bgmFade(target, fadeIn);
    }
  };

  if (BGM.on && !el.paused && el.currentTime > 0) {
    bgmFade(0, 220);                     // 有声音就先淡出去，避免硬切
    setTimeout(start, 240);
  } else {
    start();
  }
  // 窄屏胶囊里看不到曲名，用一条轻提示补上
  if (!opts.quiet && window.matchMedia('(max-width:900px)').matches) {
    toast('♪ ' + track.name, 'ok');
  }
}

// 自动轮播（放完 / 读不出）
function bgmNext(failed) {
  BGM.fails = failed ? BGM.fails + 1 : 0;
  if (BGM.fails >= BGM_TRACKS.length) {   // 全都读不出来就别死循环
    BGM.fails = 0;
    BGM.on = false;
    try { localStorage.setItem(BGM_KEY, '0'); } catch (e) {}
    bgmPaint();
    bgmRenderList();
    return;
  }
  bgmPlayAt(BGM.idx + 1, { quiet: true, fade: 1100 });
}

// 手动下一首（顶栏已换成音乐库入口，这里留给 M 键和大厅的「切换」）
let bgmSkipAt = 0;
function bgmSkip() {
  const now = Date.now();
  if (now - bgmSkipAt < 380) return;
  bgmSkipAt = now;
  bgmPlayAt(BGM.idx + 1);
}

// 剧情 / 引导阅读时把音乐压下去，读完抬回来
function bgmWatch() {
  if (!BGM.on) return;
  const duck = !!(IFX.running || (S && (S.storyOpen || S.guideOpen)));
  if (duck === BGM.duck) return;
  BGM.duck = duck;
  bgmFade(bgmTarget(), 420);
}

function bgmStart() {
  if (!BGM.on) return;
  const el = bgmInitEl();
  const p = el.play();
  if (p && p.catch) p.catch(() => {});
  bgmFade(bgmTarget(), 900);
  if (BGM.watchTimer) clearInterval(BGM.watchTimer);
  BGM.watchTimer = setInterval(bgmWatch, 220);
  bgmPaint();
}

function bgmHalt() {
  if (BGM.watchTimer) { clearInterval(BGM.watchTimer); BGM.watchTimer = null; }
  BGM.duck = false;
  const el = BGM.el;
  if (!el) { bgmPaint(); return; }
  bgmFade(0, 320);
  setTimeout(() => { if (!BGM.on && BGM.el) BGM.el.pause(); }, 360);
  bgmPaint();
}

function bgmSet(on) {
  BGM.on = !!on;
  try { localStorage.setItem(BGM_KEY, BGM.on ? '1' : '0'); } catch (e) {}
  if (window.Cloud && Cloud.enabled) { try { Cloud.saveSettings(); } catch (e) { } }
  if (BGM.on) bgmStart(); else bgmHalt();
  bgmPaint();
}

function bgmPaint() {
  const cur = BGM_TRACKS[BGM.idx].name;
  const btn = $('btnBgm');
  if (btn) {
    btn.classList.toggle('on', BGM.on);
    btn.setAttribute('aria-pressed', BGM.on ? 'true' : 'false');
    btn.title = BGM.on
      ? '背景音乐 · 正在播放《' + cur + '》 · 点击关闭'
      : '背景音乐已关闭 · 点击开启（《' + cur + '》）';
    const t = $('bgmTxt');
    if (t) t.textContent = cur;
  }
  const lob = $('bgmLobby');
  if (lob) lob.classList.toggle('muted', !BGM.on);
  segSet('bgmSeg', BGM.on);
  const nm = $('bgmLobbyName');
  if (nm) nm.textContent = cur;
  const cnt = $('bgmCount');
  if (cnt) cnt.textContent = BGM_TRACKS.length + ' 首';
}

/* ---------- 音乐库面板 ---------- */
function bgmRenderList() {
  const wrap = $('bgmList');
  if (!wrap) return;
  wrap.innerHTML = '';
  BGM_TRACKS.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'bp-item' + (i === BGM.idx ? ' on' : '');
    const dot = document.createElement('span');
    dot.className = 'bp-dot';
    const b = document.createElement('b');
    b.textContent = t.name;
    row.appendChild(dot);
    row.appendChild(b);
    if (t.user) {
      const em = document.createElement('em');
      em.textContent = '本地';
      row.appendChild(em);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'bp-del';
      del.textContent = '×';
      del.title = '从曲库移除';
      del.addEventListener('click', e => {
        e.stopPropagation();
        e.preventDefault();
        bgmRemoveTrack(t.id);
      });
      row.appendChild(del);
    }
    row.addEventListener('click', () => bgmPlayAt(i));
    wrap.appendChild(row);
  });
  const cnt = $('bgmCount');
  if (cnt) cnt.textContent = BGM_TRACKS.length + ' 首';
}

function bgmPanelToggle(open) {
  const p = $('bgmPanel');
  if (!p) return;
  const on = open === undefined ? !p.classList.contains('show') : !!open;
  p.classList.toggle('show', on);
  p.setAttribute('aria-hidden', on ? 'false' : 'true');
  const btn = $('btnBgmNext');
  if (btn) btn.setAttribute('aria-expanded', on ? 'true' : 'false');
  if (on) bgmRenderList();
}

/* ---------- 添加 / 移除 ---------- */
function bgmShortName(n) {
  const s = String(n || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim();
  return (s || '未命名').slice(0, 24);
}
const bgmIsAudio = f => /^audio\//i.test(f.type || '') ||
  /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus|weba|mp4)$/i.test(f.name || '');

async function bgmAddFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  await bgmLoadLibrary();

  let added = 0, firstIdx = -1, noStore = false;
  for (const f of list) {
    if (!bgmIsAudio(f)) { toast('《' + bgmShortName(f.name) + '》不是音频文件', 'warn'); continue; }
    if (f.size > BGM_MAX_BYTES) { toast('《' + bgmShortName(f.name) + '》超过 30MB', 'warn'); continue; }
    if (BGM_TRACKS.filter(t => t.user).length >= BGM_MAX_FILES) {
      toast('本地音乐最多 ' + BGM_MAX_FILES + ' 首', 'warn');
      break;
    }
    const name = bgmShortName(f.name);
    const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const ok = await bgmStorePut({ id, name, at: Date.now(), blob: f });
    if (!ok) noStore = true;
    BGM_TRACKS.push({ id, name, user: true, url: URL.createObjectURL(f) });
    if (firstIdx < 0) firstIdx = BGM_TRACKS.length - 1;
    added++;
  }

  if (!added) return;
  bgmRenderList();
  bgmPaint();
  if (!BGM.on) bgmSet(true);            // 刚加了歌，顺手把音乐打开
  bgmPlayAt(firstIdx);
  toast('已添加 ' + added + ' 首 · 正在播放《' + BGM_TRACKS[firstIdx].name + '》', 'ok');
  if (noStore) {
    setTimeout(() => toast('浏览器不允许本地存储，刷新后这首会消失', 'warn'), 1400);
  }
}

async function bgmRemoveTrack(id) {
  const i = BGM_TRACKS.findIndex(t => t.id === id);
  if (i < 0 || !BGM_TRACKS[i].user) return;   // 内置曲目不删
  const t = BGM_TRACKS[i];
  const wasCurrent = i === BGM.idx;

  BGM_TRACKS.splice(i, 1);
  if (t.url) { try { URL.revokeObjectURL(t.url); } catch (e) {} }
  bgmStoreDel(id);

  if (BGM.idx > i) BGM.idx--;
  if (wasCurrent) {
    BGM.idx = Math.min(i, BGM_TRACKS.length - 1);
    if (BGM.on) bgmPlayAt(BGM.idx, { quiet: true });
  }
  bgmSaveIdx();
  bgmPaint();
  bgmRenderList();
  toast('已移除《' + t.name + '》', 'ok');
}

/* ---------- 绑定 ---------- */
function bindBgm() {
  try { BGM.on = localStorage.getItem(BGM_KEY) !== '0'; } catch (e) {}
  bgmRestoreIdx();
  bgmPaint();
  bgmRenderList();
  bgmLoadLibrary();                     // 异步把本地曲目接进曲库

  const btn = $('btnBgm');
  if (btn) btn.addEventListener('click', () => bgmSet(!BGM.on));

  // 顶栏圆钮 = 打开音乐库
  const lib = $('btnBgmNext');
  if (lib) lib.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    bgmPanelToggle();
  });

  const close = $('bgmPanelClose');
  if (close) close.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    bgmPanelToggle(false);
  });

  const lobNext = $('btnBgmLobbyNext');
  if (lobNext) lobNext.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    bgmSkip();
  });

  // 大厅也能打开音乐库（大厅会盖住顶栏，必须给个自己的入口）
  const lobLib = $('btnBgmLobbyLib');
  if (lobLib) lobLib.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    bgmPanelToggle(true);
  });

  segBind('bgmSeg', on => bgmSet(on));

  // 选文件添加
  const file = $('bgmFile');
  if (file) file.addEventListener('change', e => {
    bgmAddFiles(e.target.files);
    file.value = '';                    // 同一首还能再选一次
  });

  // 拖进面板也能加
  const panel = $('bgmPanel');
  if (panel) {
    ['dragenter', 'dragover'].forEach(ev => panel.addEventListener(ev, e => {
      e.preventDefault();
      e.stopPropagation();
      panel.classList.add('drag');
    }));
    ['dragleave', 'dragend'].forEach(ev => panel.addEventListener(ev, e => {
      if (e.target !== panel && panel.contains(e.relatedTarget)) return;
      panel.classList.remove('drag');
    }));
    panel.addEventListener('drop', e => {
      e.preventDefault();
      e.stopPropagation();
      panel.classList.remove('drag');
      if (e.dataTransfer && e.dataTransfer.files) bgmAddFiles(e.dataTransfer.files);
    });
  }

  // 点面板外 / Esc 收起
  document.addEventListener('click', e => {
    if (!panel || !panel.classList.contains('show')) return;
    if (e.target.closest('#bgmPanel') || e.target.closest('#btnBgmNext')) return;
    bgmPanelToggle(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (panel && panel.classList.contains('show')) { bgmPanelToggle(false); return; }
  }, true);

  // M 键随时切下一首（输入框里打字时不抢）
  document.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'm' || e.key === 'M') bgmSkip();
  });

  // 浏览器不允许无手势自动播放：等第一次点击/按键再起音
  const kick = () => {
    document.removeEventListener('pointerdown', kick, true);
    document.removeEventListener('keydown', kick, true);
    if (BGM.on && (!BGM.el || BGM.el.paused)) bgmStart();
  };
  document.addEventListener('pointerdown', kick, true);
  document.addEventListener('keydown', kick, true);

  // 切到后台先停，回来接着放（不丢播放位置）
  let hiddenPause = false;
  document.addEventListener('visibilitychange', () => {
    const el = BGM.el;
    if (!el) return;
    if (document.hidden) {
      if (!el.paused) { el.pause(); hiddenPause = true; }
    } else if (BGM.on && hiddenPause) {
      hiddenPause = false;
      bgmStart();
    }
  });
}

/* ============================================================
   开场动画 —— 黑场心跳 / 血字 / K线洪流 / 标题卡 / CRT 收束
   ============================================================ */
const INTRO_KEY = 'fx_intro_v1';
const IFX = {
  running: false, done: null, el: null,
  cv: null, ctx: null, raf: 0, pat: null, noise: null, noiseTick: 0,
  timers: [], numTimer: null, skipTimer: null,
  w: 0, h: 0, dpr: 1,
  t0: 0, phase: 1, phaseT: 0,
  bars: [], barLast: 0,
  ac: null, acBuf: null
};

function ifxPref() {
  try { return localStorage.getItem(INTRO_KEY) !== '0'; } catch (e) { return true; }
}

function ifxFat(ms, fn) {
  IFX.timers.push(setTimeout(() => { if (IFX.running) fn(); }, ms));
}

/* ---- 画布 ---- */
function ifxSetup() {
  const cv = $('introFx');
  if (!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(320, window.innerWidth || 1280);
  const h = Math.max(320, window.innerHeight || 720);
  IFX.cv = cv; IFX.w = w; IFX.h = h; IFX.dpr = dpr;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  IFX.ctx = c;

  if (!IFX.noise) IFX.noise = ifxNoiseTile();
  IFX.pat = c.createPattern(IFX.noise, 'repeat');

  if (!IFX.bars.length) ifxBarsInit();
}

function ifxNoiseTile() {
  const n = document.createElement('canvas');
  n.width = n.height = 128;
  const c = n.getContext('2d');
  const img = c.createImageData(128, 128);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.random() * 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 30;
  }
  c.putImageData(img, 0, 0);
  return n;
}

function ifxBarsInit() {
  const cols = Math.max(12, Math.ceil(IFX.w / 24) + 1);
  IFX.bars = [];
  for (let i = 0; i < cols; i++) {
    const p = 0.34 + Math.random() * 0.42;
    IFX.bars.push({ a: p, b: p, wick: 0.03 });
  }
}

function ifxLoop(now) {
  if (!IFX.running) return;
  const c = IFX.ctx, w = IFX.w, h = IFX.h;
  if (!c) return;
  const t = (now - IFX.t0) / 1000;

  c.fillStyle = '#04070c';
  c.fillRect(0, 0, w, h);

  if (IFX.phase === 1) {
    ifxHeart(t, Math.min(1, t / 0.5));
  } else {
    if (IFX.phase === 2) ifxBarsStep(now);
    ifxBars(t, IFX.phase >= 3 ? 0.24 : 1);
    const fade = 1 - Math.min(1, (t - IFX.phaseT) / 0.65);
    if (fade > 0.02) ifxHeart(t, fade * 0.45);
  }

  ifxGrain();
  IFX.raf = requestAnimationFrame(ifxLoop);
}

const ifxGauss = (x, c0, wd) => {
  const d = (x - c0) / wd;
  return Math.exp(-0.5 * d * d);
};

function ifxEcg(u) {
  if (u < 0.32 || u > 0.90) return 0;
  return  0.17 * ifxGauss(u, 0.420, 0.011)
        - 0.24 * ifxGauss(u, 0.492, 0.0070)
        + 1.00 * ifxGauss(u, 0.535, 0.0075)
        - 0.42 * ifxGauss(u, 0.578, 0.0090)
        + 0.20 * ifxGauss(u, 0.700, 0.0320);
}

function ifxHeart(t, alpha) {
  const c = IFX.ctx, w = IFX.w, h = IFX.h;
  const A = Math.max(0, Math.min(1, alpha));
  if (A <= 0.01) return;
  const cy = h * 0.585;
  const amp = Math.min(h * 0.26, 170);
  const beats = 2.2, speed = 0.55;

  c.save();
  c.strokeStyle = 'rgba(37,214,140,' + (0.15 * A) + ')';
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(0, cy); c.lineTo(w, cy);
  c.stroke();
  c.restore();

  c.save();
  c.strokeStyle = 'rgba(37,214,140,' + (0.92 * A) + ')';
  c.shadowColor = 'rgba(37,214,140,.8)';
  c.shadowBlur = 16;
  c.lineWidth = 2.2;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.beginPath();
  const step = Math.max(1.5, w / 900);
  for (let x = 0; x <= w; x += step) {
    const u = ((x / w) * beats + t * speed) % 1;
    const y = cy - ifxEcg(u) * amp;
    if (x === 0) c.moveTo(x, y); else c.lineTo(x, y);
  }
  c.stroke();
  c.restore();
}

function ifxBarsStep(now) {
  if (now - IFX.barLast < 56) return;
  IFX.barLast = now;
  for (let i = 0; i < IFX.bars.length; i++) {
    const b = IFX.bars[i];
    b.a = b.b;
    const wob = Math.sin(now / 700 + i * 0.9) * 0.018;
    b.b = clamp(b.b + (Math.random() - 0.5) * 0.30 + wob, 0.03, 0.97);
    b.wick = 0.008 + Math.random() * 0.06;
  }
}

function ifxBars(t, alpha) {
  const c = IFX.ctx, w = IFX.w, h = IFX.h;
  const colW = 18, step = 24;
  const top = h * 0.07, bot = h * 0.95;
  const span = bot - top;
  const grow = clamp((t - IFX.phaseT) / 0.55, 0, 1);
  const ease = 1 - Math.pow(1 - grow, 3);
  const yOf = p => bot - p * span * ease;

  c.save();
  c.globalAlpha = alpha;
  for (let i = 0; i < IFX.bars.length; i++) {
    const b = IFX.bars[i];
    const x = i * step + 3;
    if (x > w) break;
    const up = b.b >= b.a;
    const y1 = yOf(b.a), y2 = yOf(b.b);
    const yt = Math.min(y1, y2);
    const bh = Math.max(3, Math.abs(y2 - y1));
    const hi = Math.min(1, Math.max(b.a, b.b) + b.wick);
    const lo = Math.max(0, Math.min(b.a, b.b) - b.wick);
    c.fillStyle = up ? 'rgba(255,77,99,.55)' : 'rgba(37,214,140,.5)';
    c.fillRect(x + colW / 2 - 0.6, yOf(hi), 1.2, Math.max(2, yOf(lo) - yOf(hi)));
    c.fillStyle = up ? 'rgba(255,77,99,.84)' : 'rgba(37,214,140,.78)';
    c.fillRect(x, yt, colW, bh);
  }
  c.restore();
}

function ifxGrain() {
  const c = IFX.ctx, w = IFX.w, h = IFX.h;
  if (!IFX.pat) return;
  IFX.noiseTick = (IFX.noiseTick + 1) % 3;
  if (IFX.noiseTick === 0 && IFX.pat.setTransform) {
    try {
      IFX.pat.setTransform(new DOMMatrix([1, 0, 0, 1, Math.random() * 128, Math.random() * 128]));
    } catch (e) {}
  }
  c.save();
  c.globalAlpha = 0.5;
  c.fillStyle = IFX.pat;
  c.fillRect(0, 0, w, h);
  c.restore();
}

/* ---- 文字 ---- */
function ifxFillCap() {
  const a = $('icA');
  if (!a || a.dataset.done) return;
  a.innerHTML = '';
  Array.from('老实赚钱，').forEach((ch, i) => {
    const sp = document.createElement('span');
    sp.textContent = ch;
    sp.style.animationDelay = (i * 0.075).toFixed(3) + 's';
    a.appendChild(sp);
  });
  a.dataset.done = '1';
}

function ifxRunNum() {
  const el = $('introNum');
  if (!el) return;
  const seq = [
    { to: 248600, ms: 330 },
    { to: 452800, ms: 220 },
    { to: -74200, ms: 300 }
  ];
  let k = 0, from = 1000;

  const step = () => {
    if (!IFX.running || k >= seq.length) return;
    const cfg = seq[k];
    const t0 = performance.now();
    if (IFX.numTimer) clearInterval(IFX.numTimer);
    IFX.numTimer = setInterval(() => {
      if (!IFX.running) { clearInterval(IFX.numTimer); IFX.numTimer = null; return; }
      const p = clamp((performance.now() - t0) / cfg.ms, 0, 1);
      const v = from + (cfg.to - from) * (1 - Math.pow(1 - p, 2));
      el.textContent = (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US');
      el.style.color = v >= 0 ? '#25d68c' : '#ff4d63';
      el.style.textShadow = v >= 0
        ? '0 0 28px rgba(37,214,140,.5)'
        : '0 0 28px rgba(255,77,99,.6)';
      if (p >= 1) {
        clearInterval(IFX.numTimer);
        IFX.numTimer = null;
        from = cfg.to;
        k++;
        if (k < seq.length) setTimeout(step, 90);
      }
    }, 40);
  };
  step();
}

/* ---- 音效 ---- */
function ifxAc() {
  if (IFX.ac) return IFX.ac;
  if (!BGM.on) return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { IFX.ac = new AC(); } catch (e) { return null; }
  return IFX.ac;
}

function ifxNoiseBuf(ac) {
  if (IFX.acBuf) return IFX.acBuf;
  const len = Math.round(ac.sampleRate * 0.6);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  IFX.acBuf = buf;
  return buf;
}

function ifxSnd(kind) {
  if (!BGM.on) return;
  const ac = ifxAc();
  if (!ac) return;
  if (ac.state === 'suspended') ac.resume();
  const t = ac.currentTime + 0.01;

  const out = ac.createGain();
  out.gain.value = 0.5;
  out.connect(ac.destination);

  const tone = (f, to, dur, g, type, dly) => {
    const st = t + (dly || 0);
    const o = ac.createOscillator();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(f, st);
    if (to && to !== f) o.frequency.exponentialRampToValueAtTime(Math.max(20, to), st + dur);
    const gn = ac.createGain();
    gn.gain.setValueAtTime(0.0001, st);
    gn.gain.exponentialRampToValueAtTime(Math.max(0.0002, g), st + 0.01);
    gn.gain.exponentialRampToValueAtTime(0.0001, st + dur);
    o.connect(gn); gn.connect(out);
    o.start(st); o.stop(st + dur + 0.03);
  };

  const noise = (dur, g, hp, dly, sweep) => {
    const st = t + (dly || 0);
    const src = ac.createBufferSource();
    src.buffer = ifxNoiseBuf(ac);
    const flt = ac.createBiquadFilter();
    flt.type = 'bandpass';
    flt.Q.value = 0.8;
    flt.frequency.setValueAtTime(hp || 900, st);
    if (sweep) flt.frequency.exponentialRampToValueAtTime(sweep, st + dur);
    const gn = ac.createGain();
    gn.gain.setValueAtTime(0.0001, st);
    gn.gain.exponentialRampToValueAtTime(Math.max(0.0002, g), st + 0.012);
    gn.gain.exponentialRampToValueAtTime(0.0001, st + dur);
    src.connect(flt); flt.connect(gn); gn.connect(out);
    src.start(st); src.stop(st + dur + 0.03);
  };

  if (kind === 'beat') {
    tone(62, 36, 0.17, 0.28);
    tone(58, 34, 0.20, 0.20, 'sine', 0.21);
  } else if (kind === 'beat2') {
    tone(62, 36, 0.16, 0.17);
    tone(58, 33, 0.19, 0.12, 'sine', 0.19);
  } else if (kind === 'type') {
    for (let i = 0; i < 4; i++) tone(1600 + i * 90, 1200, 0.035, 0.028, 'triangle', i * 0.075);
  } else if (kind === 'slam') {
    tone(120, 32, 0.55, 0.30);
    noise(0.34, 0.16, 700, 0, 180);
    tone(2400, 900, 0.10, 0.05, 'square', 0.01);
  } else if (kind === 'flood') {
    noise(0.5, 0.13, 400, 0, 5200);
    for (let i = 0; i < 9; i++) tone(1500 + Math.random() * 800, 900, 0.03, 0.025, 'square', i * 0.055);
  } else if (kind === 'title') {
    tone(210, 74, 0.62, 0.26);
    tone(2600, 1400, 0.13, 0.05, 'square', 0.01);
  } else if (kind === 'crt') {
    tone(1600, 46, 0.34, 0.20, 'sawtooth');
    noise(0.3, 0.10, 4200, 0, 300);
  }
}

/* ---- 播放 / 跳过 / 收尾 ---- */
function ifxPlay(done) {
  bgmPanelToggle(false);          // 开局前收起音乐库
  if (IFX.running || !ifxPref()) { if (done) done(); return; }
  const el = $('intro');
  if (!el) { if (done) done(); return; }

  IFX.running = true;
  IFX.done = done || null;
  IFX.timers.forEach(clearTimeout);
  IFX.timers = [];
  IFX.phase = 1;
  IFX.barLast = 0;
  IFX.bars = [];

  el.className = 'intro show';
  el.setAttribute('aria-hidden', 'false');
  // 大厅此刻就开始淡出（被不透明的开场盖着），省得动画结束还要等过渡
  const lob = $('lobby');
  if (lob) lob.classList.remove('show');

  ifxSetup();
  ifxFillCap();
  const num = $('introNum');
  if (num) { num.textContent = '$1,000'; num.style.color = '#25d68c'; }

  IFX.t0 = performance.now();
  IFX.raf = requestAnimationFrame(ifxLoop);

  ifxFat(20,   () => { el.classList.add('s-line'); ifxSnd('beat'); });
  ifxFat(300,  () => ifxSnd('beat2'));
  ifxFat(700,  () => el.classList.add('s-skip'));
  ifxFat(830,  () => { el.classList.add('s-cap'); ifxSnd('type'); });
  ifxFat(1450, () => { el.classList.add('s-b'); el.classList.add('shake'); ifxSnd('slam'); });
  ifxFat(1850, () => el.classList.remove('shake'));
  ifxFat(2300, () => {
    el.classList.add('flash');
    el.classList.add('shake');
    IFX.phase = 2;
    IFX.phaseT = (performance.now() - IFX.t0) / 1000;
    el.classList.add('s-num');
    ifxRunNum();
    ifxSnd('flood');
    setTimeout(() => el.classList.remove('flash'), 420);
  });
  ifxFat(2650, () => el.classList.remove('shake'));
  ifxFat(3450, () => {
    el.classList.remove('s-num');
    el.classList.add('s-title');
    IFX.phase = 3;
    ifxSnd('title');
  });
  ifxFat(3650, () => el.classList.add('s-rule'));
  ifxFat(3860, () => el.classList.add('s-sub'));
  ifxFat(4880, () => { el.classList.add('out'); ifxSnd('crt'); });
  ifxFat(5300, ifxEnd);
}

function ifxSkip() {
  if (!IFX.running) return;
  const el = IFX.el;
  if (el) el.classList.add('out');
  ifxSnd('crt');
  clearTimeout(IFX.skipTimer);
  IFX.skipTimer = setTimeout(ifxEnd, 260);
}

function ifxEnd() {
  if (!IFX.running) return;
  IFX.running = false;
  IFX.timers.forEach(clearTimeout);
  IFX.timers = [];
  if (IFX.numTimer) { clearInterval(IFX.numTimer); IFX.numTimer = null; }
  cancelAnimationFrame(IFX.raf);

  const el = IFX.el || $('intro');
  if (el) { el.className = 'intro'; el.setAttribute('aria-hidden', 'true'); }

  const d = IFX.done;
  IFX.done = null;
  if (d) d();
}

/* 大厅里的「开 / 关」分段选择：两个按钮，靠 .on 表示当前选中的那一侧 */
function segSet(id, on) {
  const seg = $(id);
  if (!seg) return;
  const want = !!on;
  const btns = seg.querySelectorAll('button[data-on]');
  for (const b of btns) b.classList.toggle('on', (b.dataset.on === '1') === want);
  const row = seg.closest('.opt-row');
  if (row) row.classList.toggle('muted', !want);
}

function segGet(id) {
  const seg = $(id);
  if (!seg) return false;
  const b = seg.querySelector('button[data-on].on');
  return !!b && b.dataset.on === '1';
}

function segBind(id, fn) {
  const seg = $(id);
  if (!seg) return;
  seg.addEventListener('click', e => {
    const b = e.target.closest('button[data-on]');
    if (!b || !seg.contains(b)) return;
    const on = b.dataset.on === '1';
    if (b.classList.contains('on')) return;      // 已经是这一侧，不用重放
    segSet(id, on);
    if (fn) fn(on);
  });
}

function bindIntro() {
  try {
    const v = localStorage.getItem(INTRO_KEY);
    segSet('introSeg', v === null ? true : v !== '0');
  } catch (e) { segSet('introSeg', true); }

  segBind('introSeg', on => {
    try { localStorage.setItem(INTRO_KEY, on ? '1' : '0'); } catch (err) {}
    if (window.Cloud && Cloud.enabled) { try { Cloud.saveSettings(); } catch (e) { } }
    if (!on && IFX.running) ifxSkip();
  });

  const sk = $('introSkip');
  if (sk) sk.addEventListener('click', ifxSkip);

  document.addEventListener('keydown', e => {
    if (!IFX.running) return;
    if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      ifxSkip();
    }
  }, true);

  let rt = 0;
  window.addEventListener('resize', () => {
    if (!IFX.running) return;
    clearTimeout(rt);
    rt = setTimeout(() => { if (IFX.running) ifxSetup(); }, 160);
  });
}

/* ============================================================
   启动
   ============================================================ */
function boot() {
  canvas = $('chart');
  cctx = canvas.getContext('2d');
  fitCanvas();
  bindLobby();
  bindTrading();
  bindGuide();
  bindBgm();
  bindIntro();
  ledSeed();
  bindHistory();
  bindSave();
  // 云端同步层初始化：仅在 cloud.config.js 配置了 API_BASE 时生效，否则零副作用
  if (window.Cloud) { try { Cloud.init(); } catch (e) { /* 云同步失败不影响游戏 */ } }
  // 看过引导的人,下次进大厅默认选「关」
  const seen = guideDone();
  segSet('guideSeg', !seen);
  if (seen) {
    const gt = $('guideTxt');
    if (gt) gt.innerHTML = '进入后显示新手引导 <b>可选 · 右上角 ? 随时重看</b>';
  }
  segBind('guideSeg');
  renderResumeRow();
  raf();
  startLoop();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
