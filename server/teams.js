'use strict';

/**
 * 战队（team）路由，与 PHP 版 php-server/api/lib/teams.php 等价。
 *
 * 规则：
 *   - 一人同一时间只能加入 1 支战队；每支战队最多 10 人（MAX_MEMBERS）
 *   - 创建者自动成为队长，6 位免混淆邀请码，可分享邀请链接
 *   - 队长可改名 / 踢人 / 转让队长 / 解散；成员可随时退出
 *   - 战队榜按「全体成员战绩合计」排名，地区归属动态取队长所在省份
 *
 *   GET    /api/team            我的战队（含成员与战绩汇总；未加入返回 team=null）
 *   POST   /api/team            创建 {name}
 *   POST   /api/team/join       加入 {code}
 *   POST   /api/team/leave      退出
 *   POST   /api/team/kick       踢人 {uid}
 *   POST   /api/team/rename     改名 {name}
 *   POST   /api/team/transfer   转让队长 {uid}
 *   POST   /api/team/disband    解散
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();

const db = require('./db');
const { ok, fail } = require('./utils');
const { requireAuth } = require('./middleware');
const { regionName } = require('./regions');

const MAX_MEMBERS = 10;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 按字符数计长（中文算 1） */
function strLen(s) {
  return Array.from(String(s)).length;
}

