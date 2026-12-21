'use strict';

/**
 * F/X PROTOCOL 云端服务入口。
 *
 * 职责：
 *   - 启用 CORS、JSON 解析
 *   - 挂载 /api/auth、/api/data、/api/config 路由
 *   - 静态托管 app/ 目录（同源部署时前端走这里）
 *   - 非 /api 且非真实静态文件时回退到 app/index.html（SPA 回退）
 *   - 404 与全局错误处理
 */

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const config = require('./config');
const { ok, fail } = require('./utils');

const app = express();

/* ---------------- 中间件 ---------------- */
// CORS：'*' 表示放开所有来源（开发/同源方便），否则按逗号分隔白名单
const corsOptions = config.CORS_ORIGIN === '*'
  ? { origin: true }
  : { origin: config.CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean) };
app.use(cors(corsOptions));
app.use(express.json({ limit: '8mb' }));

/* ---------------- 路由 ---------------- */
const authRouter = require('./auth');
const dataRouter = require('./data');
const leaderboardRouter = require('./leaderboard');
const teamRouter = require('./teams');

app.use('/api/auth', authRouter); // 鉴权相关（含 /me、/region）
app.use('/api/data', dataRouter); // 业务数据（需登录）
app.use('/api/team', teamRouter); // 战队（需登录；一人一队、最多 10 人）
app.use('/api', leaderboardRouter); // 排行榜（公开可读，带 token 时含我的排名）

// 公开配置：前端据此决定是否展示登录、WorkBuddy 入口等
app.get('/api/config', (req, res) => {
  return ok(res, {
    wbEnabled: !!config.WORKBUDDY_READY,
    allowRegister: config.ALLOW_REGISTER,
    apiVersion: config.APP_VERSION
  });
});

/* ---------------- 静态托管 + SPA 回退 ---------------- */
const APP_DIR = path.join(__dirname, '..', 'app');
app.use(express.static(APP_DIR));

// 非 /api 请求走 SPA 回退：文件真实存在则交给静态中间件（此处兜底 index.html）
app.get(/^(?!\/api\/).*/, (req, res) => {
  const filePath = path.join(APP_DIR, path.normalize(req.path));
  // 防目录穿越：确保解析后仍在 APP_DIR 内
  if (filePath.startsWith(APP_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    return res.sendFile(filePath);
  }
  const indexFile = path.join(APP_DIR, 'index.html');
  if (fs.existsSync(indexFile)) {
    return res.sendFile(indexFile);
  }
  return fail(res, 404, '前端资源未找到');
});

/* ---------------- 错误处理 ---------------- */
// 404（未匹配到任何路由）
app.use((req, res) => {
  return fail(res, 404, 'not found');
});

// 全局异常兜底，避免进程崩溃
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // eslint-disable-next-line no-console
  console.error('[server] 未捕获异常：', err);
  if (res.headersSent) return;
  return fail(res, 500, 'internal error');
});

/* ---------------- 启动 ---------------- */
const server = app.listen(config.PORT, () => {
  // eslint-disable-next-line no-console
  console.log('\x1b[32mFX CLOUD listening on :' + config.PORT + '\x1b[0m');
  // eslint-disable-next-line no-console
  console.log('API base: http://localhost:' + config.PORT + '/api');
});

// 优雅退出
function shutdown() {
  // eslint-disable-next-line no-console
  console.log('\n[server] 正在关闭…');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = app;
