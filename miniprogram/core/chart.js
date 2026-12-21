'use strict';
/* K 线绘制：使用小程序 canvas 2d，接口与 Web Canvas 对齐。
   中国习惯：涨红 #ff4d63，跌绿 #25d68c。 */

const COL = {
  bg: '#0a0f18', grid: '#1a2331', text: '#5a6a80',
  up: '#ff4d63', down: '#25d68c', gold: '#f2b544',
  blue: '#4d9cff', orange: '#ff8c42'
};

function draw(ctx, w, h, data) {
  if (!ctx || !data || !data.candles || !data.candles.length || w <= 0 || h <= 0) return;
  const padL = 8, padR = 58, padT = 12, padB = 18;
  const cw = w - padL - padR, ch = h - padT - padB;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, w, h);

  const cs = data.candles;
  let hi = -Infinity, lo = Infinity;
  cs.forEach(c => { if (c.h > hi) hi = c.h; if (c.l < lo) lo = c.l; });
  const extra = [data.price];
  data.lines.forEach(l => extra.push(l.price));
  if (data.lq && isFinite(data.lq.price)) extra.push(data.lq.price);
  extra.forEach(v => { if (v > hi) hi = v; if (v < lo) lo = v; });
  const span = Math.max(hi - lo, Math.pow(10, -data.digits) * 20);
  hi += span * 0.08; lo -= span * 0.08;
  const y = v => padT + (hi - v) / (hi - lo) * ch;
  const x = i => padL + (i + 0.5) * cw / cs.length;
  const bw = Math.max(2, Math.min(9, cw / cs.length * 0.62));

  // 网格 + 价格刻度
  ctx.lineWidth = 1;
  ctx.font = '10px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const py = padT + ch * i / 4;
    const pv = hi - (hi - lo) * i / 4;
    ctx.strokeStyle = COL.grid;
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + cw, py); ctx.stroke();
    ctx.fillStyle = COL.text;
    ctx.fillText(pv.toFixed(data.digits), padL + cw + 6, py);
  }

  // 蜡烛
  cs.forEach((c, i) => {
    const rise = c.c >= c.o;
    const color = rise ? COL.up : COL.down;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    const cx = x(i);
    ctx.beginPath();
    ctx.moveTo(Math.round(cx) + 0.5, y(c.h));
    ctx.lineTo(Math.round(cx) + 0.5, y(c.l));
    ctx.stroke();
    const yo = y(c.o), yc = y(c.c);
    const top = Math.min(yo, yc), bh = Math.max(1.5, Math.abs(yc - yo));
    ctx.fillRect(cx - bw / 2, top, bw, bh);
  });

  // 持仓成本线
  data.lines.forEach(l => {
    const py = y(l.price);
    if (py < padT || py > padT + ch) return;
    ctx.strokeStyle = COL.blue;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + cw, py); ctx.stroke();
  });

  // 强平线
  if (data.lq && isFinite(data.lq.price)) {
    const py = y(data.lq.price);
    if (py >= padT && py <= padT + ch) {
      ctx.strokeStyle = COL.orange;
      ctx.setLineDash([6, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + cw, py); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COL.orange;
      ctx.fillRect(padL + cw + 2, py - 8, 54, 16);
      ctx.fillStyle = '#070a10';
      ctx.fillText('强平 ' + data.lq.price.toFixed(data.digits), padL + cw + 5, py);
    }
  }

  // 最新价
  const py = y(data.price);
  ctx.strokeStyle = COL.gold;
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + cw, py); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = COL.gold;
  ctx.fillRect(padL + cw + 2, py - 9, 54, 18);
  ctx.fillStyle = '#070a10';
  ctx.fillText(data.price.toFixed(data.digits), padL + cw + 5, py);

  // 右下角标记
  ctx.fillStyle = data.shock ? COL.gold : COL.text;
  ctx.fillText(data.shock ? '● SHOCK' : '● LIVE', padL + 4, h - 10);
}

function drawSpark(ctx, w, h, curve) {
  if (!ctx || !curve || curve.length < 2 || w <= 0 || h <= 0) return;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0d131e';
  ctx.fillRect(0, 0, w, h);
  let hi = 0, lo = 0;
  curve.forEach(v => { if (v > hi) hi = v; if (v < lo) lo = v; });
  const span = Math.max(hi - lo, 1);
  const y = v => h - 8 - (v - lo) / span * (h - 16);
  const x = i => 6 + i * (w - 12) / (curve.length - 1);

  ctx.strokeStyle = '#243146';
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(w, y(0)); ctx.stroke();
  ctx.setLineDash([]);

  const last = curve[curve.length - 1];
  const color = last >= 0 ? COL.up : COL.down;
  ctx.beginPath();
  ctx.moveTo(x(0), y(0));
  curve.forEach((v, i) => { if (i) ctx.lineTo(x(i), y(v)); });
  ctx.lineTo(x(curve.length - 1), y(0));
  ctx.closePath();
  ctx.fillStyle = last >= 0 ? 'rgba(255,77,99,.14)' : 'rgba(37,214,140,.14)';
  ctx.fill();

  ctx.beginPath();
  curve.forEach((v, i) => { if (i === 0) ctx.moveTo(x(i), y(v)); else ctx.lineTo(x(i), y(v)); });
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x(curve.length - 1), y(last), 3, 0, Math.PI * 2);
  ctx.fill();
}

module.exports = { draw, drawSpark };
