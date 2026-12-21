'use strict';

/**
 * 数据访问层（Data Access Layer）。
 *
 * 默认使用 better-sqlite3（同步、零额外进程，适合单机 PWA 后端）。
 *
 * 【韧性回退】
 * 若运行环境无法使用 better-sqlite3（例如沙箱缺原生构建、或某些无原生模块的平台），
 * 本模块会自动回退到一个「同名 .json 文件」实现的轻量存储：
 *   - 表结构与 SQLite 版本完全一致（users / saves / records / ledgers / settings）
 *   - 所有公开方法签名保持一致，调用方无需感知差异
 *   - 用同步 fs 读写 + 内存索引实现，零外部依赖，保证代码「在任意环境都能跑」
 *
 * 两种实现都通过 module.exports 暴露相同的方法，server 其余部分只依赖方法签名。
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');
const { regionName } = require('./regions');

const DB_PATH = config.DB_PATH;
// JSON 回退文件路径：把 .db 后缀换成 .json
const JSON_PATH = DB_PATH.replace(/\.db$/i, '') + '.json';

// =====================================================================
// 尝试加载 better-sqlite3；失败则走 JSON 回退
// =====================================================================
let useSqlite = false;
let Database = null;
try {
  // eslint-disable-next-line global-require
  Database = require('better-sqlite3');
  useSqlite = true;
} catch (e) {
  useSqlite = false;
  // eslint-disable-next-line no-console
  console.warn(
    '[db] better-sqlite3 不可用（' + (e && e.message ? e.message : 'unknown') +
    '），自动回退到 JSON 文件存储：' + JSON_PATH
  );
}

// =====================================================================
// 公共建表语句（SQLite 与 JSON 回退共享 schema 定义）
// =====================================================================
// users(id,username UNIQUE,pass_hash,wb_uid UNIQUE NULL,created_at,updated_at)
// saves(user_id UNIQUE FK,data TEXT,updated_at)
// records(user_id FK,ext_id,data,created_at; UNIQUE(user_id,ext_id))
// ledgers(user_id FK,ext_id,data,created_at; UNIQUE(user_id,ext_id))
// settings(user_id UNIQUE FK,data TEXT,updated_at)

function nowMs() {
  return Date.now();
}

/** 统一房间消息的返回形状（与 PHP 端一致）。 */
function normRoomMsg(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    roomId: Number(r.room_id),
    uid: Number(r.uid),
    username: String(r.username || ''),
    text: String(r.text || ''),
    createdAt: Number(r.created_at)
  };
}

