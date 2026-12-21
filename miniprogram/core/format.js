'use strict';
/* 与原站 game.js 一致的数字/日期/导出格式，改用不依赖 toLocaleString 的实现。 */

function group(v, d) {
  const n = Math.abs(Number(v) || 0).toFixed(d);
  const parts = n.split('.');
  return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (parts[1] ? '.' + parts[1] : '');
}
function money(n, d) { return (n < 0 ? '-$' : '$') + group(n, d === undefined ? 2 : d); }
function signed(n, d) { return (n >= 0 ? '+$' : '-$') + group(n, d === undefined ? 2 : d); }
function kmb(n) {
  if (Math.abs(n) >= 1000000) return (n / 1000000).toFixed(2) + 'M';
  if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + 'K';
  return (Number(n) || 0).toFixed(0);
}
function pad2(n) { return String(n).padStart(2, '0'); }
function pad(s, n) {
  s = String(s);
  let len = 0;
  for (const ch of s) len += ch.charCodeAt(0) > 255 ? 2 : 1;
  return s + ' '.repeat(Math.max(1, n - len));
}
function recDate(ts, withYear) {
  const d = new Date(ts);
  const md = pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  return withYear ? d.getFullYear() + '-' + md : md;
}
function recStamp() {
  const d = new Date();
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}
function recPace(ms) { return ms >= 500 ? '舒缓' : ms <= 300 ? '紧凑' : '标准'; }
function recWinRate(r) { return r.trades ? Math.round(r.wins / r.trades * 100) : 0; }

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

function recordsCsv(list, st) {
  const head = ['时间', '结局', '入场资金', '最终净值', '收益率%', '交易笔数', '胜率%',
    '最大单笔盈利', '最大回撤%', '点差+滑点', '被强平', '杠杆上限', '行情节奏', '累计盈亏USD'];
  const rows = list.map(r => [
    recDate(r.ts, true), r.win ? '主动退场' : '强制清算', r.cap, r.equity, r.ret.toFixed(2),
    r.trades, recWinRate(r), r.bestWin, r.maxDD.toFixed(1), r.cost, r.forced, r.lev, recPace(r.ms), ''
  ]);
  rows.push(['合计 ' + st.n + ' 局', '', st.cap, '', st.roi.toFixed(2), st.trades,
    st.n ? Math.round(st.wins / st.n * 100) : 0, '', '', '', '', '', '', st.pnl.toFixed(2)]);
  return '\ufeff' + [head].concat(rows).map(a => a.join(',')).join('\r\n');
}

module.exports = {
  money, signed, kmb, pad2, recDate, recStamp, recPace, recWinRate,
  resultSheet, recordsCsv
};
