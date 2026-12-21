'use strict';
const E = require('../../core/engine.js');
const F = require('../../core/format.js');
const store = require('../../core/storage.js');
const Chart = require('../../core/chart.js');

const BUILTIN = [
  { id: 'b1', src: '/audioPkg/bgm-1.mp3', name: '青春之火', user: false },
  { id: 'b2', src: '/audioPkg/bgm-2.mp3', name: '真英雄', user: false }
];
const CAPS = [
  { v: 5000, label: '$5,000', sub: '试水' },
  { v: 20000, label: '$20,000', sub: '标准' },
  { v: 100000, label: '$100,000', sub: '机构' },
  { v: 'custom', label: '自定义', sub: '手输金额' }
];
const LEVMAX = [
  { v: 20, label: '稳健', sub: '杠杆上限 ×20' },
  { v: 100, label: '标准', sub: '杠杆上限 ×100' },
  { v: 500, label: '激进', sub: '杠杆上限 ×500' }
];
const SPEEDS = [
  { v: 560, label: '舒缓', sub: '有充分时间读新闻' },
  { v: 400, label: '标准', sub: '默认节奏' },
  { v: 260, label: '紧凑', sub: '手快者用' }
];
const mark = (list, on) => list.map(x => Object.assign({}, x, { on: x.v === on }));

