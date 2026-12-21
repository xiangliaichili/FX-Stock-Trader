'use strict';

/**
 * 排行榜 /api/leaderboard（公开可读，与 PHP 版 ?r=leaderboard 等价）
 *
 *   GET ?scope=all|region|team&region=GD&metric=roi|pnl|best&limit=50&withRegions=1
 *
 * - scope=region 且未传 region 时，登录用户自动用「我的地区」
 * - scope=team 走战队榜（按全队成员战绩合计排名）
 * - 带 Bearer 时额外返回 me（我的排名，可能不在前 limit 内）
 * - withRegions=1 时附带地区字典（前端缓存一次即可）
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const router = express.Router();

const db = require('./db');
const fxRate = db.fxRate;
const config = require('./config');
const { ok, fail } = require('./utils');
const { REGIONS, regionName } = require('./regions');

/** 可选鉴权：有有效 Bearer 返回 uid，否则 0（不阻断） */
function optionalUid(req) {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return 0;
  try {
    const p = jwt.verify(m[1], config.JWT_SECRET);
    return Number(p.uid) || 0;
  } catch (e) {
    return 0;
  }
}

router.get('/leaderboard', (req, res) => {
  const q = req.query || {};
  const scope = ['region', 'team'].indexOf(q.scope) >= 0 ? q.scope : 'all';
  let region = String(q.region || '').toUpperCase().trim();
  const metric = ['roi', 'pnl', 'best'].indexOf(q.metric) >= 0 ? q.metric : 'roi';
  let limit = parseInt(q.limit, 10);
  if (!limit || limit < 1) limit = 50;
  if (limit > 100) limit = 100;

  const meUid = optionalUid(req);
  let myRegion = '';
  if (meUid) {
    const u = db.getUserById(meUid);
    if (u) myRegion = String(u.region || '');
  }
  if (scope === 'region' && region === '') region = myRegion;

  const res2 = scope === 'team'
    ? db.teamLeaderboard(scope, region, metric, limit, meUid)
    : db.leaderboard(scope, region, metric, limit, meUid);

  const data = {
    scope,
    region,
    regionName: regionName(region),
    metric,
    limit,
    total: res2.total,
    rows: res2.rows,
    me: res2.me,
    myRegion,
    myRegionName: regionName(myRegion),
    myTeamId: res2.myTeamId || 0,
    maxTeamSize: 10,
    updatedAt: Date.now()
  };
  if (q.withRegions === '1' || q.withRegions === 'true') data.regions = REGIONS;
  return ok(res, data);
});

/* ------------------------------------------------------------------ */
/* 公开：某用户逐局对战明细（排行榜点击查看）                          */
/*   GET /api/records/detail?uid=<id>                                  */
/* ------------------------------------------------------------------ */
router.get('/records/detail', (req, res) => {
  const uid = parseInt(req.query.uid, 10);
  if (!uid || uid <= 0) return fail(res, 400, 'uid 无效');
  const u = db.getUserById(uid);
  if (!u) return fail(res, 404, '用户不存在');
  const rows = db.userRecords(uid).map((r, i) => {
    const rr = r || {};
    const cap = Number(rr.cap) || 0;
    const eq = Number(rr.equity) || 0;
    const ret = typeof rr.ret === 'number' ? rr.ret : (cap > 0 ? (eq - cap) / cap * 100 : 0);
    const trades = Number(rr.trades) || 0;
    const wins = Number(rr.wins) || 0;
    return {
      idx: i + 1,
      id: rr.id || '',
      ts: Number(rr.ts) || 0,
      win: rr.win === true || rr.win === 1,
      cap: Math.round(cap * 100) / 100,
      equity: Math.round(eq * 100) / 100,
      ret: Math.round(ret * 100) / 100,
      pnl: Math.round((eq - cap) * 100) / 100,
      trades: trades,
      wins: wins,
      winrate: trades > 0 ? Math.round(wins / trades * 100) : 0,
      forced: rr.forced || 0,
      lev: Number(rr.lev) || 0
    };
  });
  return ok(res, { uid, username: u.username, rows, count: rows.length });
});

/* ------------------------------------------------------------------ */
/* 公开：某日「排名第一」公示数据（用于进入网站时的弹幕）                */
/*   GET /api/champion?date=yesterday|today                            */
/* ------------------------------------------------------------------ */
router.get('/champion', (req, res) => {
  const dateRaw = String(req.query.date || 'yesterday').toLowerCase();
  const date = (dateRaw === 'today') ? 'today' : 'yesterday';
  const now = Date.now();

  let endMs, dateStr;
  if (date === 'today') {
    endMs = now;
    dateStr = new Date().toISOString().slice(0, 10); // YYYY-MM-DD（UTC，足够做缓存 key）
  } else {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    endMs = d.getTime() - 1; // 昨日 23:59:59.999（本地时区）
    const y = new Date(d.getTime() - 86400000);
    dateStr = y.toISOString().slice(0, 10);
  }

  const cached = db.getChampion(dateStr);
  if (cached) {
    return ok(res, { date: dateStr, label: date, champion: cached, cached: true });
  }

  const row = db.championAsOf('all', '', 'roi', endMs);
  if (!row) {
    return ok(res, { date: dateStr, label: date, champion: null });
  }
  const rate = fxRate(row.n, row.pnl, row.roi, row.best, row.winrate, row.lastAt, now);
  const champ = {
    scope: 'all',
    metric: 'roi',
    uid: Number(row.uid),
    name: row.username,
    pnl: row.pnl,
    roi: row.roi,
    best: row.best,
    winrate: row.winrate,
    n: row.n,
    grade: rate.grade,
    score: rate.score
  };
  db.setChampion(dateStr, champ);
  return ok(res, { date: dateStr, label: date, champion: champ, cached: false });
});

module.exports = router;