/** 校验战队名：2–16 字符，禁止控制字符与 HTML/JSON 敏感符号 */
function nameErr(name) {
  if (!name) return '战队名不能为空';
  const len = strLen(name);
  if (len < 2) return '战队名至少 2 个字符';
  if (len > 16) return '战队名最多 16 个字符';
  if (/[\x00-\x1f\x7f<>&"'\\]/.test(name)) return '战队名包含不允许的字符';
  return '';
}

/** 生成 6 位邀请码（去掉易混淆的 I/O/0/1） */
function newCode() {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    if (!db.teamGetByCode(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

/** 邀请链接：同源优先，多端壳（file://）时回退到相对路径 */
function inviteUrl(req, code) {
  const host = req.headers.host || '';
  if (!host) return '/?team=' + encodeURIComponent(code);
  return req.protocol + '://' + host + '/?team=' + encodeURIComponent(code);
}

/** 我的战队完整视图（直接写响应） */
function sendPayload(req, res, uid) {
  const team = db.teamGetByUser(uid);
  if (!team) return ok(res, { team: null, maxMembers: MAX_MEMBERS });

  const tid = Number(team.id);
  const members = db.teamMembers(tid);
  const stats = db.userStats();

  // 战队汇总 & 名次：复用战队榜聚合，保证与榜单数字一致
  const lb = db.teamLeaderboard('all', '', 'roi', 10000, uid);
  let teamStats = null;
  let teamRank = 0;
  for (const row of lb.rows) {
    if (Number(row.tid) === tid) { teamStats = row; teamRank = row.rank; break; }
  }
  if (!teamStats && lb.me && Number(lb.me.tid) === tid) { teamStats = lb.me; teamRank = lb.me.rank; }

  let ownerName = '';
  let myRole = 'member';
  let ownerRegion = '';
  const outMembers = members.map(m => {
    const st = stats[m.uid] || null;
    if (m.role === 'owner') { ownerName = m.username; ownerRegion = m.region; }
    if (Number(m.uid) === Number(uid)) myRole = m.role;
    return {
      uid: m.uid,
      username: m.username,
      role: m.role,
      region: m.region,
      regionName: regionName(m.region),
      joinedAt: m.joinedAt,
      n: st ? st.n : 0,
      pnl: st ? st.pnl : 0,
      roi: st ? st.roi : 0,
      best: st ? st.best : 0,
      winrate: st ? st.winrate : 0
    };
  });

  return ok(res, {
    team: {
      id: tid,
      name: team.name,
      code: team.invite_code,
      ownerUid: Number(team.owner_uid),
      ownerName,
      createdAt: Number(team.created_at),
      memberCount: outMembers.length,
      maxMembers: MAX_MEMBERS,
      myRole,
      region: ownerRegion,
      regionName: regionName(ownerRegion),
      rank: teamRank,
      stats: teamStats ? {
        n: teamStats.n,
        pnl: teamStats.pnl,
        roi: teamStats.roi,
        best: teamStats.best,
        winrate: teamStats.winrate
      } : { n: 0, pnl: 0, roi: 0, best: 0, winrate: 0 }
    },
    members: outMembers,
    maxMembers: MAX_MEMBERS,
    inviteUrl: inviteUrl(req, team.invite_code)
  });
}

/* ---------------------------- 查看 ---------------------------- */
router.get('/', requireAuth, (req, res) => sendPayload(req, res, req.uid));

/* ---------------------- 公开：取某战队成员（排行榜跨队详情用） ---------------------- */
router.get('/members', (req, res) => {
  const tid = Number(req.query.tid) || 0;
  if (!tid) return fail(res, 400, 'tid 无效');
  const team = db.teamGetById(tid);
  if (!team) return fail(res, 404, '战队不存在');
  const members = db.teamMembers(tid).map(m => ({
    uid: m.uid, username: m.username, role: m.role
  }));
  return ok(res, { tid, name: team.name, ownerUid: Number(team.owner_uid), members });
});

/* ---------------------------- 创建 ---------------------------- */
router.post('/', requireAuth, (req, res) => {
  const name = String((req.body && req.body.name) || '').trim();
  const err = nameErr(name);
  if (err) return fail(res, 400, err);
  if (db.teamGetByUser(req.uid)) return fail(res, 409, '你已经在一支战队里了，请先退出');
  if (db.teamGetByName(name)) return fail(res, 409, '这个战队名已经被占用了，换一个');

  const team = db.teamCreate(name, newCode(), req.uid);
  if (!team) return fail(res, 500, '创建战队失败');
  return sendPayload(req, res, req.uid);
});

/* ---------------------------- 加入 ---------------------------- */
router.post('/join', requireAuth, (req, res) => {
  const code = String((req.body && req.body.code) || '').toUpperCase().trim();
  if (!code) return fail(res, 400, '请输入邀请码');
  if (db.teamGetByUser(req.uid)) return fail(res, 409, '你已经在一支战队里了，请先退出');

  const team = db.teamGetByCode(code);
  if (!team) return fail(res, 404, '邀请码无效，请向队长确认');
  if (db.teamCountMembers(team.id) >= MAX_MEMBERS) {
    return fail(res, 409, '这支战队已满 ' + MAX_MEMBERS + ' 人');
  }
  db.teamAddMember(team.id, req.uid, 'member');
  return sendPayload(req, res, req.uid);
});

/* ---------------------------- 退出 ---------------------------- */
router.post('/leave', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入任何战队');
  const tid = Number(team.id);

  if (Number(team.owner_uid) === Number(req.uid)) {
    if (db.teamCountMembers(tid) > 1) {
      return fail(res, 409, '你是队长，请先把队长转让给队友，或直接解散战队');
    }
    db.teamDelete(tid);
    return ok(res, { team: null, disbanded: true, maxMembers: MAX_MEMBERS });
  }
  db.teamRemoveMember(tid, req.uid);
  return ok(res, { team: null, maxMembers: MAX_MEMBERS });
});

/* ---------------------------- 踢人 ---------------------------- */
router.post('/kick', requireAuth, (req, res) => {
  const target = Number(req.body && req.body.uid) || 0;
  if (!target) return fail(res, 400, '缺少成员 uid');
  if (target === Number(req.uid)) return fail(res, 400, '不能把自己踢出战队，请用「退出战队」');

  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入任何战队');
  if (Number(team.owner_uid) !== Number(req.uid)) return fail(res, 403, '只有队长可以踢人');
  if (!db.teamRemoveMember(Number(team.id), target)) return fail(res, 404, '该成员不在这支战队里');
  return sendPayload(req, res, req.uid);
});

/* ---------------------------- 改名 ---------------------------- */
router.post('/rename', requireAuth, (req, res) => {
  const name = String((req.body && req.body.name) || '').trim();
  const err = nameErr(name);
  if (err) return fail(res, 400, err);

  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入任何战队');
  if (Number(team.owner_uid) !== Number(req.uid)) return fail(res, 403, '只有队长可以改名');
  if (team.name === name) return sendPayload(req, res, req.uid);

  const other = db.teamGetByName(name);
  if (other && Number(other.id) !== Number(team.id)) return fail(res, 409, '这个战队名已经被占用了');
  db.teamRename(Number(team.id), name);
  return sendPayload(req, res, req.uid);
});

/* ---------------------------- 转让队长 ---------------------------- */
router.post('/transfer', requireAuth, (req, res) => {
  const target = Number(req.body && req.body.uid) || 0;
  if (!target) return fail(res, 400, '缺少成员 uid');
  if (target === Number(req.uid)) return fail(res, 400, '你已经是队长了');

  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入任何战队');
  if (Number(team.owner_uid) !== Number(req.uid)) return fail(res, 403, '只有队长可以转让');

  const found = db.teamMembers(Number(team.id)).some(m => Number(m.uid) === target);
  if (!found) return fail(res, 404, '该成员不在这支战队里');

  db.teamSetOwner(Number(team.id), target);
  return sendPayload(req, res, req.uid);
});

/* ---------------------------- 解散 ---------------------------- */
router.post('/disband', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入任何战队');
  if (Number(team.owner_uid) !== Number(req.uid)) return fail(res, 403, '只有队长可以解散战队');
  db.teamDelete(Number(team.id));
  return ok(res, { team: null, disbanded: true, maxMembers: MAX_MEMBERS });
});

/* ===================== 战队操盘房（rooms） ===================== */

/** 按资金模式计算每个成员被分配的初始资金。 */
function roomComputeAllocations(mode, total, members, custom) {
  const alloc = {};
  if (mode === 'custom' && custom && Object.keys(custom).length > 0) {
    // 逐人分配：用各自填的金额
    members.forEach(m => {
      let v = Number(custom[m.uid]);
      if (!isFinite(v)) v = 0;
      alloc[m.uid] = v > 0 ? Math.round(v * 100) / 100 : 0;
    });
  } else if (mode === 'pool') {
    // 一起用总金额：每人都拿到完整的总金额去操盘（共享同一资金池）
    members.forEach(m => { alloc[m.uid] = Math.round(total * 100) / 100; });
  } else {
    // 平分：总额按人数均分
    const per = members.length > 0 ? Math.round((total / members.length) * 100) / 100 : 0;
    members.forEach(m => { alloc[m.uid] = per; });
  }
  return alloc;
}

/** 组装房间视图：成员 + 实时净值心跳 + 团队合计。 */
function roomBuildView(req, res, uid) {
  const team = db.teamGetByUser(uid);
  if (!team) return ok(res, { room: null, members: [], teamName: '' });
  const tid = Number(team.id);
  const room = db.roomGetByTeam(tid);
  if (!room) {
    return ok(res, {
      room: null,
      members: [],
      teamName: team.name,
      myRole: Number(team.owner_uid) === Number(uid) ? 'owner' : 'member'
    });
  }
  const members = db.teamMembers(tid);
  let alloc = {};
  try { alloc = JSON.parse(room.allocations || '{}') || {}; } catch (e) { alloc = {}; }
  const presence = db.roomPresence(room.id) || {};
  const stats = db.userStats() || {};

  const outMembers = members.map(m => {
    const muid = Number(m.uid);
    const cap = Number(alloc[muid]) || 0;
    const pres = presence[muid] || null;
    const equity = pres ? Number(pres.equity) || 0 : 0;
    const pnlPct = cap > 0 ? (equity - cap) / cap * 100 : 0;
    const st = stats[muid] || null;
    return {
      uid: muid,
      username: m.username,
      role: m.role,
      cap: Math.round(cap * 100) / 100,
      equity: Math.round(equity * 100) / 100,
      online: !!pres,
      pnlPct: Math.round(pnlPct * 100) / 100,
      updatedAt: pres ? Number(pres.updatedAt) : 0,
      n: st ? st.n : 0,
      roi: st ? st.roi : 0
    };
  });

  const teamEquity = outMembers.reduce((s, m) => s + m.equity, 0);
  // 团队总资金：pool 模式是「共享一整个资金池」，显示总额而非 总额×人数
  const teamCapital = (room.mode === 'pool')
    ? (Math.round((Number(room.total) || 0) * 100) / 100)
    : outMembers.reduce((s, m) => s + m.cap, 0);

  return ok(res, {
    room: {
      id: Number(room.id),
      teamId: tid,
      mode: room.mode,
      total: Number(room.total) || 0,
      status: room.status,
      captainUid: Number(room.captain_uid),
      createdAt: Number(room.created_at)
    },
    members: outMembers,
    teamEquity: Math.round(teamEquity * 100) / 100,
    teamCapital: Math.round(teamCapital * 100) / 100,
    myCap: Number(alloc[Number(uid)]) || 0,
    myRole: Number(team.owner_uid) === Number(uid) ? 'owner' : 'member',
    teamName: team.name
  });
}

/* ---------------------- 队长建房（每队仅一个） ---------------------- */
router.post('/room/create', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入战队');
  if (Number(team.owner_uid) !== Number(req.uid)) return fail(res, 403, '只有队长可以创建操盘房');
  if (db.roomGetByTeam(Number(team.id))) return fail(res, 409, '本战队已有一个操盘房，请先关闭或直接使用');

  let mode = String((req.body && req.body.mode) || 'split').toLowerCase();
  if (!['split', 'pool', 'custom'].includes(mode)) mode = 'split';
  const total = Number((req.body && req.body.total) || 0);
  if (!(total > 0)) return fail(res, 400, '请设置大于 0 的总金额');
  if (total > 1e12) return fail(res, 400, '金额过大');

  const members = db.teamMembers(Number(team.id));
  const alloc = roomComputeAllocations(mode, total, members, (req.body && req.body.allocations) || {});
  db.roomCreate(Number(team.id), req.uid, mode, total, alloc, 'open');
  return roomBuildView(req, res, req.uid);
});

/* ---------------------- 查看本战队操盘房 ---------------------- */
router.get('/room/info', requireAuth, (req, res) => roomBuildView(req, res, req.uid));

/* ---------------------- 队长调整资金模式/总额/分配/开关 ---------------------- */
router.post('/room/update', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入战队');
  if (Number(team.owner_uid) !== Number(req.uid)) return fail(res, 403, '只有队长可以调整操盘房');
  const room = db.roomGetByTeam(Number(team.id));
  if (!room) return fail(res, 404, '操盘房不存在');

  let mode = String((req.body && req.body.mode) || room.mode).toLowerCase();
  if (!['split', 'pool', 'custom'].includes(mode)) mode = room.mode;
  let total = Number((req.body && req.body.total) || room.total);
  if (!(total > 0)) total = Number(room.total) || 0;
  let status = String((req.body && req.body.status) || room.status).toLowerCase();
  if (!['open', 'closed'].includes(status)) status = room.status;

  const members = db.teamMembers(Number(team.id));
  let custom = (req.body && req.body.allocations) || null;
  if (custom && typeof custom !== 'object') custom = null;
  let prevAlloc = {};
  try { prevAlloc = JSON.parse(room.allocations || '{}') || {}; } catch (e) { prevAlloc = {}; }
  const alloc = roomComputeAllocations(mode, total, members, custom || prevAlloc);
  db.roomUpdate(Number(room.id), mode, total, alloc, status);
  return roomBuildView(req, res, req.uid);
});

/* ---------------------- 聊天：拉取（?since= 增量） ---------------------- */
router.get('/room/chat', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入战队');
  const room = db.roomGetByTeam(Number(team.id));
  if (!room) return fail(res, 404, '操盘房不存在');
  const since = Number(req.query.since) || 0;
  return ok(res, { messages: db.roomMessages(room.id, since) });
});

