'use strict';

/**
 * 服务端配置中心。
 * 所有配置项均来自 server/.env（由 dotenv 读取），未提供时使用下面的默认值。
 * 若 JWT_SECRET 缺失会直接抛错并退出，避免以「无密钥」状态运行导致令牌可被伪造。
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

// .env 文件固定位于 server/ 目录
const ENV_PATH = path.join(__dirname, '.env');
dotenv.config({ path: ENV_PATH });

/** 把 'true'/'false' 字符串安全地转成布尔 */
function toBool(v, def) {
  if (v === undefined || v === null || v === '') return def;
  return String(v).toLowerCase() === 'true';
}

// 自动创建数据目录（better-sqlite3 与 JSON 回退存储都依赖它）
const DATA_DIR = path.dirname(process.env.DB_PATH || path.join(__dirname, 'data', 'app.db'));
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch (e) {
  // 目录创建失败会在后续真正读写时报错，这里仅做尽力而为的预创建
}

const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || '';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '30d';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'app.db');
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const ALLOW_REGISTER = toBool(process.env.ALLOW_REGISTER, true);

// ---------------------------------------------------------------------
// WorkBuddy 单点登录（OAuth 2.1 授权码流程，官方开放平台）
//
// 端点已内置为官方默认值，正常无需修改：
//   授权页  GET  {base}/openapi/v2/authorize
//   换令牌  POST {base}/openapi/v2/token        （form-urlencoded）
//   用户资料 GET  {base}/openapi/v2/user/profile （Authorization: Bearer）
//
// 只需要在 WorkBuddy 开放平台（https://open.workbuddy.cn）创建第三方应用，
// 拿到 client_id / client_secret 填进 server/.env 即可；二者缺一不可。
// ---------------------------------------------------------------------
const WORKBUDDY_BASE = (process.env.WORKBUDDY_BASE || 'https://www.workbuddy.cn').replace(/\/+$/, '');
const WORKBUDDY_AUTHORIZE_URL = process.env.WORKBUDDY_AUTHORIZE_URL || (WORKBUDDY_BASE + '/openapi/v2/authorize');
const WORKBUDDY_TOKEN_URL = process.env.WORKBUDDY_TOKEN_URL || (WORKBUDDY_BASE + '/openapi/v2/token');
const WORKBUDDY_USERINFO_URL = process.env.WORKBUDDY_USERINFO_URL || (WORKBUDDY_BASE + '/openapi/v2/user/profile');
const WORKBUDDY_CLIENT_ID = process.env.WORKBUDDY_CLIENT_ID || '';
const WORKBUDDY_CLIENT_SECRET = process.env.WORKBUDDY_CLIENT_SECRET || '';
const WORKBUDDY_SCOPE = process.env.WORKBUDDY_SCOPE || 'user.profile.readable';
// 回调地址：必须在开放平台应用里登记，且与这里字节级一致。
// 留空则按请求的 host 自动推导为 <origin>/api/auth/workbuddy/callback。
const WORKBUDDY_REDIRECT_URI = process.env.WORKBUDDY_REDIRECT_URI || '';
// 允许回调后跳回的前端源（逗号分隔）；留空表示同源即可
const APP_ORIGIN = process.env.APP_ORIGIN || '';
// 只有 client_id + client_secret 都存在才算「已配置」，否则前端隐藏 WorkBuddy 按钮
const WORKBUDDY_READY = !!(WORKBUDDY_CLIENT_ID && WORKBUDDY_CLIENT_SECRET);

const APP_VERSION = process.env.APP_VERSION || '1.0.0';

// 硬性约束：JWT 密钥必须存在，否则整个鉴权形同虚设
if (!JWT_SECRET) {
  // eslint-disable-next-line no-console
  console.error(
    '[\x1b[31mFATAL\x1b[0m] 缺少 JWT_SECRET。\n' +
    '        请在 server/.env 中设置 JWT_SECRET（例如运行 `node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"` 生成），\n' +
    '        然后再启动服务。'
  );
  process.exit(1);
}

module.exports = {
  PORT,
  JWT_SECRET,
  JWT_EXPIRES_IN,
  DB_PATH,
  CORS_ORIGIN,
  ALLOW_REGISTER,
  WORKBUDDY_BASE,
  WORKBUDDY_AUTHORIZE_URL,
  WORKBUDDY_TOKEN_URL,
  WORKBUDDY_USERINFO_URL,
  WORKBUDDY_CLIENT_ID,
  WORKBUDDY_CLIENT_SECRET,
  WORKBUDDY_SCOPE,
  WORKBUDDY_REDIRECT_URI,
  WORKBUDDY_READY,
  APP_ORIGIN,
  APP_VERSION
};
