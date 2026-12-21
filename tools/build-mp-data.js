/* Extract the rule data from the original game.js into miniprogram/core/data.js.
   Keeps every news headline, story paragraph and guide step byte-for-byte. */
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../_ref/game.js');
const OUT = path.resolve(__dirname, '../miniprogram/core/data.js');
const text = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');

function between(from, to) {
  const a = text.indexOf(from);
  if (a < 0) throw new Error('marker not found: ' + from);
  const b = text.indexOf(to, a);
  if (b < 0) throw new Error('end marker not found: ' + to);
  return text.slice(a, b).trim();
}

const symbols = between('const SYMBOLS = {', '/* ============================================================\n   新闻库');
const news = between('const NEWS_BANK = {', '/* ============================================================\n   全局状态');
const sources = between('const SOURCES = {', 'function pushNews');
// STORY_DEFS keeps its original closures. A module-local `S` plus small proxies
// let cond/reward/choices[].run execute verbatim against the live engine state.
const stories = between('const STORY_DEFS = [', 'const STORY_MAP = {};');
const guide = between('const GUIDE_STEPS = [', 'let guideOn = false;');

const out = `'use strict';
/* 规则数据：由 tools/build-mp-data.js 从原站 game.js 自动提取，请勿手改。 */

// 剧情条件/奖励/选项直接引用原站写法的全局 S 与渲染函数；这里提供同作用域桥接。
const { money } = require('./format.js');
let S = null;
let BRIDGE = {};
function setS(v) { S = v; }
function setBridge(v) { BRIDGE = v; }
function recalc() { if (BRIDGE.recalc) BRIDGE.recalc(); }
function closePosition(id) { if (BRIDGE.closePosition) BRIDGE.closePosition(id); }
function renderHUD() { /* no-op on mini-program: snapshot() renders */ }
function renderLevers() { /* no-op */ }
function renderBanner() { /* no-op */ }
function toast(msg, kind) { if (BRIDGE.toast) BRIDGE.toast(msg, kind); }

${symbols}

${news}

${sources}

${stories}

const STORY_MAP = {};
STORY_DEFS.forEach(d => { STORY_MAP[d.id] = d; });

${guide}

module.exports = {
  SYMBOLS, SYM_KEYS, notionalPerLot,
  NEWS_BANK, MAG, SOURCES, SOURCE_POOL,
  STORY_DEFS, STORY_MAP, GUIDE_STEPS,
  setS, setBridge
};
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out, 'utf8');
console.log('[FX] core/data.js generated:', out.length, 'bytes');