Page({
  data: {
    // 终端快照
    equity: '—', free: '—', margin: '—', float: '—', floatCls: '', equityDim: '',
    clock: '00:00:00', regimeText: '待机', regimeCls: '',
    tabs: [], sym: {}, calc: {}, levList: [], positions: [], news: [], liq: {},
    banner: null, marginIn: 1000, marginMax: 20000, marginInLabel: '$1,000',
    lev: 100, levLabel: '×100', lotsHint: '—', canTrade: false,
    posCount: 0, insider: 0, insiderBtn: '等待快讯', insiderEnabled: false,
    closeAllArmed: false,
    // 覆盖层
    lobbyShow: true, introShow: false, guideShow: false, confirm: null, story: null,
    result: null, historyShow: false, bgmPanelShow: false, closePop: null,
    toast: null, pnlFlash: null,
    // 大厅
    capOptions: mark(CAPS, 20000), customCapShow: false, customCap: '',
    levOptions: mark(LEVMAX, 100), speedOptions: mark(SPEEDS, 400),
    chosenCap: 20000, chosenLev: 100, chosenMs: 400,
    bgmOn: true, bgmName: '青春之火', introOn: true, guideOn: true, guideSeen: false,
    resume: null, saveDropArmed: false,
    histBadge: { count: '0 条', pnl: '', up: true },
    bgmTracks: [],
    // 引导 / 开场
    guideStep: 1, guideTotal: 8, guideTitle: '', guideBody: '', guideLast: false,
    introLine: '很枯燥吧。', introNum: '$1,000',
    // 战绩
    history: {
      count: 0, total: { pnl: '—', roi: '—', n: 0, wins: 0, best: '—', worst: '—', dd: '—', pnlCls: '', curve: [] }, list: []
    }
  },

  /* ---------------- 生命周期 ---------------- */
  onLoad() {
    const bgmOn = store.get(store.KEYS.bgm, true) !== false;
    const introOn = store.get(store.KEYS.intro, 1) !== 0;
    const guideSeen = !!store.get(store.KEYS.guide, false);
    this.bgmIdx = store.get(store.KEYS.bgmIdx, 0) || 0;
    this.bgmTracks = BUILTIN.concat(store.get(store.KEYS.music, []));
    this.guideIdx = 0;
    this.lastCap = 20000;

    this.setData({
      bgmOn, introOn, guideSeen, guideOn: !guideSeen,
      bgmTracks: this.markTracks(),
      bgmName: (this.bgmTracks[this.bgmIdx] || BUILTIN[0]).name,
      resume: E.saveSummary(), histBadge: E.historyBadge()
    });

    E.setHandlers({
      toast: (msg, kind) => this.showToast(msg, kind),
      pnl: p => {
        this.setData({ pnlFlash: p });
        clearTimeout(this.pnlTimer);
        this.pnlTimer = setTimeout(() => this.setData({ pnlFlash: null }), 2050);
      },
      story: s => this.setData({ story: s }),
      end: r => {
        this.stopLoop();
        this.setData({ result: r, lobbyShow: false, introShow: false, story: null, confirm: null });
        this.refreshHistory();
      }
    });
    this.initBgm();
  },

  onReady() { this.initCanvas(); },
  onUnload() {
    this.stopLoop();
    clearTimeout(this.toastTimer);
    clearTimeout(this.pnlTimer);
    clearTimeout(this.introTimer);
    clearTimeout(this.armTimer);
    if (this.audio) { try { this.audio.destroy(); } catch (e) {} }
  },
  onHide() { if (this.audio) { try { this.audio.pause(); } catch (e) {} } },
  onShow() { if (this.audio && this.data.bgmOn) { try { this.audio.play(); } catch (e) {} } },

  noop() {},

  /* ---------------- 渲染循环 ---------------- */
  startLoop() {
    this.stopLoop();
    const ms = E.tickMs || 400;
    this.timer = setInterval(() => { E.tick(); this.render(); }, ms);
  },
  stopLoop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  render() {
    const s = E.snapshot();
    if (!s) return;
    s.marginMax = Math.max(1000, Math.round(E.state.equity));
    this.setData(s);
    this.drawChart();
  },
  initCanvas() {
    wx.createSelectorQuery().in(this).select('#chart').fields({ node: true, size: true }).exec(res => {
      if (!res || !res[0] || !res[0].node) return;
      const c = res[0].node;
      const dpr = (wx.getSystemInfoSync().pixelRatio || 2);
      c.width = Math.round(res[0].width * dpr);
      c.height = Math.round(res[0].height * dpr);
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      this.ctx = ctx; this.cw = res[0].width; this.ch = res[0].height;
      this.drawChart();
    });
  },
  drawChart() {
    if (!this.ctx) return;
    const d = E.chartData();
    if (d) Chart.draw(this.ctx, this.cw, this.ch, d);
  },
  initSpark() {
    wx.createSelectorQuery().in(this).select('#spark').fields({ node: true, size: true }).exec(res => {
      if (!res || !res[0] || !res[0].node) return;
      const c = res[0].node;
      const dpr = (wx.getSystemInfoSync().pixelRatio || 2);
      c.width = Math.round(res[0].width * dpr);
      c.height = Math.round(res[0].height * dpr);
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      Chart.drawSpark(ctx, res[0].width, res[0].height, this.data.history.total.curve);
    });
  },

  showToast(msg, kind) {
    this.setData({ toast: { msg, cls: kind || '' } });
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.setData({ toast: null }), 2200);
  },

  /* ---------------- 大厅 ---------------- */
  pickCap(e) {
    const v = e.currentTarget.dataset.v;
    const custom = v === 'custom';
    this.setData({
      chosenCap: custom ? 'custom' : Number(v),
      capOptions: mark(CAPS, v), customCapShow: custom
    });
  },
  onCustomCap(e) { this.setData({ customCap: e.detail.value }); },
  pickLevMax(e) {
    const v = Number(e.currentTarget.dataset.v);
    this.setData({ chosenLev: v, levOptions: mark(LEVMAX, v) });
  },
  pickSpeed(e) {
    const v = Number(e.currentTarget.dataset.v);
    this.setData({ chosenMs: v, speedOptions: mark(SPEEDS, v) });
  },
  setBgmOn(e) {
    const on = e.currentTarget.dataset.on === 1 || e.currentTarget.dataset.on === '1';
    this.setData({ bgmOn: on });
    store.set(store.KEYS.bgm, on);
    this.applyBgm();
  },
  setIntroOn(e) {
    const on = e.currentTarget.dataset.on === 1 || e.currentTarget.dataset.on === '1';
    this.setData({ introOn: on });
    store.set(store.KEYS.intro, on ? 1 : 0);
  },
  setGuideOn(e) {
    const on = e.currentTarget.dataset.on === 1 || e.currentTarget.dataset.on === '1';
    this.setData({ guideOn: on });
  },
  resolveCapital() {
    let cap = this.data.chosenCap;
    if (cap === 'custom') {
      cap = Math.floor(Number(this.data.customCap) || 0);
      if (cap < 100) { this.showToast('入场资金至少 $100', 'warn'); return null; }
    }
    return cap;
  },
  enterMarket() {
    const cap = this.resolveCapital();
    if (!cap) return;
    this.lastCap = cap;
    E.init(cap, this.data.chosenLev, this.data.chosenMs);
    this.setData({ lobbyShow: false, result: null, story: null, confirm: null, closePop: null });
    this.render();
    if (this.data.introOn) this.playIntro();
    else this.afterEnter();
  },
  playIntro() {
    this.setData({ introShow: true, introLine: '很枯燥吧。', introNum: F.money(this.lastCap, 0) });
    clearTimeout(this.introTimer);
    this.introTimer = setTimeout(() => this.skipIntro(), 3200);
  },
  skipIntro() {
    clearTimeout(this.introTimer);
    if (!this.data.introShow) return;
    this.setData({ introShow: false });
    this.afterEnter();
  },
  afterEnter() {
    if (this.data.guideOn) this.startGuide();
    this.startLoop();
  },
  resumeGame() {
    const d = E.loadSave();
    if (!d) { this.showToast('存档已不存在', 'warn'); this.setData({ resume: null }); return; }
    E.resume(d);
    this.setData({ lobbyShow: false, result: null, story: null, confirm: null });
    this.lastCap = E.state.capital;
    this.render();
    this.startLoop();
  },
  dropSave() {
    if (!this.data.saveDropArmed) {
      this.setData({ saveDropArmed: true });
      clearTimeout(this.armTimer);
      this.armTimer = setTimeout(() => this.setData({ saveDropArmed: false }), 3200);
      return;
    }
    clearTimeout(this.armTimer);
    E.clearSave();
    this.setData({ resume: null, saveDropArmed: false });
    this.showToast('存档已删除', 'ok');
  },
  restart() {
    E.init(this.lastCap || 20000, this.data.chosenLev, this.data.chosenMs);
    this.setData({ result: null, story: null, confirm: null, closePop: null, lobbyShow: false });
    this.render();
    if (this.data.introOn) this.playIntro(); else this.afterEnter();
  },

  /* ---------------- 交易 ---------------- */
  switchSymbol(e) { E.setSymbol(e.currentTarget.dataset.key); this.render(); },
  onMarginSlide(e) { E.setMargin(e.detail.value); this.render(); },
  onMarginInput(e) { E.setMargin(e.detail.value); this.render(); },
  pickLev(e) {
    const prev = this.data.lev;
    const v = Number(e.currentTarget.dataset.v);
    E.setLev(v);
    this.render();
    if (prev !== v) this.showToast('×' + prev + ' → ×' + v + ' · 仓位与每点盈亏同步变化', v > prev ? 'warn' : 'ok');
  },
  buy() { if (!this.data.canTrade) { this.showToast('保证金不足或杠杆过低', 'warn'); return; } E.openPosition(1); this.render(); },
  sell() { if (!this.data.canTrade) { this.showToast('保证金不足或杠杆过低', 'warn'); return; } E.openPosition(-1); this.render(); },
  useInsider() { E.useInsider(); this.render(); },
  openClosePop(e) {
    const id = Number(e.currentTarget.dataset.id);
    const p = this.data.positions.filter(x => x.id === id)[0];
    if (!p) return;
    if (!p.canSplit) { E.closePosition(id, false); this.render(); return; }
    this.setData({ closePop: { id, lots: p.lots, options: p.splitOptions } });
  },
  closeClosePop() { this.setData({ closePop: null }); },
  pickCloseOption(e) {
    const pop = this.data.closePop;
    if (!pop) return;
    this.setData({ closePop: null });
    E.closePosition(pop.id, false, Number(e.currentTarget.dataset.lots));
    this.render();
  },
  closeAll() {
    if (!this.data.closeAllArmed) {
      this.setData({ closeAllArmed: true });
      clearTimeout(this.armTimer);
      this.armTimer = setTimeout(() => this.setData({ closeAllArmed: false }), 3200);
      return;
    }
    clearTimeout(this.armTimer);
    this.setData({ closeAllArmed: false });
    E.forceCloseAll('manual');
    this.render();
    this.showToast('已全部平仓', 'ok');
  },

  /* ---------------- 剧情 / 引导 ---------------- */
  chooseStory(e) {
    this.setData({ story: null });
    E.chooseStory(Number(e.currentTarget.dataset.i));
    this.render();
  },
  closeStory() {
    this.setData({ story: null });
    E.closeStory();
    this.render();
  },
  startGuide() {
    if (!E.state || E.state.phase !== 'live') { this.showToast('先进入市场', 'warn'); return; }
    this.guideIdx = 0;
    E.setGuideOpen(true);
    this.renderGuide();
  },
  renderGuide() {
    const steps = E.GUIDE_STEPS;
    const st = steps[this.guideIdx];
    if (!st) { this.closeGuide(); return; }
    this.setData({
      guideShow: true,
      guideStep: this.guideIdx + 1, guideTotal: steps.length,
      guideTitle: st.title,
      guideBody: '<div class="gp">' + st.body.map(p => '<p>' + p + '</p>').join('') + '</div>',
      guideLast: this.guideIdx === steps.length - 1
    });
  },
  guideNext() {
    if (this.guideIdx >= E.GUIDE_STEPS.length - 1) { this.closeGuide(); return; }
    this.guideIdx++;
    this.renderGuide();
  },
  guidePrev() {
    if (this.guideIdx === 0) { this.closeGuide(); return; }
    this.guideIdx--;
    this.renderGuide();
  },
  closeGuide() {
    this.setData({ guideShow: false, guideOn: false, guideSeen: true });
    store.set(store.KEYS.guide, 1);
    E.setGuideOpen(false);
    this.render();
  },

  /* ---------------- 保存 / 确认 ---------------- */
  askSave() {
    if (!E.state || E.state.phase !== 'live') { this.showToast('还没有进行中的交易', 'warn'); return; }
    this.setData({ confirm: {
      title: '保存当前进度？',
      desc: '存到这台设备里，存完继续这一局，行情不会停。下次在大厅点「继续上次进度」也能从这一刻接着打。',
      okText: '保存', action: 'save'
    } });
    E.setConfirmOpen(true);
  },
  askHome() {
    if (!E.state || E.state.phase !== 'live') { this.showToast('还没有进行中的交易', 'warn'); return; }
    this.setData({ confirm: {
      title: '返回首页？',
      desc: '这一局会封存并冻结行情（持仓、保证金、交易统计都保留），回到大厅。想接着打就点大厅里的「继续上次进度」。',
      okText: '存档并返回', action: 'home'
    } });
    E.setConfirmOpen(true);
  },
  confirmNo() { this.setData({ confirm: null }); E.setConfirmOpen(false); },
  confirmYes() {
    const c = this.data.confirm;
    if (!c) return;
    this.setData({ confirm: null });
    E.setConfirmOpen(false);
    if (c.action === 'save') {
      const ok = E.saveProgress();
      this.showToast(ok ? '进度已保存 · 净值 ' + F.money(E.state.equity) : '本地存储不可用，这次没存上', ok ? 'ok' : 'warn');
    } else if (c.action === 'home') {
      if (E.quitToLobby()) {
        this.stopLoop();
        this.setData({ lobbyShow: true, result: null, story: null, closePop: null,
          resume: E.saveSummary(), histBadge: E.historyBadge() });
      } else this.showToast('这一局没能存下来', 'warn');
    } else if (c.action === 'clearHistory') {
      E.clearRecords();
      this.refreshHistory();
      this.showToast('战绩已清空', 'ok');
    }
    this.render();
  },

  /* ---------------- 战绩 / 导出 ---------------- */
  refreshHistory() {
    const h = E.historyView();
    h.total.pnlCls = String(h.total.pnl).charAt(0) === '-' ? 'down' : 'up';
    this.setData({ history: h, histBadge: E.historyBadge() });
  },
  openHistory() {
    this.refreshHistory();
    this.setData({ historyShow: true });
    setTimeout(() => this.initSpark(), 200);
  },
  closeHistory() { this.setData({ historyShow: false }); },
  exportResult() {
    const f = E.exportResultText();
    if (!f) { this.showToast('还没有可导出的结算', 'warn'); return; }
    this.saveExport(f);
  },
  exportAll() {
    const f = E.exportCsvText();
    if (!f) { this.showToast('战绩档案还是空的', 'warn'); return; }
    this.saveExport(f);
  },
  clearHistory() {
    this.setData({ confirm: {
      title: '清空全部战绩？', desc: '本机保存的所有战绩与累计账本会被删除，且无法恢复。',
      okText: '清空', action: 'clearHistory'
    } });
  },
  deleteRecord(e) {
    E.deleteRecord(e.currentTarget.dataset.id);
    this.refreshHistory();
    setTimeout(() => this.initSpark(), 120);
  },
  saveExport(file) {
    const fs = wx.getFileSystemManager();
    const path = wx.env.USER_DATA_PATH + '/' + file.name;
    try { fs.writeFileSync(path, file.text, 'utf8'); }
    catch (e) { this.copyText(file.text); return; }
    if (typeof wx.shareFileMessage === 'function') {
      wx.shareFileMessage({
        filePath: path, fileName: file.name,
        success: () => this.showToast('已调起微信文件分享', 'ok'),
        fail: () => this.copyText(file.text)
      });
    } else this.copyText(file.text);
  },
  copyText(text) {
    wx.setClipboardData({ data: text, success: () => this.showToast('已复制到剪贴板', 'ok') });
  },

  /* ---------------- 音乐库 ---------------- */
  markTracks() {
    return this.bgmTracks.map((t, i) => Object.assign({}, t, { on: i === this.bgmIdx }));
  },
  initBgm() {
    try {
      this.audio = wx.createInnerAudioContext();
      this.audio.loop = true;
      this.audio.volume = 0.55;
      this.audio.onError(err => console.warn('[FX] bgm unavailable', err));
      this.applyBgm();
    } catch (e) { console.warn('[FX] audio context unavailable'); }
  },
  applyBgm() {
    const t = this.bgmTracks[this.bgmIdx] || BUILTIN[0];
    if (this.audio) {
      try {
        this.audio.src = t.src;
        if (this.data.bgmOn) this.audio.play();
        else this.audio.pause();
      } catch (e) {}
    }
    this.setData({ bgmName: t.name, bgmTracks: this.markTracks() });
    store.set(store.KEYS.bgmIdx, this.bgmIdx);
  },
  toggleBgm() {
    const on = !this.data.bgmOn;
    this.setData({ bgmOn: on });
    store.set(store.KEYS.bgm, on);
    this.applyBgm();
    this.showToast(on ? '背景音乐已开启' : '背景音乐已关闭', 'ok');
  },
  bgmNext() {
    this.bgmIdx = (this.bgmIdx + 1) % this.bgmTracks.length;
    this.applyBgm();
    this.showToast('正在播放 · ' + this.data.bgmName, 'ok');
  },
  openBgmPanel() { this.setData({ bgmPanelShow: true, bgmTracks: this.markTracks() }); },
  closeBgmPanel() { this.setData({ bgmPanelShow: false }); },
  pickTrack(e) {
    this.bgmIdx = Number(e.currentTarget.dataset.i);
    this.applyBgm();
    this.setData({ bgmPanelShow: false });
    this.showToast('正在播放 · ' + this.data.bgmName, 'ok');
  },
  removeTrack(e) {
    const i = Number(e.currentTarget.dataset.i);
    const t = this.bgmTracks[i];
    if (!t || !t.user) return;
    try { wx.getFileSystemManager().unlinkSync(t.src); } catch (err) {}
    this.bgmTracks.splice(i, 1);
    if (this.bgmIdx >= this.bgmTracks.length) this.bgmIdx = 0;
    store.set(store.KEYS.music, this.bgmTracks.filter(x => x.user));
    this.applyBgm();
  },
  addLocalMusic() {
    const self = this;
    wx.chooseMessageFile({
      count: 1, type: 'file',
      success(res) {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        if (self.bgmTracks.length >= 12) { self.showToast('本地曲目上限 12 首', 'warn'); return; }
        const fs = wx.getFileSystemManager();
        const dest = wx.env.USER_DATA_PATH + '/fx-bgm-' + Date.now() + '.mp3';
        try {
          try { fs.saveFileSync(f.path, dest); }
          catch (e) { fs.copyFileSync(f.path, dest); }
          const name = (f.name || '本地音乐').replace(/\.[^.]+$/, '').slice(0, 24);
          self.bgmTracks.push({ id: 'u' + Date.now(), src: dest, name, user: true });
          store.set(store.KEYS.music, self.bgmTracks.filter(x => x.user));
          self.bgmIdx = self.bgmTracks.length - 1;
          self.applyBgm();
          self.setData({ bgmTracks: self.markTracks() });
          self.showToast('已添加 · ' + name, 'ok');
        } catch (e) { self.showToast('这个音频没能保存', 'warn'); }
      },
      fail() { /* user cancelled */ }
    });
  }
});
