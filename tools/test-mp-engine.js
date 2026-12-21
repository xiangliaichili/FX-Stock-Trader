/* Node-side logic smoke test for the mini-program engine (mocks wx storage). */
'use strict';
const mem = {};
global.wx = {
  getStorageSync: k => (k in mem ? mem[k] : ''),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: k => { delete mem[k]; }
};

const E = require('../miniprogram/core/engine.js');
const logs = { toast: [], pnl: [], story: [], end: [] };
E.setHandlers({
  toast: (m, k) => logs.toast.push(k + ':' + m),
  pnl: p => logs.pnl.push(p.value),
  story: s => { logs.story.push(s.id); E.closeStory(); },
  end: r => logs.end.push(r.title)
});

E.ledSeed();
E.init(20000, 100, 400);
let snap = E.snapshot();
console.log('INIT', snap.equity, 'tabs', snap.tabs.length, 'levs', snap.levList.length, 'news', snap.news.length);

let buys = 0, sells = 0, errors = [];
for (let i = 0; i < 900; i++) {
  if (i === 5) { E.openPosition(1); buys++; }
  if (i === 40) { E.setSymbol('XAUUSD'); }
  if (i === 60) { E.setLev(20); }
  if (i === 80) { E.openPosition(-1); sells++; }
  if (i === 140 && E.state.positions.length) {
    E.closePosition(E.state.positions[0].id, false, E.state.positions[0].lots / 2);
  }
  if (i === 200 && E.state.positions.length) E.forceCloseAll('test');
  if (i === 260 && E.state.pending) E.useInsider();
  E.tick();
  const s = E.snapshot();
  if (!s || !isFinite(E.state.equity) || !isFinite(E.state.px || 0)) {
    errors.push('tick ' + i + ' bad equity ' + E.state.equity);
    break;
  }
  if (E.state.phase === 'over') break;
}

snap = E.snapshot();
console.log('AFTER', 'equity', snap.equity, 'phase', E.state.phase,
  'positions', snap.posCount, 'news', snap.news.length,
  'trades', E.state.stats.trades, 'ticks', E.state.tickCount);
console.log('STORIES', logs.story.length, logs.story.slice(0, 6).join(','));
console.log('PNL FLASH', logs.pnl.length, 'END', logs.end.length, 'TOASTS', logs.toast.length);
console.log('CHART', E.chartData().candles.length, 'candles');
console.log('HISTORY', JSON.stringify(E.historyBadge()), 'records', E.historyView().count);

// save / resume round trip
E.init(20000, 100, 400);
for (let i = 0; i < 30; i++) E.tick();
E.openPosition(1);
const ok = E.saveProgress();
const save = E.loadSave();
console.log('SAVE', ok, !!save, E.saveSummary().text);
E.resume(save);
console.log('RESUME', E.snapshot().equity, E.snapshot().posCount);

// export helpers
console.log('EXPORT CSV', !!E.exportCsvText(), 'RESULT', !!E.exportResultText());

if (errors.length) { console.error('FAIL', errors); process.exit(1); }
if (snap.tabs.length !== 4 || !logs.story.length) {
  console.error('FAIL: expected four symbols and at least one story trigger');
  process.exit(1);
}
console.log('MP ENGINE SMOKE PASSED');
