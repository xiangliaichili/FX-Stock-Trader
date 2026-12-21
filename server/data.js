'use strict';

/**
 * 业务数据路由 /api/data（全部需鉴权）
 *   GET  /save        -> { save, updatedAt }
 *   PUT  /save        -> 写入进度快照，返回 { updatedAt }
 *   GET  /records     -> { records }
 *   POST /records     -> 追加战绩，返回 { count }
 *   GET  /ledger      -> { ledger }
 *   POST /ledger      -> 追加账本，返回 { count }
 *   GET  /settings    -> { settings }
 *   PUT  /settings    -> 写入设置，返回 { updatedAt }
 *
 * 另：GET /api/config（公开）见 server.js 中挂载。
 */

const express = require('express');
const router = express.Router();
const db = require('./db');
const { requireAuth } = require('./middleware');
const { ok, fail } = require('./utils');

// 所有 /api/data 接口都需要登录
router.use(requireAuth);

/* ---------------- 进度快照 ---------------- */
router.get('/save', (req, res) => {
  const r = db.getSave(req.uid);
  if (!r) return ok(res, { save: null, updatedAt: null });
  return ok(res, { save: r.save, updatedAt: r.updatedAt });
});

router.put('/save', (req, res) => {
  const save = req.body && req.body.save;
  // 允许显式清空（传 null / undefined 表示删除云端存档）
  if (save === null || save === undefined) {
    db.upsertSave(req.uid, JSON.stringify(null), Date.now());
    return ok(res, { updatedAt: Date.now(), cleared: true });
  }
  if (typeof save !== 'object') {
    return fail(res, 400, 'save 字段必须是对象');
  }
  const updatedAt = db.upsertSave(req.uid, save, Date.now());
  return ok(res, { updatedAt });
});

/* ---------------- 战绩档案 ---------------- */
router.get('/records', (req, res) => {
  const records = db.getRecords(req.uid);
  return ok(res, { records });
});

router.post('/records', (req, res) => {
  const records = (req.body && req.body.records) || [];
  if (!Array.isArray(records)) {
    return fail(res, 400, 'records 必须是数组');
  }
  const count = db.addRecords(req.uid, records);
  return ok(res, { count });
});

/* ---------------- 累计账本 ---------------- */
router.get('/ledger', (req, res) => {
  const ledger = db.getLedgers(req.uid);
  return ok(res, { ledger });
});

router.post('/ledger', (req, res) => {
  const ledger = (req.body && req.body.ledger) || [];
  if (!Array.isArray(ledger)) {
    return fail(res, 400, 'ledger 必须是数组');
  }
  const count = db.addLedgers(req.uid, ledger);
  return ok(res, { count });
});

/* ---------------- 设置 ---------------- */
router.get('/settings', (req, res) => {
  const r = db.getSettings(req.uid);
  if (!r) return ok(res, { settings: null, updatedAt: null });
  return ok(res, { settings: r.settings, updatedAt: r.updatedAt });
});

router.put('/settings', (req, res) => {
  const settings = req.body && req.body.settings;
  if (settings === null || settings === undefined) {
    return fail(res, 400, 'settings 不能为空');
  }
  const updatedAt = db.upsertSettings(req.uid, settings, Date.now());
  return ok(res, { updatedAt });
});

module.exports = router;
