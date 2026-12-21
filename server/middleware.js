'use strict';

/**
 * 鉴权中间件：解析 Authorization: Bearer <jwt>，
 * 校验通过后将用户 id 注入 req.uid，否则返回 401。
 */

const jwt = require('jsonwebtoken');
const config = require('./config');
const { fail } = require('./utils');

function requireAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) {
    return fail(res, 401, 'invalid token');
  }
  try {
    const payload = jwt.verify(m[1], config.JWT_SECRET);
    req.uid = payload.uid;
    req.username = payload.username;
    next();
  } catch (e) {
    return fail(res, 401, 'invalid token');
  }
}

module.exports = { requireAuth };
