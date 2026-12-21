'use strict';

/**
 * 鉴权路由 /api/auth
 *   POST /register    注册（受 ALLOW_REGISTER 控制）
 *   POST /login       用户名 + 密码登录
 *   POST /workbuddy   WorkBuddy 单点登录（token 换取本地账号）
 *   GET  /me          校验当前 JWT，返回用户信息
 *
 * 成功统一返回 { token, user }，user 已剔除 pass_hash。
 */

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const db = require('./db');
const config = require('./config');
const { ok, fail } = require('./utils');
const { requireAuth } = require('./middleware');
const { REGIONS, regionName, regionValid } = require('./regions');

const BCRYPT_ROUNDS = 10;
const MIN_PASS_LEN = 4;

/** 把数据库里的 user 行脱敏（去掉密码哈希） */
function sanitizeUser(u) {
  if (!u) return null;
  const { pass_hash, ...rest } = u;
  rest.region = String(rest.region || '');
  rest.regionName = regionName(rest.region);
  return rest;
}

/** 签发 JWT（payload: { uid, username }） */
function signToken(uid, username) {
  return jwt.sign({ uid, username }, config.JWT_SECRET, { expiresIn: config.JWT_EXPIRES_IN });
}

/** 注册 */
router.post('/register', (req, res) => {
  if (config.ALLOW_REGISTER !== true) {
    return fail(res, 403, '当前服务已关闭公开注册');
  }
  const username = (req.body && req.body.username) || '';
  const password = (req.body && req.body.password) || '';
  if (!username || !password) {
    return fail(res, 400, '用户名与密码均不能为空');
  }
  if (password.length < MIN_PASS_LEN) {
    return fail(res, 400, '密码长度至少 ' + MIN_PASS_LEN + ' 位');
  }
  if (db.getUserByUsername(username)) {
    return fail(res, 409, '该用户名已被占用');
  }
  let passHash;
  try {
    passHash = bcrypt.hashSync(password, BCRYPT_ROUNDS);
  } catch (e) {
    return fail(res, 500, '密码加密失败');
  }
  const user = db.createUser(username, passHash, null);
  const token = signToken(user.id, user.username);
  return ok(res, { token, user: sanitizeUser(user) });
});

/** 实时查重：GET /check?username=xxx → {available:bool}。注册表单边输入边校验。 */
router.get('/check', (req, res) => {
  const username = String((req.query && req.query.username) || '').trim();
  if (!username) return ok(res, { available: false, reason: 'empty' });
  const taken = !!db.getUserByUsername(username);
  return ok(res, { available: !taken, username });
});

/** 登录 */
router.post('/login', (req, res) => {
  const username = (req.body && req.body.username) || '';
  const password = (req.body && req.body.password) || '';
  if (!username || !password) {
    return fail(res, 400, '用户名与密码均不能为空');
  }
  const user = db.getUserByUsername(username);
  if (!user) {
    return fail(res, 401, '用户名或密码错误');
  }
  let matched = false;
  try {
    matched = bcrypt.compareSync(password, user.pass_hash);
  } catch (e) {
    matched = false;
  }
  if (!matched) {
    return fail(res, 401, '用户名或密码错误');
  }
  const token = signToken(user.id, user.username);
  return ok(res, { token, user: sanitizeUser(user) });
});

/* =====================================================================
 * WorkBuddy 单点登录（OAuth 2.1 授权码流程）
 *
 *   1) 前端点「使用 WorkBuddy 登录」→ GET  /api/auth/workbuddy/start?redirect=<回跳页>
 *      服务端 302 到 https://www.workbuddy.cn/openapi/v2/authorize
 *   2) 用户在 WorkBuddy 侧登录并授权 → 回调 GET /api/auth/workbuddy/callback?code=&state=
 *   3) 服务端用 code + client_secret 换 access_token（POST /openapi/v2/token）
 *   4) 服务端带 Bearer 取用户资料（GET /openapi/v2/user/profile），
 *      用 token 响应里的 open_id 作为稳定主键，落库/复用本地账号
 *   5) 302 回前端页面并带一个一次性 ticket（3 分钟有效）
 *   6) 前端 POST /api/auth/workbuddy/exchange { ticket } 换到正式的本地 JWT
 *
 * 为什么要多一层 ticket：JWT 若直接出现在地址栏，会进浏览历史 / Referer。
 * ===================================================================== */

const crypto = require('crypto');

/** 取本次请求对外可达的源（兼容反代） */
function originOf(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0].trim();
  return proto + '://' + req.get('host');
}

/** 回调地址：优先生效环境变量（须与开放平台登记的完全一致），否则按请求推导 */
function redirectUriOf(req) {
  if (config.WORKBUDDY_REDIRECT_URI) return config.WORKBUDDY_REDIRECT_URI;
  return originOf(req) + '/api/auth/workbuddy/callback';
}