/* ---------------------- 聊天：发送 ---------------------- */
router.post('/room/chat/send', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入战队');
  const room = db.roomGetByTeam(Number(team.id));
  if (!room) return fail(res, 404, '操盘房不存在');
  let text = String((req.body && req.body.text) || '').trim();
  if (!text) return fail(res, 400, '消息不能为空');
  if (Array.from(text).length > 500) text = Array.from(text).slice(0, 500).join('');
  const u = db.getUserById(req.uid);
  const msg = db.roomMessageAdd(room.id, req.uid, u ? u.username : '', text);
  return ok(res, { message: msg });
});

/* ---------------------- 游戏内实时净值心跳 ---------------------- */
router.post('/room/heartbeat', requireAuth, (req, res) => {
  const team = db.teamGetByUser(req.uid);
  if (!team) return fail(res, 404, '你还没有加入战队');
  const room = db.roomGetByTeam(Number(team.id));
  if (!room) return fail(res, 404, '操盘房不存在');
  const equity = Number((req.body && req.body.equity) || 0);
  const capital = Number((req.body && req.body.capital) || 0);
  db.roomHeartbeat(room.id, req.uid, equity, capital);
  return ok(res, { ok: true });
});

module.exports = router;
module.exports.MAX_MEMBERS = MAX_MEMBERS;