// =====================================================================
// 实现 A：better-sqlite3
// =====================================================================
function buildSqlite() {
  const db = new Database(DB_PATH);
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      pass_hash TEXT NOT NULL,
      wb_uid TEXT UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saves (
      user_id INTEGER PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      ext_id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE (user_id, ext_id)
    );

    CREATE TABLE IF NOT EXISTS ledgers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      ext_id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE (user_id, ext_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      user_id INTEGER PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS champions (
      date TEXT PRIMARY KEY,
      scope TEXT NOT NULL DEFAULT 'all',
      metric TEXT NOT NULL DEFAULT 'roi',
      uid INTEGER NOT NULL,
      name TEXT NOT NULL,
      pnl REAL NOT NULL DEFAULT 0,
      roi REAL NOT NULL DEFAULT 0,
      best REAL NOT NULL DEFAULT 0,
      winrate INTEGER NOT NULL DEFAULT 0,
      n INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      invite_code TEXT NOT NULL UNIQUE,
      owner_uid INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (owner_uid) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS team_members (
      team_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'member',
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (team_id, user_id),
      FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL,
      captain_uid INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT 'split',
      total REAL NOT NULL DEFAULT 0,
      allocations TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS room_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      uid INTEGER NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rm_room ON room_messages(room_id);

    CREATE TABLE IF NOT EXISTS room_presence (
      room_id INTEGER NOT NULL,
      uid INTEGER NOT NULL,
      equity REAL NOT NULL DEFAULT 0,
      capital REAL NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, uid)
    );

    CREATE INDEX IF NOT EXISTS idx_records_user ON records(user_id);
    CREATE INDEX IF NOT EXISTS idx_ledgers_user ON ledgers(user_id);
    CREATE INDEX IF NOT EXISTS idx_tm_team ON team_members(team_id);
  `);

  // 增量迁移：老库的 users 表没有 region 列，补上（仅用于排行榜的地区分组）
  try {
    const cols = db.prepare('PRAGMA table_info(users)').all();
    if (!cols.some(c => c.name === 'region')) {
      db.exec("ALTER TABLE users ADD COLUMN region TEXT NOT NULL DEFAULT ''");
    }
  } catch (e) {
    // 迁移失败不应阻塞启动；地区功能会退化为空字符串
    // eslint-disable-next-line no-console
    console.warn('[db] region 列迁移失败：' + (e && e.message));
  }

  const insUser = db.prepare(
    'INSERT INTO users (username, pass_hash, wb_uid, region, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const selUserByUname = db.prepare('SELECT * FROM users WHERE username = ?');
  const selUserByWb = db.prepare('SELECT * FROM users WHERE wb_uid = ?');
  const selUserById = db.prepare('SELECT * FROM users WHERE id = ?');

  const upsertSave = db.prepare(
    'INSERT INTO saves (user_id, data, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
  );
  const selSave = db.prepare('SELECT data, updated_at FROM saves WHERE user_id = ?');

  const insRecord = db.prepare(
    'INSERT INTO records (user_id, ext_id, data, created_at) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, ext_id) DO NOTHING'
  );
  const selRecords = db.prepare(
    'SELECT data, created_at FROM records WHERE user_id = ? ORDER BY created_at ASC'
  );

  const insLedger = db.prepare(
    'INSERT INTO ledgers (user_id, ext_id, data, created_at) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, ext_id) DO NOTHING'
  );
  const selLedgers = db.prepare(
    'SELECT data, created_at FROM ledgers WHERE user_id = ? ORDER BY created_at ASC'
  );

  const upsertSettings = db.prepare(
    'INSERT INTO settings (user_id, data, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
  );
  const selSettings = db.prepare('SELECT data, updated_at FROM settings WHERE user_id = ?');

  // 排行榜 / 地区
  const selAllUsers = db.prepare('SELECT id, username, region FROM users');
  const selAllRecords = db.prepare('SELECT user_id, data FROM records');
  const updRegion = db.prepare('UPDATE users SET region = ?, updated_at = ? WHERE id = ?');

  // 战队
  const insTeam = db.prepare(
    'INSERT INTO teams (name, invite_code, owner_uid, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  );
  const insTeamMember = db.prepare(
    'INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
  );
  const selTeamById = db.prepare('SELECT * FROM teams WHERE id = ?');
  const selTeamByCode = db.prepare('SELECT * FROM teams WHERE invite_code = ?');
  const selTeamByName = db.prepare('SELECT * FROM teams WHERE name = ?');
  const selTeamIdOfUser = db.prepare('SELECT team_id FROM team_members WHERE user_id = ?');
  const selTeamMembers = db.prepare(
    "SELECT tm.user_id, tm.role, tm.joined_at, u.username, u.region " +
    "FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.team_id = ? " +
    "ORDER BY CASE WHEN tm.role = 'owner' THEN 0 ELSE 1 END, tm.joined_at ASC"
  );
  const selMemberCount = db.prepare('SELECT COUNT(*) AS c FROM team_members WHERE team_id = ?');
  const delMember = db.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?');
  const delTeamMembers = db.prepare('DELETE FROM team_members WHERE team_id = ?');
  const delTeam = db.prepare('DELETE FROM teams WHERE id = ?');
  const updTeamName = db.prepare('UPDATE teams SET name = ?, updated_at = ? WHERE id = ?');
  const updTeamOwner = db.prepare('UPDATE teams SET owner_uid = ?, updated_at = ? WHERE id = ?');
  const updMemberRoleOwner = db.prepare("UPDATE team_members SET role = 'owner' WHERE team_id = ? AND user_id = ?");
  const updAllRolesMember = db.prepare("UPDATE team_members SET role = 'member' WHERE team_id = ?");
  const selAllTeams = db.prepare('SELECT id, name, owner_uid, created_at FROM teams');
  const selAllTeamMembers = db.prepare('SELECT team_id, user_id, role, joined_at FROM team_members');
  const selChampion = db.prepare('SELECT * FROM champions WHERE date = ?');
  const upsertChampion = db.prepare(
    'INSERT INTO champions (date, scope, metric, uid, name, pnl, roi, best, winrate, n, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(date) DO UPDATE SET scope=excluded.scope, metric=excluded.metric, uid=excluded.uid, name=excluded.name, pnl=excluded.pnl, roi=excluded.roi, best=excluded.best, winrate=excluded.winrate, n=excluded.n, updated_at=excluded.updated_at'
  );

  // 战队操盘房
  const selRoomByTeam = db.prepare('SELECT * FROM rooms WHERE team_id = ? ORDER BY id DESC LIMIT 1');
  const selRoomById = db.prepare('SELECT * FROM rooms WHERE id = ?');
  const selRoomMsgById = db.prepare('SELECT * FROM room_messages WHERE id = ?');
  const insRoom = db.prepare(
    'INSERT INTO rooms (team_id, captain_uid, mode, total, allocations, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const updRoom = db.prepare(
    'UPDATE rooms SET mode = ?, total = ?, allocations = ?, status = ?, updated_at = ? WHERE id = ?'
  );
  const delRoomMsgs = db.prepare('DELETE FROM room_messages WHERE room_id = ?');
  const delRoomPresence = db.prepare('DELETE FROM room_presence WHERE room_id = ?');
  const delRoom = db.prepare('DELETE FROM rooms WHERE id = ?');
  const insRoomMsg = db.prepare(
    'INSERT INTO room_messages (room_id, uid, username, text, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const selRoomMsgSince = db.prepare(
    'SELECT * FROM room_messages WHERE room_id = ? AND id > ? ORDER BY id ASC'
  );
  const selRoomMsgRecent = db.prepare(
    'SELECT * FROM room_messages WHERE room_id = ? ORDER BY id DESC LIMIT 100'
  );
  const upsertPresence = db.prepare(
    'INSERT INTO room_presence (room_id, uid, equity, capital, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(room_id, uid) DO UPDATE SET equity = excluded.equity, capital = excluded.capital, updated_at = excluded.updated_at'
  );
  const selPresence = db.prepare(
    'SELECT * FROM room_presence WHERE room_id = ? ORDER BY updated_at DESC'
  );

  const api = {
    engine: 'sqlite',
    /** 建表幂等（已用 IF NOT EXISTS，这里只是供 db:init 脚本显式调用） */
    init() { return true; },

    createUser(username, passHash, wbUid) {
      const t = nowMs();
      const info = insUser.run(username, passHash, wbUid || null, '', t, t);
      return this.getUserById(Number(info.lastInsertRowid));
    },
    getUserByUsername(u) { return selUserByUname.get(u) || null; },
    getUserByWbUid(wb) { return (wb && selUserByWb.get(wb)) || null; },
    getUserById(id) { return selUserById.get(id) || null; },

    /** 设置归属地区（空串=退出地区榜） */
    setRegion(userId, region) {
      updRegion.run(String(region || ''), nowMs(), userId);
      return true;
    },

    /** 排行榜聚合（scope/metric/limit 见 aggregateLeaderboard） */
    leaderboard(scope, region, metric, limit, meUid) {
      return aggregateLeaderboard(selAllUsers.all(), selAllRecords.all(), {
        scope, region, metric, limit, meUid
      });
    },

    /* ---------------- 战队 ---------------- */
    teamIdOfUser(uid) {
      const r = selTeamIdOfUser.get(Number(uid));
      return r ? Number(r.team_id) : 0;
    },
    teamGetById(tid) { return selTeamById.get(Number(tid)) || null; },
    teamGetByCode(code) { return selTeamByCode.get(String(code || '').toUpperCase()) || null; },
    teamGetByName(name) { return selTeamByName.get(String(name || '')) || null; },
    teamGetByUser(uid) {
      const tid = this.teamIdOfUser(uid);
      return tid ? this.teamGetById(tid) : null;
    },
    teamMembers(tid) {
      return selTeamMembers.all(Number(tid)).map(r => ({
        uid: Number(r.user_id),
        username: r.username,
        role: r.role,
        region: String(r.region || ''),
        joinedAt: Number(r.joined_at)
      }));
    },
    teamCountMembers(tid) {
      const r = selMemberCount.get(Number(tid));
      return r ? Number(r.c) : 0;
    },
    teamCreate(name, code, ownerUid) {
      const t = nowMs();
      const tx = db.transaction(() => {
        const info = insTeam.run(String(name), String(code).toUpperCase(), Number(ownerUid), t, t);
        const tid = Number(info.lastInsertRowid);
        insTeamMember.run(tid, Number(ownerUid), 'owner', t);
        return tid;
      });
      const tid = tx();
      return this.teamGetById(tid);
    },
    teamAddMember(tid, uid, role) {
      insTeamMember.run(Number(tid), Number(uid), role || 'member', nowMs());
      return true;
    },
    teamRemoveMember(tid, uid) {
      return delMember.run(Number(tid), Number(uid)).changes > 0;
    },
    teamSetOwner(tid, uid) {
      const tx = db.transaction(() => {
        updAllRolesMember.run(Number(tid));
        updMemberRoleOwner.run(Number(tid), Number(uid));
        updTeamOwner.run(Number(uid), nowMs(), Number(tid));
      });
      tx();
      return true;
    },
    teamRename(tid, name) {
      updTeamName.run(String(name), nowMs(), Number(tid));
      return true;
    },
    teamDelete(tid) {
      const tx = db.transaction(() => {
        delTeamMembers.run(Number(tid));
        delTeam.run(Number(tid));
      });
      tx();
      return true;
    },

    /* ---------------- 战队操盘房 ---------------- */
    roomGetByTeam(tid) {
      return selRoomByTeam.get(Number(tid)) || null;
    },
    roomGet(rid) {
      return selRoomById.get(Number(rid)) || null;
    },
    roomCreate(tid, captainUid, mode, total, allocations, status) {
      const t = nowMs();
      const info = insRoom.run(Number(tid), Number(captainUid), mode, Number(total),
        JSON.stringify(allocations || {}), status || 'open', t, t);
      return this.roomGet(Number(info.lastInsertRowid));
    },
    roomUpdate(rid, mode, total, allocations, status) {
      updRoom.run(mode, Number(total), JSON.stringify(allocations || {}), status, nowMs(), Number(rid));
      return this.roomGet(Number(rid));
    },
    roomDelete(rid) {
      const tx = db.transaction(() => {
        delRoomMsgs.run(Number(rid));
        delRoomPresence.run(Number(rid));
        delRoom.run(Number(rid));
      });
      tx();
      return true;
    },
    roomMessageAdd(rid, uid, username, text) {
      const info = insRoomMsg.run(Number(rid), Number(uid), String(username || ''), String(text || ''), nowMs());
      return normRoomMsg(selRoomMsgById.get(Number(info.lastInsertRowid)));
    },
    roomMessages(rid, sinceId) {
      if (sinceId && sinceId > 0) {
        return selRoomMsgSince.all(Number(rid), Number(sinceId)).map(normRoomMsg);
      }
      return selRoomMsgRecent.all(Number(rid)).map(normRoomMsg).reverse();
    },
    roomHeartbeat(rid, uid, equity, capital) {
      upsertPresence.run(Number(rid), Number(uid), Number(equity) || 0, Number(capital) || 0, nowMs());
      return true;
    },
    roomPresence(rid) {
      const map = {};
      selPresence.all(Number(rid)).forEach(r => {
        map[Number(r.uid)] = {
          uid: Number(r.uid),
          equity: Number(r.equity) || 0,
          capital: Number(r.capital) || 0,
          updatedAt: Number(r.updated_at)
        };
      });
      return map;
    },
    teamLeaderboard(scope, region, metric, limit, meUid) {
      return aggregateTeamLeaderboard(
        selAllUsers.all(), selAllRecords.all(), selAllTeams.all(), selAllTeamMembers.all(),
        { scope, region, metric, limit, meUid }
      );
    },
    userStats() {
      return buildUserStats(selAllUsers.all(), selAllRecords.all());
    },

    /** 取某用户的逐局对战明细（排行榜点击查看，公开可读） */
    userRecords(uid) {
      return selRecords.all(Number(uid)).map(r => {
        const d = safeParse(r.data) || {};
        const cap = Number(d.cap) || 0;
        const eq = Number(d.equity) || 0;
        const ret = typeof d.ret === 'number' ? d.ret : (cap > 0 ? (eq - cap) / cap * 100 : 0);
        const trades = Number(d.trades) || 0;
        const wins = Number(d.wins) || 0;
        const win = (d.win === true || d.win === 1) ? true : (ret >= 0);
        const winrate = trades > 0 ? Math.round(wins / trades * 100) : 0;
        return {
          ts: Number(d.ts) || 0,
          cap: Math.round(cap * 100) / 100,
          equity: Math.round(eq * 100) / 100,
          pnl: Math.round((eq - cap) * 100) / 100,
          ret: Math.round(ret * 100) / 100,
          trades, wins, win, winrate
        };
      });
    },

    /** 取截至 asOf 毫秒时间戳、某 scope/metric 下的排名第一（用于「昨日第一」弹幕） */
    championAsOf(scope, region, metric, asOf) {
      const res = aggregateLeaderboard(selAllUsers.all(), selAllRecords.all(), {
        scope, region, metric, limit: 1, meUid: 0, asOf: Number(asOf) || 0
      });
      return res.rows && res.rows.length ? res.rows[0] : null;
    },
    getChampion(date) {
      const r = selChampion.get(String(date));
      return r ? {
        scope: r.scope, metric: r.metric, uid: Number(r.uid), name: r.name,
        pnl: r.pnl, roi: r.roi, best: r.best, winrate: Number(r.winrate), n: Number(r.n)
      } : null;
    },
    setChampion(date, row) {
      upsertChampion.run(
        String(date), row.scope || 'all', row.metric || 'roi', Number(row.uid), row.name,
        Number(row.pnl) || 0, Number(row.roi) || 0, Number(row.best) || 0,
        Number(row.winrate) || 0, Number(row.n) || 0, nowMs()
      );
      return true;
    },

    upsertSave(userId, data, updatedAt) {
      const t = updatedAt || nowMs();
      upsertSave.run(userId, typeof data === 'string' ? data : JSON.stringify(data), t);
      return t;
    },
    getSave(userId) {
      const r = selSave.get(userId);
      if (!r) return null;
      return { save: safeParse(r.data), updatedAt: r.updated_at };
    },

    addRecords(userId, rows) {
      if (!Array.isArray(rows) || !rows.length) return 0;
      let inserted = 0;
      const tx = db.transaction((list) => {
        for (const row of list) {
          const ext = deriveExt(row);
          if (!ext) continue;
          const res = insRecord.run(userId, ext, JSON.stringify(row), nowMs());
          if (res.changes > 0) inserted += 1;
        }
      });
      tx(rows);
      return inserted;
    },
    getRecords(userId) {
      return selRecords.all(userId).map(r => safeParse(r.data));
    },

    addLedgers(userId, rows) {
      if (!Array.isArray(rows) || !rows.length) return 0;
      let inserted = 0;
      const tx = db.transaction((list) => {
        for (const row of list) {
          const ext = deriveExt(row);
          if (!ext) continue;
          const res = insLedger.run(userId, ext, JSON.stringify(row), nowMs());
          if (res.changes > 0) inserted += 1;
        }
      });
      tx(rows);
      return inserted;
    },
    getLedgers(userId) {
      return selLedgers.all(userId).map(r => safeParse(r.data));
    },

    upsertSettings(userId, data, updatedAt) {
      const t = updatedAt || nowMs();
      upsertSettings.run(userId, typeof data === 'string' ? data : JSON.stringify(data), t);
      return t;
    },
    getSettings(userId) {
      const r = selSettings.get(userId);
      if (!r) return null;
      return { settings: safeParse(r.data), updatedAt: r.updated_at };
    }
  };

  return api;
}

// =====================================================================
// 实现 B：JSON 文件回退（零依赖，纯 fs 同步读写 + 内存索引）
// =====================================================================
function buildJson() {
  // 内存中的表
  const tables = {
    users: [],    // {id, username, pass_hash, wb_uid, created_at, updated_at}
    saves: [],    // {user_id, data, updated_at}
    records: [],  // {user_id, ext_id, data, created_at}
    ledgers: [],  // {user_id, ext_id, data, created_at}
    settings: [], // {user_id, data, updated_at}
    teams: [],    // {id, name, invite_code, owner_uid, created_at, updated_at}
    team_members: [], // {team_id, user_id, role, joined_at}
    champions: [], // {date, scope, metric, uid, name, pnl, roi, best, winrate, n, updated_at}
    rooms: [],        // {id, team_id, captain_uid, mode, total, allocations(JSONstring), status, created_at, updated_at}
    room_messages: [], // {id, room_id, uid, username, text, created_at}
    room_presence: []  // {room_id, uid, equity, capital, updated_at}
  };

  // 自增 id 计数器
  const seq = { users: 0, records: 0, ledgers: 0, teams: 0, rooms: 0, room_messages: 0, room_presence: 0 };

  function persist() {
    const snapshot = {
      users: tables.users,
      saves: tables.saves,
      records: tables.records,
      ledgers: tables.ledgers,
      settings: tables.settings,
      teams: tables.teams,
      team_members: tables.team_members,
      rooms: tables.rooms,
      room_messages: tables.room_messages,
      room_presence: tables.room_presence,
      _seq: seq
    };
    fs.writeFileSync(JSON_PATH, JSON.stringify(snapshot, null, 0), 'utf8');
  }

  function load() {
    try {
      if (fs.existsSync(JSON_PATH)) {
        const raw = fs.readFileSync(JSON_PATH, 'utf8');
        const obj = JSON.parse(raw);
        tables.users = obj.users || [];
        tables.saves = obj.saves || [];
        tables.records = obj.records || [];
        tables.ledgers = obj.ledgers || [];
        tables.settings = obj.settings || [];
        tables.teams = obj.teams || [];
        tables.team_members = obj.team_members || [];
        tables.rooms = obj.rooms || [];
        tables.room_messages = obj.room_messages || [];
        tables.room_presence = obj.room_presence || [];
        Object.assign(seq, obj._seq || {});
      }
    } catch (e) {
      // 文件损坏则重建为空库，保证服务可启动
      // eslint-disable-next-line no-console
      console.warn('[db] JSON 存储读取失败，已重置为空库：' + (e && e.message));
    }
  }

  // 启动时加载一次；之后的写入全部落盘
  load();

  const api = {
    engine: 'json',
    init() { persist(); return true; },

    createUser(username, passHash, wbUid) {
      const t = nowMs();
      const u = {
        id: ++seq.users,
        username,
        pass_hash: passHash,
        wb_uid: wbUid || null,
        region: '',
        created_at: t,
        updated_at: t
      };
      tables.users.push(u);
      persist();
      return this.getUserById(u.id);
    },
    getUserByUsername(u) { return tables.users.find(x => x.username === u) || null; },
    getUserByWbUid(wb) { return (wb && tables.users.find(x => x.wb_uid === wb)) || null; },
    getUserById(id) { return tables.users.find(x => x.id === id) || null; },

    /** 设置归属地区（空串=退出地区榜） */
    setRegion(userId, region) {
      const u = tables.users.find(x => x.id === userId);
      if (!u) return false;
      u.region = String(region || '');
      u.updated_at = nowMs();
      persist();
      return true;
    },

    /** 排行榜聚合 */
    leaderboard(scope, region, metric, limit, meUid) {
      return aggregateLeaderboard(tables.users, tables.records, {
        scope, region, metric, limit, meUid
      });
    },

    /* ---------------- 战队 ---------------- */
    teamIdOfUser(uid) {
      const m = tables.team_members.find(x => x.user_id === Number(uid));
      return m ? Number(m.team_id) : 0;
    },
    teamGetById(tid) { return tables.teams.find(x => x.id === Number(tid)) || null; },
    teamGetByCode(code) {
      const c = String(code || '').toUpperCase();
      return tables.teams.find(x => x.invite_code === c) || null;
    },
    teamGetByName(name) { return tables.teams.find(x => x.name === String(name || '')) || null; },
    teamGetByUser(uid) {
      const tid = this.teamIdOfUser(uid);
      return tid ? this.teamGetById(tid) : null;
    },
    teamMembers(tid) {
      const t = Number(tid);
      return tables.team_members
        .filter(x => x.team_id === t)
        .sort((a, b) => {
          if ((a.role === 'owner') !== (b.role === 'owner')) return a.role === 'owner' ? -1 : 1;
          return a.joined_at - b.joined_at;
        })
        .map(x => {
          const u = tables.users.find(y => y.id === x.user_id) || {};
          return {
            uid: x.user_id,
            username: u.username || '—',
            role: x.role,
            region: String(u.region || ''),
            joinedAt: x.joined_at
          };
        });
    },
    teamCountMembers(tid) {
      const t = Number(tid);
      return tables.team_members.filter(x => x.team_id === t).length;
    },
    teamCreate(name, code, ownerUid) {
      const t = nowMs();
      const team = {
        id: ++seq.teams,
        name: String(name),
        invite_code: String(code).toUpperCase(),
        owner_uid: Number(ownerUid),
        created_at: t,
        updated_at: t
      };
      tables.teams.push(team);
      tables.team_members.push({ team_id: team.id, user_id: Number(ownerUid), role: 'owner', joined_at: t });
      persist();
      return this.teamGetById(team.id);
    },
    teamAddMember(tid, uid, role) {
      tables.team_members.push({
        team_id: Number(tid), user_id: Number(uid), role: role || 'member', joined_at: nowMs()
      });
      persist();
      return true;
    },
    teamRemoveMember(tid, uid) {
      const t = Number(tid);
      const u = Number(uid);
      const i = tables.team_members.findIndex(x => x.team_id === t && x.user_id === u);
      if (i < 0) return false;
      tables.team_members.splice(i, 1);
      persist();
      return true;
    },
    teamSetOwner(tid, uid) {
      const t = Number(tid);
      tables.team_members.forEach(x => {
        if (x.team_id === t) x.role = x.user_id === Number(uid) ? 'owner' : 'member';
      });
      const team = tables.teams.find(x => x.id === t);
      if (team) { team.owner_uid = Number(uid); team.updated_at = nowMs(); }
      persist();
      return true;
    },
    teamRename(tid, name) {
      const team = tables.teams.find(x => x.id === Number(tid));
      if (!team) return false;
      team.name = String(name);
      team.updated_at = nowMs();
      persist();
      return true;
    },
    teamDelete(tid) {
      const t = Number(tid);
      tables.team_members = tables.team_members.filter(x => x.team_id !== t);
      tables.teams = tables.teams.filter(x => x.id !== t);
      persist();
      return true;
    },

    /* ---------------- 战队操盘房 ---------------- */
    roomGetByTeam(tid) {
      const t = Number(tid);
      const list = tables.rooms.filter(x => x.team_id === t);
      return list.length ? list[list.length - 1] : null;
    },
    roomGet(rid) {
      return tables.rooms.find(x => x.id === Number(rid)) || null;
    },
    roomCreate(tid, captainUid, mode, total, allocations, status) {
      const t = nowMs();
      const room = {
        id: ++seq.rooms,
        team_id: Number(tid),
        captain_uid: Number(captainUid),
        mode: String(mode || 'split'),
        total: Number(total) || 0,
        allocations: JSON.stringify(allocations || {}),
        status: String(status || 'open'),
        created_at: t,
        updated_at: t
      };
      tables.rooms.push(room);
      persist();
      return this.roomGet(room.id);
    },
    roomUpdate(rid, mode, total, allocations, status) {
      const room = this.roomGet(Number(rid));
      if (!room) return null;
      room.mode = String(mode);
      room.total = Number(total) || 0;
      room.allocations = JSON.stringify(allocations || {});
      room.status = String(status);
      room.updated_at = nowMs();
      persist();
      return room;
    },
    roomDelete(rid) {
      const r = Number(rid);
      tables.room_messages = tables.room_messages.filter(x => x.room_id !== r);
      tables.room_presence = tables.room_presence.filter(x => x.room_id !== r);
      tables.rooms = tables.rooms.filter(x => x.id !== r);
      persist();
      return true;
    },
    roomMessageAdd(rid, uid, username, text) {
      const msg = {
        id: ++seq.room_messages,
        room_id: Number(rid),
        uid: Number(uid),
        username: String(username || ''),
        text: String(text || ''),
        created_at: nowMs()
      };
      tables.room_messages.push(msg);
      persist();
      return normRoomMsg(msg);
    },
    roomMessages(rid, sinceId) {
      const r = Number(rid);
      let list = tables.room_messages.filter(x => x.room_id === r);
      if (sinceId && sinceId > 0) {
        return list.filter(x => x.id > sinceId).map(normRoomMsg);
      }
      list.sort((a, b) => a.id - b.id);
      return list.slice(-100).map(normRoomMsg);
    },
    roomHeartbeat(rid, uid, equity, capital) {
      const r = Number(rid);
      const u = Number(uid);
      const p = tables.room_presence.find(x => x.room_id === r && x.uid === u);
      if (p) {
        p.equity = Number(equity) || 0;
        p.capital = Number(capital) || 0;
        p.updated_at = nowMs();
      } else {
        tables.room_presence.push({ room_id: r, uid: u, equity: Number(equity) || 0, capital: Number(capital) || 0, updated_at: nowMs() });
      }
      persist();
      return true;
    },
    roomPresence(rid) {
      const map = {};
      tables.room_presence.filter(x => x.room_id === Number(rid)).forEach(r => {
        map[Number(r.uid)] = {
          uid: Number(r.uid),
          equity: Number(r.equity) || 0,
          capital: Number(r.capital) || 0,
          updatedAt: Number(r.updated_at)
        };
      });
      return map;
    },
    teamLeaderboard(scope, region, metric, limit, meUid) {
      return aggregateTeamLeaderboard(tables.users, tables.records, tables.teams, tables.team_members, {
        scope, region, metric, limit, meUid
      });
    },
    userStats() {
      return buildUserStats(tables.users, tables.records);
    },

    /** 取某用户的逐局对战明细（排行榜点击查看，公开可读） */
    userRecords(uid) {
      return tables.records
        .filter(x => x.user_id === Number(uid))
        .sort((a, b) => a.created_at - b.created_at)
        .map(r => safeParse(r.data));
    },

    /** 取截至 asOf 毫秒时间戳、某 scope/metric 下的排名第一（用于「昨日第一」弹幕） */
    championAsOf(scope, region, metric, asOf) {
      const res = aggregateLeaderboard(tables.users, tables.records, {
        scope, region, metric, limit: 1, meUid: 0, asOf: Number(asOf) || 0
      });
      return res.rows && res.rows.length ? res.rows[0] : null;
    },
    getChampion(date) {
      const r = tables.champions.find(x => x.date === String(date));
      return r ? {
        scope: r.scope, metric: r.metric, uid: Number(r.uid), name: r.name,
        pnl: r.pnl, roi: r.roi, best: r.best, winrate: Number(r.winrate), n: Number(r.n)
      } : null;
    },
    setChampion(date, row) {
      const d = String(date);
      const existing = tables.champions.find(x => x.date === d);
      const rec = {
        date: d, scope: row.scope || 'all', metric: row.metric || 'roi',
        uid: Number(row.uid), name: row.name,
        pnl: Number(row.pnl) || 0, roi: Number(row.roi) || 0, best: Number(row.best) || 0,
        winrate: Number(row.winrate) || 0, n: Number(row.n) || 0, updated_at: nowMs()
      };
      if (existing) Object.assign(existing, rec);
      else tables.champions.push(rec);
      persist();
      return true;
    },

    upsertSave(userId, data, updatedAt) {
      const t = updatedAt || nowMs();
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      const row = tables.saves.find(x => x.user_id === userId);
      if (row) { row.data = payload; row.updated_at = t; }
      else tables.saves.push({ user_id: userId, data: payload, updated_at: t });
      persist();
      return t;
    },
    getSave(userId) {
      const r = tables.saves.find(x => x.user_id === userId);
      if (!r) return null;
      return { save: safeParse(r.data), updatedAt: r.updated_at };
    },

    addRecords(userId, rows) {
      if (!Array.isArray(rows) || !rows.length) return 0;
      let inserted = 0;
      for (const row of rows) {
        const ext = deriveExt(row);
        if (!ext) continue;
        const exists = tables.records.some(x => x.user_id === userId && x.ext_id === ext);
        if (exists) continue;
        tables.records.push({
          id: ++seq.records, user_id: userId, ext_id: ext,
          data: JSON.stringify(row), created_at: nowMs()
        });
        inserted += 1;
      }
      persist();
      return inserted;
    },
    getRecords(userId) {
      return tables.records
        .filter(x => x.user_id === userId)
        .sort((a, b) => a.created_at - b.created_at)
        .map(r => safeParse(r.data));
    },

    addLedgers(userId, rows) {
      if (!Array.isArray(rows) || !rows.length) return 0;
      let inserted = 0;
      for (const row of rows) {
        const ext = deriveExt(row);
        if (!ext) continue;
        const exists = tables.ledgers.some(x => x.user_id === userId && x.ext_id === ext);
        if (exists) continue;
        tables.ledgers.push({
          id: ++seq.ledgers, user_id: userId, ext_id: ext,
          data: JSON.stringify(row), created_at: nowMs()
        });
        inserted += 1;
      }
      persist();
      return inserted;
    },
    getLedgers(userId) {
      return tables.ledgers
        .filter(x => x.user_id === userId)
        .sort((a, b) => a.created_at - b.created_at)
        .map(r => safeParse(r.data));
    },

    upsertSettings(userId, data, updatedAt) {
      const t = updatedAt || nowMs();
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      const row = tables.settings.find(x => x.user_id === userId);
      if (row) { row.data = payload; row.updated_at = t; }
      else tables.settings.push({ user_id: userId, data: payload, updated_at: t });
      persist();
      return t;
    },
    getSettings(userId) {
      const r = tables.settings.find(x => x.user_id === userId);
      if (!r) return null;
      return { settings: safeParse(r.data), updatedAt: r.updated_at };
    }
  };

  return api;
}

// =====================================================================
// 共享辅助
// =====================================================================

/**
 * 综合评分 → 段位等级（SSS / SS / S / A / B / C / D / E）。
 * 维度权重：盈亏额(pnl) 45% · 表现(roi/胜率/最佳单局) 35% · 时间(局数/活跃度) 20%。
 *   - 时间维含「经验（完成局数）」与「活跃度（距最近一次对战的天数）」。
 *   - 表现维含「累计收益率、胜率、最佳单局收益率」。
 * 返回 {score:0~100, grade:'SSS'...}；不足 1 局返回空段位。
 * 与 PHP fx_rate() 完全等价。
 */
function fxRate(n, pnl, roi, best, winrate, lastAt, nowMs) {
  n = Number(n) || 0;
  if (n < 1) return { score: 0, grade: '' };
  pnl = Number(pnl) || 0; roi = Number(roi) || 0; best = Number(best) || 0;
  winrate = Number(winrate) || 0; lastAt = Number(lastAt) || 0; nowMs = Number(nowMs) || 0;

  // 盈亏额：tanh 平滑映射到 ~[0,100]，pnl=0 取中值 50
  const pnlScore = 50 + 25 * Math.tanh(pnl / 2000);
  // 表现：收益率 / 胜率 / 最佳单局
  const roiScore = 50 + 25 * Math.tanh(roi / 30);
  const winScore = Math.max(0, Math.min(100, winrate));
  const bestScore = 50 + 25 * Math.tanh(best / 20);
  const perfScore = 0.4 * roiScore + 0.4 * winScore + 0.2 * bestScore;
  // 时间：经验（局数）+ 活跃度（最近一次对战距今）
  const nScore = Math.min(100, 20 + n * 6);
  const days = (nowMs > 0 && lastAt > 0) ? (nowMs - lastAt) / 86400000 : 9999;
  const active = days <= 7 ? 100 : (days <= 30 ? 70 : (days <= 90 ? 45 : 18));
  const timeScore = 0.6 * nScore + 0.4 * active;

  let score = 0.45 * pnlScore + 0.35 * perfScore + 0.20 * timeScore;
  score = Math.max(0, Math.min(100, score));

  let grade;
  if (score >= 87) grade = 'SSS';
  else if (score >= 77) grade = 'SS';
  else if (score >= 67) grade = 'S';
  else if (score >= 57) grade = 'A';
  else if (score >= 47) grade = 'B';
  else if (score >= 37) grade = 'C';
  else if (score >= 27) grade = 'D';
  else grade = 'E';
  return { score: Math.round(score * 10) / 10, grade };
}

/**
 * 把 records 聚合成「按用户」的累计值（用户榜 / 战队榜 / 成员列表共用）。
 *   pnl  = Σ(单局最终净值 − 单局入场资金)
 *   roi  = pnl / Σ(单局入场资金) × 100
 *   best = 单局最高收益率
 *
 * @returns {Map<number, {n,pnl,cap,best,trades,wins,lastAt}>}
 */
function aggregateByUser(users, records, asOf) {
  asOf = Number(asOf) || 0;
  const uMap = new Map();
  (users || []).forEach(u => uMap.set(Number(u.id), u));

  const agg = new Map();
  (records || []).forEach(r => {
    const uid = Number(r.user_id);
    const u = uMap.get(uid);
    if (!u) return;
    const d = typeof r.data === 'string' ? safeParse(r.data) : r.data;
    if (!d || typeof d !== 'object') return;

    const ts = Number(d.ts) || 0;
    if (asOf > 0 && ts > asOf) return; // 仅统计截至 asOf 的对战

    const cap = Number(d.cap) || 0;
    const eq = Number(d.equity) || 0;
    const ret = typeof d.ret === 'number' ? d.ret : (cap > 0 ? (eq - cap) / cap * 100 : 0);

    let a = agg.get(uid);
    if (!a) {
      a = { n: 0, pnl: 0, cap: 0, best: null, trades: 0, wins: 0, lastAt: 0 };
      agg.set(uid, a);
    }
    a.n += 1;
    a.pnl += (eq - cap);
    a.cap += cap;
    a.trades += Number(d.trades) || 0;
    a.wins += Number(d.wins) || 0;
    if (a.best === null || ret > a.best) a.best = ret;
    if (ts > a.lastAt) a.lastAt = ts;
  });
  return agg;
}

/**
 * 每个用户的战绩摘要（uid => {n,pnl,roi,best,winrate,lastAt}），供战队成员列表使用。
 */
function buildUserStats(users, records) {
  const agg = aggregateByUser(users, records);
  const out = {};
  agg.forEach((a, uid) => {
    out[uid] = {
      n: a.n,
      pnl: Math.round(a.pnl * 100) / 100,
      roi: Math.round((a.cap > 0 ? a.pnl / a.cap * 100 : 0) * 100) / 100,
      best: Math.round((a.best === null ? 0 : a.best) * 100) / 100,
      winrate: a.trades > 0 ? Math.round(a.wins / a.trades * 100) : 0,
      lastAt: a.lastAt
    };
  });
  return out;
}

/**
 * 排行榜聚合（SQLite 与 JSON 两套实现共用，口径与 PHP 版一致）。
 *   pnl  = Σ(单局最终净值 − 单局入场资金)
 *   roi  = pnl / Σ(单局入场资金) × 100
 *   best = 单局最高收益率
 *
 * @param {Array} users   [{id, username, region}]
 * @param {Array} records [{user_id, data}]  data 可为 JSON 字符串或对象
 * @param {object} opts   {scope, region, metric, limit, meUid, asOf}
 */
function aggregateLeaderboard(users, records, opts) {
  opts = opts || {};
  const scope = opts.scope === 'region' ? 'region' : 'all';
  const region = String(opts.region || '').toUpperCase().trim();
  const metric = ['roi', 'pnl', 'best'].indexOf(opts.metric) >= 0 ? opts.metric : 'roi';
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 50));
  const meUid = Number(opts.meUid) || 0;

  const uMap = new Map();
  (users || []).forEach(u => uMap.set(Number(u.id), u));
  const agg = aggregateByUser(users, records, opts.asOf);

  const r2 = n => Math.round(n * 100) / 100;
  const nowMs = Date.now();
  const rows = [];
  agg.forEach((a, uid) => {
    if (a.n < 1) return;
    const u = uMap.get(uid);
    const myRegion = String(u.region || '').toUpperCase();
    if (scope === 'region' && (region === '' || myRegion !== region)) return;
    const roi = r2(a.cap > 0 ? a.pnl / a.cap * 100 : 0);
    const best = r2(a.best === null ? 0 : a.best);
    const winrate = a.trades > 0 ? Math.round(a.wins / a.trades * 100) : 0;
    const rate = fxRate(a.n, r2(a.pnl), roi, best, winrate, a.lastAt, nowMs);
    rows.push({
      kind: 'user',
      uid,
      username: u.username,
      region: myRegion,
      regionName: regionName(myRegion),
      n: a.n,
      pnl: r2(a.pnl),
      roi: roi,
      best: best,
      winrate: winrate,
      lastAt: a.lastAt,
      grade: rate.grade,
      score: rate.score
    });
  });

  const key = metric === 'pnl' ? 'pnl' : (metric === 'best' ? 'best' : 'roi');
  rows.sort((x, y) => {
    const dx = x[key];
    const dy = y[key];
    if (Math.abs(dx - dy) > 0.0001) return dy - dx;
    if (x.n !== y.n) return y.n - x.n;
    return y.lastAt - x.lastAt;
  });

  const total = rows.length;
  const out = [];
  let me = null;
  rows.forEach((row, i) => {
    const rank = i + 1;
    if (meUid && Number(row.uid) === meUid) me = Object.assign({ rank }, row);
    if (rank <= limit) out.push(Object.assign({ rank }, row));
  });

  return { total, rows: out, me };
}

/**
 * 战队排行榜：把成员的个人战绩按战队求和（口径与 PHP 版一致）。
 *   战队 roi = Σ成员 pnl / Σ成员 cap；best = 队内单局最高；地区取队长所在省份。
 *
 * @param {Array} users    [{id, username, region}]
 * @param {Array} records  [{user_id, data}]
 * @param {Array} teams    [{id, name, owner_uid, created_at}]
 * @param {Array} members  [{team_id, user_id, role, joined_at}]
 * @param {object} opts    {scope, region, metric, limit, meUid, asOf}
 */
function aggregateTeamLeaderboard(users, records, teams, members, opts) {
  opts = opts || {};
  const scope = opts.scope === 'region' ? 'region' : 'all';
  const region = String(opts.region || '').toUpperCase().trim();
  const metric = ['roi', 'pnl', 'best'].indexOf(opts.metric) >= 0 ? opts.metric : 'roi';
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 50));
  const meUid = Number(opts.meUid) || 0;

  const uMap = new Map();
  (users || []).forEach(u => uMap.set(Number(u.id), u));
  const agg = aggregateByUser(users, records, opts.asOf);

  const tMap = new Map();
  (teams || []).forEach(t => {
    const owner = uMap.get(Number(t.owner_uid)) || { username: '—', region: '' };
    tMap.set(Number(t.id), {
      kind: 'team',
      tid: Number(t.id),
      name: t.name,
      ownerUid: Number(t.owner_uid),
      ownerName: owner.username,
      region: String(owner.region || '').toUpperCase(),
      regionName: regionName(owner.region),
      memberCount: 0,
      n: 0,
      pnl: 0,
      cap: 0,
      best: null,
      trades: 0,
      wins: 0,
      lastAt: 0
    });
  });

  let myTeamId = 0;
  (members || []).forEach(m => {
    const tid = Number(m.team_id);
    const uid = Number(m.user_id);
    if (meUid && uid === meUid) myTeamId = tid;
    const t = tMap.get(tid);
    if (!t) return;
    t.memberCount += 1;
    const a = agg.get(uid);
    if (!a) return;
    t.n += a.n;
    t.pnl += a.pnl;
    t.cap += a.cap;
    t.trades += a.trades;
    t.wins += a.wins;
    if (a.best !== null && (t.best === null || a.best > t.best)) t.best = a.best;
    if (a.lastAt > t.lastAt) t.lastAt = a.lastAt;
  });

  const r2 = n => Math.round(n * 100) / 100;
  const nowMs = Date.now();
  const rows = [];
  tMap.forEach(t => {
    if (t.n < 1) return;
    if (scope === 'region' && (region === '' || t.region !== region)) return;
    const pnl = r2(t.pnl);
    const roi = r2(t.cap > 0 ? t.pnl / t.cap * 100 : 0);
    const best = r2(t.best === null ? 0 : t.best);
    const winrate = t.trades > 0 ? Math.round(t.wins / t.trades * 100) : 0;
    const rate = fxRate(t.n, pnl, roi, best, winrate, t.lastAt, nowMs);
    rows.push(Object.assign({}, t, {
      pnl: pnl,
      roi: roi,
      best: best,
      winrate: winrate,
      grade: rate.grade,
      score: rate.score
    }));
  });

  const key = metric === 'pnl' ? 'pnl' : (metric === 'best' ? 'best' : 'roi');
  rows.sort((x, y) => {
    const dx = x[key];
    const dy = y[key];
    if (Math.abs(dx - dy) > 0.0001) return dy - dx;
    if (x.n !== y.n) return y.n - x.n;
    if (x.memberCount !== y.memberCount) return y.memberCount - x.memberCount;
    return y.lastAt - x.lastAt;
  });

  const total = rows.length;
  const out = [];
  let me = null;
  rows.forEach((row, i) => {
    const rank = i + 1;
    if (myTeamId && Number(row.tid) === myTeamId) me = Object.assign({ rank }, row);
    if (rank <= limit) out.push(Object.assign({ rank }, row));
  });

  return { total, rows: out, me, myTeamId };
}

/** 从一行记录中推导出稳定且唯一的 ext_id（用于幂等去重） */
function deriveExt(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.ext_id) return String(row.ext_id);
  if (row.id) return String(row.id);
  if (row.ts) return 'ts_' + row.ts;
  if (row.at) return 'at_' + row.at;
  return null;
}

function safeParse(s) {
  if (s === null || s === undefined) return null;
  if (typeof s !== 'string') return s;
  try { return JSON.parse(s); } catch (e) { return null; }
}

// =====================================================================
// 导出（根据可用性选择实现）
// =====================================================================
const db = useSqlite ? buildSqlite() : buildJson();
// 评分函数（前端排行榜段位用，与 PHP fx_rate 等价）
db.fxRate = fxRate;

// 若以独立脚本方式运行（node server/db.js），执行一次建表/初始化并输出状态
if (require.main === module) {
  db.init();
  // eslint-disable-next-line no-console
  console.log('[db] 数据层已初始化，引擎 =', db.engine);
  // eslint-disable-next-line no-console
  console.log('[db] 数据库文件 =', useSqlite ? DB_PATH : JSON_PATH);
}

module.exports = db;