/** 回跳地址白名单校验：只允许同源，或 APP_ORIGIN 中显式列出的源 */
function isAllowedReturn(to, req) {
  if (!to) return false;
  let u;
  try { u = new URL(to); } catch (e) { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const self = new URL(originOf(req));
  if (u.host === self.host) return true;
  const list = String(config.APP_ORIGIN || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  return list.some(ori => {
    try { return new URL(ori).host === u.host; } catch (e) { return false; }
  });
}

/** 依据 WorkBuddy 返回的信息落库/复用本地账号 */
function upsertWbUser(openId, nickname) {
  const wbUid = String(openId);
  let user = db.getUserByWbUid(wbUid);
  if (user) return { user, isNew: false };

  // 用户名要求唯一且可读：wb_<openId 前 8 位>，冲突则逐步加长
  let base = 'wb_' + wbUid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
  if (!base || base === 'wb_') base = 'wb_' + crypto.randomBytes(4).toString('hex');
  let username = base;
  let n = 1;
  while (db.getUserByUsername(username)) {
    n += 1;
    if (n > 20) { username = base + '_' + crypto.randomBytes(2).toString('hex'); break; }
    username = base + '_' + n;
  }
  // WorkBuddy 登录不依赖密码，这里放随机占位哈希
  const passHash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), BCRYPT_ROUNDS);
  user = db.createUser(username, passHash, wbUid);
  return { user, isNew: true };
}

/** GET /auth/workbuddy/status —— 前端据此决定是否显示 WorkBuddy 按钮 */
router.get('/workbuddy/status', (req, res) => {
  return ok(res, {
    enabled: config.WORKBUDDY_READY,
    authorizeUrl: config.WORKBUDDY_READY ? config.WORKBUDDY_AUTHORIZE_URL : '',
    redirectUri: config.WORKBUDDY_READY ? redirectUriOf(req) : '',
    scope: config.WORKBUDDY_SCOPE
  });
});

/** GET /auth/workbuddy/start —— 302 到 WorkBuddy 授权页 */
router.get('/workbuddy/start', (req, res) => {
  if (!config.WORKBUDDY_READY) {
    return fail(res, 501, '服务端未配置 WorkBuddy 应用凭据（WORKBUDDY_CLIENT_ID / WORKBUDDY_CLIENT_SECRET）');
  }
  const back = isAllowedReturn(req.query.redirect, req) ? String(req.query.redirect) : originOf(req) + '/';
  // state 自带签名与有效期，无需服务端存 session（PHP 共享主机同样适用）
  const state = jwt.sign(
    { t: 'wb_state', r: back, n: crypto.randomBytes(8).toString('hex') },
    config.JWT_SECRET,
    { expiresIn: '10m' }
  );
  const u = new URL(config.WORKBUDDY_AUTHORIZE_URL);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', config.WORKBUDDY_CLIENT_ID);
  u.searchParams.set('redirect_uri', redirectUriOf(req));
  if (config.WORKBUDDY_SCOPE) u.searchParams.set('scope', config.WORKBUDDY_SCOPE);
  u.searchParams.set('state', state);
  res.redirect(302, u.toString());
});

/** GET /auth/workbuddy/callback —— 授权回调：换 token → 取资料 → 发 ticket → 跳回前端 */
router.get('/workbuddy/callback', async (req, res) => {
  if (!config.WORKBUDDY_READY) return fail(res, 501, '服务端未配置 WorkBuddy 应用凭据');

  const { code, state, error, error_description: errDesc } = req.query;

  // 先解 state，拿到回跳地址，后面无论成功失败都跳回前端并带错误码
  let back = '';
  try {
    const st = jwt.verify(String(state || ''), config.JWT_SECRET);
    if (st && st.t === 'wb_state' && isAllowedReturn(st.r, req)) back = st.r;
  } catch (e) { back = ''; }
  if (!back) back = originOf(req) + '/';

  const bounce = (extra) => {
    const u = new URL(back);
    Object.keys(extra).forEach(k => u.searchParams.set(k, extra[k]));
    return res.redirect(302, u.toString());
  };

  if (error) return bounce({ wb_error: String(error), wb_error_desc: String(errDesc || '') });
  if (!code) return bounce({ wb_error: 'missing_code' });

  try {
    // 1) code → access_token
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: String(code),
      redirect_uri: redirectUriOf(req),
      client_id: config.WORKBUDDY_CLIENT_ID,
      client_secret: config.WORKBUDDY_CLIENT_SECRET
    });
    const tr = await fetch(config.WORKBUDDY_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString()
    });
    const tj = await tr.json().catch(() => null);
    if (!tr.ok || !tj || !tj.access_token) {
      const msg = (tj && (tj.error_description || tj.error || tj.message)) || ('HTTP ' + tr.status);
      return bounce({ wb_error: 'token_failed', wb_error_desc: String(msg) });
    }

    // 2) 用户资料（拿昵称；主键用 open_id）
    let nickname = '';
    try {
      const pr = await fetch(config.WORKBUDDY_USERINFO_URL, {
        headers: { Authorization: 'Bearer ' + tj.access_token, Accept: 'application/json' }
      });
      if (pr.ok) {
        const pj = await pr.json();
        const profile = (pj && pj.data) || pj || {};
        nickname = profile.nickname || profile.name || '';
        if (!tj.open_id && profile.open_id) tj.open_id = profile.open_id;
      }
    } catch (e) { /* 资料接口失败不阻断登录：open_id 已够用 */ }

    if (!tj.open_id) return bounce({ wb_error: 'no_open_id' });

    // 3) 落库 + 一次性 ticket
    const { user, isNew } = upsertWbUser(tj.open_id, nickname);
    const ticket = jwt.sign(
      { t: 'wb_ticket', uid: user.id, u: user.username, n: isNew ? 1 : 0 },
      config.JWT_SECRET,
      { expiresIn: '3m' }
    );
    return bounce({ wb_ticket: ticket });
  } catch (e) {
    return bounce({ wb_error: 'exchange_error', wb_error_desc: String((e && e.message) || 'unknown') });
  }
});

/** POST /auth/workbuddy/exchange —— 用一次性 ticket 换正式 JWT */
router.post('/workbuddy/exchange', (req, res) => {
  const ticket = (req.body && req.body.ticket) || '';
  if (!ticket) return fail(res, 400, '缺少 ticket');
  let payload;
  try {
    payload = jwt.verify(ticket, config.JWT_SECRET);
  } catch (e) {
    return fail(res, 401, 'ticket 无效或已过期，请重新登录');
  }
  if (!payload || payload.t !== 'wb_ticket') return fail(res, 401, 'ticket 类型不正确');
  const user = db.getUserById(payload.uid);
  if (!user) return fail(res, 401, '用户不存在');
  const token = signToken(user.id, user.username);
  return ok(res, { token, user: sanitizeUser(user), isNew: !!payload.n });
});

/** POST /auth/workbuddy —— 兼容：直接拿 WorkBuddy access_token 换本地账号 */
router.post('/workbuddy', async (req, res) => {
  const token = (req.body && req.body.token) || '';
  if (!token) {
    return fail(res, 400, '缺少 WorkBuddy token');
  }
  if (!config.WORKBUDDY_USERINFO_URL) {
    return fail(res, 501, '服务端未配置 WorkBuddy 用户端点（WORKBUDDY_USERINFO_URL）');
  }

  let profile;
  try {
    const r = await fetch(config.WORKBUDDY_USERINFO_URL, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
    });
    if (!r.ok) {
      return fail(res, 401, 'WorkBuddy 令牌校验失败（HTTP ' + r.status + '）');
    }
    profile = await r.json();
  } catch (e) {
    return fail(res, 502, '无法连接 WorkBuddy 用户端点：' + (e && e.message ? e.message : 'unknown'));
  }

  const p = (profile && profile.data) || profile || {};
  // WorkBuddy 的稳定主键是 open_id
  const wbUid = p.open_id || p.openid || p.sub || p.uid || p.wb_uid;
  if (!wbUid) {
    return fail(res, 400, 'WorkBuddy 返回的用户信息缺少 open_id');
  }
  const nickname = p.nickname || p.name || p.username || '';
  const { user, isNew } = upsertWbUser(wbUid, nickname);
  const jwtToken = signToken(user.id, user.username);
  return ok(res, { token: jwtToken, user: sanitizeUser(user), isNew });
});

/** 校验当前 JWT，返回用户信息 */
router.get('/me', (req, res) => {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return fail(res, 401, '缺少令牌');
  let payload;
  try {
    payload = jwt.verify(m[1], config.JWT_SECRET);
  } catch (e) {
    return fail(res, 401, '令牌无效或已过期');
  }
  const user = db.getUserById(payload.uid);
  if (!user) return fail(res, 401, '用户不存在');
  return ok(res, { user: sanitizeUser(user) });
});

/** 地区：查询当前归属 + 全部可选地区 */
router.get('/region', requireAuth, (req, res) => {
  const user = db.getUserById(req.uid);
  if (!user) return fail(res, 401, '用户不存在');
  const code = String(user.region || '');
  return ok(res, { region: code, regionName: regionName(code), regions: REGIONS });
});

/** 地区：设置 / 更换 / 退出（region 传空串表示退出地区榜） */
router.post('/region', requireAuth, (req, res) => {
  const raw = req.body && req.body.region;
  const code = String(raw === undefined || raw === null ? '' : raw).toUpperCase().trim();
  if (code !== '' && !regionValid(code)) return fail(res, 400, '地区代码无效');
  db.setRegion(req.uid, code);
  return ok(res, { region: code, regionName: regionName(code), regions: REGIONS });
});

module.exports = router;
