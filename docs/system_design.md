# FX炒股 · 云端同步系统 — 架构设计 & 任务分解（设计稿，不含实现代码）

> 范围：在现有纯前端 PWA（`app/`：index.html + game.js ~150KB 单文件逻辑 + style.css + sw.js + manifest）之上，**增量**增加「云端后端 + 账号体系 + 云同步层 + 部署工具」。
> 原则：**对 game.js 低侵入**——保留原 localStorage 全量逻辑，仅在存档/读档/战绩/账本/设置 5 处追加云端同步；`API_BASE` 为空或未启用时，行为与原版 100% 一致。
> 根目录：`D:/文档/源码/fx炒股`（下文路径均相对此根）。

---

## 1. 实现方案 + 框架选型确认

### 1.1 核心难点
1. **单文件巨石 game.js（无模块系统）**：全部逻辑挂全局函数/变量，不能上 bundler。方案是用一个全局对象 `Cloud` 暴露同步 API，以 `try/catch` 包裹、失败即降级。
2. **同步必须非阻塞、零副作用**：网络错误 / 401 / 离线 都必须「静默忽略」，绝不抛错打断游戏。
3. **同域 + 跨域两种部署**：后端 `server/` 既可直接托管 `app/`（部署后「网站主页 = 应用 + 云端」，同源免 CORS），也允许独立前端经 `cloud.config.js` 的 `API_BASE` 指向它（需 CORS）。
4. **SDK 下载严禁落 C 盘**：`tools/setup-env.py` 默认落到 `D:/fx-sdk`，可用环境变量 `FX_SDK_HOME` 覆盖；任何指向 C: 的请求直接拒绝。
5. **数据库零外部依赖**：`better-sqlite3` 是同步、单文件、无独立服务进程，最契合「个人/小团队一键部署」。

### 1.2 框架选型（确认采用默认栈）
| 层 | 选型 | 理由 |
|----|------|------|
| 后端运行时 | **Node.js + Express** | 轻量、生态成熟、与前端同语言 |
| 数据库 | **better-sqlite3** | 同步 API、单文件、零外部依赖 |
| 鉴权 | **jsonwebtoken + bcryptjs** | JWT 无状态鉴权；bcryptjs 纯 JS 免编译（避免原生编译坑） |
| 静态托管 | Express `express.static('app')` | 同源部署即「应用 + 云端」一体 |
| 跨域 | **cors** | 独立前端场景需要 |
| 配置 | **dotenv** | 服务端密钥/端点不入库 |
| 前端云层 | 原生 JS `app/cloud.js` + `app/cloud.config.js` | 不引入框架，保持与 game.js 同风格 |
| 部署工具 | **Python 3**（跨平台）`tools/*.py` | 复用现有 `tools/` 的 Python 构建脚本习惯 |
| 容器化 | **Docker**（可选）`server/Dockerfile` | 一键云端部署 |

### 1.3 架构模式
- 后端：**分层 REST**（Router → Service → Db），鉴权用中间件 `requireAuth`。
- 前端：**适配器/门面（Facade）** 模式——`Cloud` 对 game.js 暴露极简同步风格调用，内部用 `fetch` + `async` 实现；game.js 只在 5 个点调用，且都包在 `if (Cloud?.enabled)` 守卫后。
- 数据归属：**所有云数据按 `user_id` 隔离**，服务端以 JWT 中的 `uid` 强制限定行级权限，客户端无法越权读他人数据。

### 1.4 部署形态
- **形态 A（推荐）**：`server/` 同时托管 `app/`，部署后访问根路径即游戏，API 在 `/api` 同源。`cloud.config.js` 的 `API_BASE` 留空即走同源相对路径。
- **形态 B（独立前端）**：前端静态托管在别处（如现有 `https://fx-protocol-sim.app.workbuddy.host`），`cloud.config.js` 填 `API_BASE=https://<你的服务>/api`；服务端开 CORS（默认 `*`，生产填具体源）。

---

## 2. 完整文件清单（相对根目录）

| 路径 | 职责 | 状态 |
|------|------|------|
| `server/package.json` | 后端依赖与脚本（start/dev/db:init） | 新建 |
| `server/config.js` | 读取 `.env`/环境变量，导出 PORT、JWT_SECRET、WORKBUDDY_* 端点、CORS_ORIGIN、ALLOW_REGISTER、DB_PATH | 新建 |
| `server/db.js` | better-sqlite3 初始化、建表/索引、封装 prepared statement 的 CRUD | 新建 |
| `server/auth.js` | 注册/登录/WorkBuddy 登录/me；bcrypt 校验 + JWT 签发 | 新建 |
| `server/middleware.js` | `requireAuth`：校验 `Authorization: Bearer`、注入 `req.uid` | 新建 |
| `server/data.js` | save/records/ledger/settings 的 GET/PUT/POST 路由，全部按 `req.uid` 隔离 | 新建 |
| `server/utils.js` | 统一响应信封 `ok()` / `fail()` 与错误码 | 新建 |
| `server/server.js` | 组装 Express：cors、json body、静态托管 `app/`、挂载 `/api` 路由、404/错误处理、监听端口 | 新建 |
| `server/Dockerfile` | 基于 node:20-alpine 的镜像构建与运行 | 新建 |
| `server/.dockerignore` | 排除 node_modules/.env/data | 新建 |
| `server/.env.example` | 环境变量样例（JWT_SECRET、端口、WorkBuddy 端点、CORS、ALLOW_REGISTER、DB_PATH） | 新建 |
| `server/.gitignore` | 忽略 node_modules/.env/data/*.db | 新建 |
| `app/cloud.config.js` | **用户唯一需要填的文件**：`CLOUD_CONFIG={API_BASE, WB_LOGIN}` 全局变量 | 新建 |
| `app/cloud.js` | 全局 `Cloud` 对象：init/prefetch/登录注册/登出 + 5 个 sync* 方法；全部 `try/catch` 降级 | 新建 |
| `app/index.html` | ① 在 `<script src="game.js">` 前插入 `cloud.config.js`、`cloud.js` 两个 script；② 新增登录 overlay 标记 | 修改 |
| `app/game.js` | 5 处集成点（见第 8 节）：`boot` 初始化、`saveProgress`/`loadSave`/`clearSave`/`saveResult`/设置变更 | 修改 |
| `app/style.css` | 追加登录 overlay 与表单样式（`.auth-overlay` 等） | 修改 |
| `tools/deploy-cloud.py` | 自动配置部署工具：环境自检 → 安装依赖 → 构建 → 启动（node 或 docker）→ 打印访问地址与手动步骤 | 新建 |
| `tools/setup-env.py` | 非 C 盘 SDK 自动下载工具：读 `env.config.json`，默认 `D:/fx-sdk` 或 `FX_SDK_HOME`，拒绝 C: | 新建 |
| `tools/env.config.json` | SDK 下载地址清单 + 目标盘配置（gradle/nsis/android build-tools/platform-tools/微信开发者工具 等） | 新建 |
| `README.md` | 主说明书：架构图、部署（自动/手动）、账号体系、cloud.config.js 填写、SDK 下载、FAQ | 新建 |
| `docs/system_design.md` | 本设计文档 | 新建 |
| `docs/sequence-diagram.mermaid` | 第 5 节时序图（4 个 flow） | 新建 |
| `docs/class-diagram.mermaid` | 附录 A 类/数据模型图 | 新建 |

> 注：`app/sw.js` 与 `app/manifest.webmanifest` **不改动**；`sw.js` 的缓存策略对 `/api/*` 需放行（不缓存 API 响应），设计师会在 `setup-env.py`/README 的「注意」中提示：若 `app/` 由后端同源托管，`sw.js` 已存在的缓存逻辑需确认不拦截 `/api`（现有 sw.js 通常只缓存静态资源，建议加 `/api` 透传规则——列入 T05 的验证项）。

---

## 3. 数据库表结构（better-sqlite3，文件 `server/data/app.db`）

时间戳统一用 **epoch 毫秒（INTEGER）**，与客户端 `Date.now()` 一致。所有业务表以 `user_id` 行级隔离。

```sql
-- 用户
CREATE TABLE users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT    NOT NULL,
  pass_hash   TEXT    NOT NULL,                -- bcryptjs 哈希
  wb_uid      TEXT    NULL,                    -- WorkBuddy 用户标识（可空）
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NULL
);
CREATE UNIQUE INDEX idx_users_username ON users(username);
CREATE UNIQUE INDEX idx_users_wb_uid   ON users(wb_uid);

-- 进行中存档（每用户一份，PUT 覆盖）
CREATE TABLE saves (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT    NOT NULL,                -- JSON，形状同 fx_save_v1
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_saves_user ON saves(user_id);

-- 战绩档案（客户端 ext_id 去重追加）
CREATE TABLE records (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ext_id     TEXT    NOT NULL,                -- 客户端 rec.id
  data       TEXT    NOT NULL,                -- JSON 单条战绩
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_records_user_ext ON records(user_id, ext_id);
CREATE INDEX       idx_records_user_ct  ON records(user_id, created_at);

-- 累计账本（与 records 同 ext_id 去重）
CREATE TABLE ledgers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ext_id     TEXT    NOT NULL,
  data       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_ledgers_user_ext ON ledgers(user_id, ext_id);
CREATE INDEX       idx_ledgers_user_ct  ON ledgers(user_id, created_at);

-- 设置（每用户一份 JSON blob）
CREATE TABLE settings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT    NOT NULL,                -- JSON 设置对象
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_settings_user ON settings(user_id);
```

> 库开启 `PRAGMA foreign_keys = ON;`，`users` 删除级联清理其全部数据。`DB_PATH` 可覆盖（默认 `server/data/app.db`，已被 `.gitignore` 忽略）。

---

## 4. REST API 接口契约

- **Base Path**：`/api`（同源时前端用相对路径；跨域时用 `API_BASE` 全路径）。
- **鉴权**：除注册/登录/WorkBuddy 登录/`/config` 外，全部需 `Authorization: Bearer <jwt>`。
- **统一响应信封**：
  ```json
  { "code": 0, "message": "", "data": { } }      // 成功
  { "code": 401, "message": "invalid token", "data": null }  // 失败，HTTP 状态同步
  ```
  `code`：0 成功；4xx/5xx 对应错误（400 参数错、401 未鉴权/凭证错、409 冲突、500 服务端）。HTTP 状态码与 `code` 一致。
- **JWT**：HS256，`payload={uid,username}`，密钥 `JWT_SECRET`，默认过期 `30d`。

### 4.1 鉴权
| 方法 | 路径 | 鉴权 | 请求体 | 响应 data |
|------|------|------|--------|-----------|
| POST | `/api/auth/register` | 公开（受 `ALLOW_REGISTER` 控制） | `{username, password}` | `{token, user:{id,username}}` |
| POST | `/api/auth/login` | 公开 | `{username, password}` | `{token, user}` |
| POST | `/api/auth/workbuddy` | 公开 | `{token}`（WorkBuddy 登录态令牌） | `{token, user, isNew}` |
| GET  | `/api/auth/me` | Bearer | — | `{user}` |
| GET  | `/api/config` | 公开 | — | `{wbEnabled, allowRegister, apiVersion}` |

示例（登录）：
```http
POST /api/auth/login
{ "username": "alice", "password": "s3cret" }
→ 200 { "code":0, "message":"", "data": { "token":"eyJ...", "user":{"id":1,"username":"alice"} } }
```

### 4.2 数据（均需 Bearer）
| 方法 | 路径 | 说明 | 请求体 | 响应 data |
|------|------|------|--------|-----------|
| GET  | `/api/data/save` | 取进行中存档 | — | `{save: <obj|null>, updatedAt: <ms|null>}` |
| PUT  | `/api/data/save` | 覆盖式保存 | `{save: <obj>}` | `{ok:true, updatedAt:<ms>}` |
| GET  | `/api/data/records` | 取全部战绩 | — | `{records: [<obj>...]}` |
| POST | `/api/data/records` | 批量追加（按 `ext_id` 去重） | `{records: [<obj>...]}` | `{ok:true, count:N}` |
| GET  | `/api/data/ledger` | 取账本 | — | `{ledger: [<obj>...]}` |
| POST | `/api/data/ledger` | 批量追加（按 `ext_id` 去重） | `{ledger: [<obj>...]}` | `{ok:true, count:N}` |
| GET  | `/api/data/settings` | 取设置 | — | `{settings: <obj|null>}` |
| PUT  | `/api/data/settings` | 覆盖式保存 | `{settings: <obj>}` | `{ok:true, updatedAt:<ms>}` |

示例（保存进度）：
```http
PUT /api/data/save
Authorization: Bearer eyJ...
{ "save": { "v":1, "at":1717000000000, "ms":400, "sym":{...}, "S":{...} } }
→ 200 { "code":0, "message":"", "data": { "ok":true, "updatedAt":1717000000123 } }
```
示例（追加战绩）：
```http
POST /api/data/records
Authorization: Bearer eyJ...
{ "records": [ { "id":"lq3...", "ts":1717000000000, "win":true, ... } ] }
→ 200 { "code":0, "message":"", "data": { "ok":true, "count":1 } }
```

> 合并策略：**存档/设置** 云端为「全量覆盖」（每用户一份，PUT 直接 replace）；**战绩/账本** 云端为「仅追加不存在的」（`ext_id` 唯一约束，已存在则跳过），保证多端不会互相覆盖历史。

---

## 5. 程序调用流程时序图（mermaid）

> 完整图见 `docs/sequence-diagram.mermaid`。以下为内嵌摘要（4 个关键 flow）。

### ① 注册 / 登录拿 token
```mermaid
sequenceDiagram
    actor U as 用户
    participant O as 登录Overlay
    participant C as Cloud(cloud.js)
    participant S as server
    U->>O: 输入账号密码，点登录
    O->>C: Cloud.login(u,p)
    C->>S: POST /api/auth/login {u,p}
    S->>S: bcrypt.compare → 签发JWT
    S-->>C: 200 {code:0,data:{token,user}}
    C->>C: localStorage 存 token(CLOUD_TOKEN)
    C->>O: 关闭overlay，Cloud.authed=true
    O->>O: 触发 prefetch（拉取云端存档/设置）
```

### ② 保存进度（localStorage + 云端）
```mermaid
sequenceDiagram
    participant G as game.js saveProgress
    participant LS as localStorage
    participant C as Cloud
    participant S as server
    G->>LS: setItem(fx_save_v1, snap)
    G->>C: Cloud.syncSave(snap)
    C->>C: enabled && online?
    alt 在线
        C->>S: PUT /api/data/save {save} Bearer
        S->>S: upsert saves(user_id)
        S-->>C: 200 {code:0}
    else 离线/失败
        C-->>G: 静默忽略（本地已存）
    end
```

### ③ 读档（云端优先，回退本地）
```mermaid
sequenceDiagram
    participant B as boot()
    participant C as Cloud
    participant S as server
    participant LS as localStorage
    participant G as resumeGame
    B->>C: Cloud.prefetch()
    C->>S: GET /api/data/save Bearer
    S-->>C: {save, updatedAt}
    C->>C: 比较 cloud.at vs 本地 SAVE_KEY.at
    alt 云端更新
        C->>LS: setItem(fx_save_v1, cloudSnap)
    end
    Note over G: 之后 renderResumeRow()/resumeGame() 走原逻辑读本地
```

### ④ 离线回退（完全退回 localStorage）
```mermaid
sequenceDiagram
    participant G as game.js
    participant C as Cloud
    participant LS as localStorage
    G->>LS: 原有读写（不受任何影响）
    G->>C: Cloud.syncX(...)
    C->>C: API_BASE空/离线/401?
    alt 是
        C-->>G: 直接 return，零副作用
    end
    Note over G,LS: 行为与原版完全一致 → 完全回退 localStorage
```

---

## 6. 任务分解列表（有序、含依赖，按实现顺序）

> 硬约束：≤5 个任务、每任务 ≥3 个文件、按模块分组、T01 为项目基础设施。工程师按 T01→T05 顺序交付。

| Task | 名称 | 交付文件 | 依赖 | 优先级 |
|------|------|----------|------|--------|
| **T01** | 项目基础设施 | `server/package.json`, `server/config.js`, `server/.env.example`, `server/Dockerfile`, `server/.dockerignore`, `server/.gitignore`, `app/cloud.config.js` | 无 | P0 |
| **T02** | 后端数据层与鉴权 | `server/db.js`, `server/auth.js`, `server/middleware.js` | T01 | P0 |
| **T03** | 后端业务 API 与静态托管 | `server/data.js`, `server/server.js`, `server/utils.js` | T02 | P0 |
| **T04** | 前端云同步层与登录 UI | `app/cloud.js`, `app/index.html`, `app/style.css` | T01 | P1 |
| **T05** | 游戏集成 + 部署工具 + 文档 | `app/game.js`, `tools/deploy-cloud.py`, `tools/setup-env.py`, `tools/env.config.json`, `README.md` | T03, T04 | P1 |

依赖图（mermaid）：
```mermaid
graph TD
    T01[T01 项目基础设施] --> T02[T02 后端数据层与鉴权]
    T01 --> T04[T04 前端云同步层与登录UI]
    T02 --> T03[T03 后端API与静态托管]
    T03 --> T05[T05 游戏集成+部署工具+文档]
    T04 --> T05
```

**任务要点（给工程师的提示，非实现）**：
- T01：把 `cloud.config.js` 写成「用户只改顶部常量」；`.env.example` 注释清楚每个变量。
- T02：`db.js` 启动即建表（幂等 `CREATE TABLE IF NOT EXISTS`）；`auth.js` 注册时 `bcryptjs.hash(pw,10)`，登录 `compare`；`middleware.js` 解析 Bearer。
- T03：`server.js` 用 `express.static(path.join(__dirname,'..','app'))` 托管前端；`/api` 路由挂载；对所有非 `/api`、非静态返回 `app/index.html` 兜底（SPA 友好）。
- T04：`Cloud` 所有网络调用包 `try/catch` 且 `await` 不阻塞 UI；未启用时 `enabled=false`，所有 sync* 直接 return。
- T05：严格按第 8 节 5 个集成点改；`setup-env.py` 任何 C: 路径直接报错退出；README 覆盖自动+手动部署。

---

## 7. 依赖包清单（`server/package.json`）

```json
{
  "name": "fx-cloud-server",
  "version": "1.0.0",
  "private": true,
  "type": "commonjs",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js",
    "db:init": "node server/db.js"
  },
  "dependencies": {
    "express": "^4.19.2",
    "better-sqlite3": "^11.3.0",
    "jsonwebtoken": "^9.0.2",
    "bcryptjs": "^2.4.3",
    "cors": "^2.8.5",
    "dotenv": "^16.4.5"
  }
}
```
> `better-sqlite3` 是预编译二进制包，安装无需本地编译链；若环境特殊可在 `setup-env.py` 提示用 `npm ci` 并确保 Node 20+。

---

## 8. game.js / index.html 具体集成点

> 行号基于当前 `app/game.js`（约 4176 行）；改动都是**追加**，不删不改原逻辑。

### 8.1 `index.html`
- **脚本顺序**（当前 line 434 `<script src="game.js">` 之前）插入两行：
  ```html
  <script src="cloud.config.js"></script>
  <script src="cloud.js"></script>
  <script src="game.js"></script>
  ```
  理由：`CLOUD_CONFIG` 必须最先定义；`Cloud` 须在 `game.js` 的 `boot()` 调用前存在。
- **登录 overlay**（在 `</body>` 前，confirm-layer 之后，约 line 432 后）新增：
  ```html
  <div class="auth-overlay hidden" id="authOverlay">
    <div class="auth-card">
      <div class="auth-tabs">…登录 / 注册 / WorkBuddy…</div>
      <input id="authUser" /> <input id="authPass" type="password" />
      <button id="authSubmit">登录</button>
      <button id="authWb">用 WorkBuddy 登录</button>
      <button id="authLogout" hidden>退出登录</button>
    </div>
  </div>
  ```

### 8.2 `app/style.css`
- 追加 `.auth-overlay` / `.auth-card` / `.auth-tabs` / `.hidden` 等样式，视觉沿用现有 `.overlay`/`.confirm-card` 风格（毛玻璃、圆角、居中）。

### 8.3 `app/game.js` —— 5 处（含设置共 6 处）集成点
| # | 函数 / 位置 | 改法 |
|---|-------------|------|
| G1 | `boot()` ~line 4146，在 `bindSave();`（line 4157）之后新增一行 | `Cloud.init();`（读 `CLOUD_CONFIG`，有 token 则 `me` 校验，未登录弹 overlay；随后 `Cloud.prefetch()` 拉取云端存档/设置覆盖本地） |
| G2 | `saveProgress()` ~line 2287，原 `localStorage.setItem(SAVE_KEY, JSON.stringify(snapState()));`（line 2290）改为先存变量再追加 | `const snap = snapState(); localStorage.setItem(SAVE_KEY, JSON.stringify(snap)); if (Cloud?.enabled) Cloud.syncSave(snap);` |
| G3 | `loadSave()` 不改逻辑；在 `boot()` 的 `Cloud.init()` 内调用 `Cloud.prefetch()`（见 G1）。`prefetch` 拉到云端存档后，若 `cloud.at > 本地 SAVE_KEY.at` 则 `localStorage.setItem(SAVE_KEY, cloudSnap)`——之后 `renderResumeRow()`（line 2317）/`resumeGame()`（line 2330）**原逻辑零改动**即可读到云端优先的存档 | （无 game.js 改行，仅靠 prefetch 预写本地） |
| G4 | `clearSave()` ~line 2306，`removeItem` 之后追加 | `if (Cloud?.enabled) Cloud.clearCloudSave();` |
| G5 | `saveResult()` ~line 2247，`recWrite(list)` 与 `ledPush(rec)` 成功后追加 | `if (Cloud?.enabled) { Cloud.syncRecords([rec]); Cloud.syncLedger([ledRow(rec)]); }` |
| G6 | 设置同步（新增 `collectSettings()`/`applySettings()`/`saveSettings()` 三个 helper） | 在以下 4 处「写设置」后调用 `saveSettings()`：<br>• `bindBgm` 中 `bgmSet` 写 `BGM_KEY` 处 ~line 3423<br>• `bindIntro` 的 `segBind('introSeg', on=>{...})` 回调内 ~line 4120<br>• `bindLobby` 的 `$('btnEnter')` 在 `startGame(...)` 之后 ~line 3077（记录 cap/lev/ms 默认）<br>• `startGuide`/`guideDone` 写 `GUIDE_KEY` 处 ~line 1979<br>`saveSettings()` 把 `{bgm:{on,idx}, intro, guide, cap, lev, ms}` 写本地 `fx_settings_v1` 并 `Cloud.syncSettings(obj)`；`Cloud.prefetch()` 内若云端设置存在则 `applySettings()` 反向写回分散的各个 key |

> **离线/降级保证**：`Cloud.*` 每个方法第一句 `if (!this.enabled || !this.online) return;`，`fetch` 包 `try/catch`，失败仅 `console.warn` 不抛。即便 `cloud.config.js` 的 `API_BASE` 为空，`Cloud.enabled` 为 `false`，全部 sync* 直接 return——**与原版行为完全一致**。

---

## 9. 待明确事项（需用户决策 + 推荐默认值）

| 项 | 问题 | 推荐默认 |
|----|------|----------|
| **WorkBuddy 接入方式** | 具体 OAuth 端点 / 客户端凭证如何获取？先占位 | 采用「令牌透传」：前端拿 WorkBuddy 登录态 token → `POST /api/auth/workbuddy {token}` → 后端用 `WORKBUDDY_USERINFO_URL` 校验并取用户标识，再用 `wb_uid` 建/查账号、签发本应用 JWT。`cloud.config.js` 与 `.env` 提供 `WB_TOKEN_URL` / `WB_USERINFO_URL` 占位（如 `https://open.workbuddy.host/oauth/...`），**由用户填写**；未填则「用 WorkBuddy 登录」按钮隐藏。 |
| **是否允许公开注册** | 陌生人能否自助注册？ | `ALLOW_REGISTER=true`（个人/小团队开箱即用）；生产可设 `false`，仅走 WorkBuddy 登录。注册接口在 `false` 时返回 403。 |
| **CORS 允许源** | 独立前端部署在哪些域？ | 默认 `CORS_ORIGIN=*`（同源部署无需跨域）；生产填具体源，如 `https://fx.example.com`。 |
| **JWT 过期时长** | 多久失效？ | `JWT_EXPIRES_IN=30d`，平衡易用与安全；可改 `7d`/`1h`。 |
| **数据库文件位置** | 存哪？ | `DB_PATH=server/data/app.db`（已被 `.gitignore` 忽略），可用环境变量覆盖。 |
| **单存档策略** | 多端并存？ | 每用户**仅一份**进行中存档（`saves` UNIQUE user_id，PUT 覆盖），以「最后保存者胜」。 |
| **战绩/账本冲突** | 多端历史不一致？ | 云端**仅追加** `ext_id` 不存在的项；本地为准、互不覆盖。 |
| **WorkBuddy 账号与密码账号关系** | 能否绑定？ | 二者独立：`wb_uid` 与 `username` 分开；WorkBuddy 首次登录自动建号（`username = wb_<uid前8位>`，可在 overlay 补全昵称）。 |
| **`sw.js` 对 `/api` 的缓存** | 现有 Service Worker 是否误缓存 API？ | 需确认 `sw.js` 不对 `/api/*` 做缓存（透传网络）；T05 验证项，README「注意」中提示。 |

---

## 附录 A：数据结构与接口类图（mermaid）
> 完整见 `docs/class-diagram.mermaid`。

```mermaid
classDiagram
    class CLOUD_CONFIG {
        +string API_BASE
        +bool WB_LOGIN
    }
    class Cloud {
        +bool enabled
        +bool authed
        +string token
        +init() void
        +prefetch() void
        +showAuth() void
        +register(u,p) Promise~void~
        +login(u,p) Promise~void~
        +workbuddyLogin(t) Promise~void~
        +logout() void
        +syncSave(snap) void
        +clearCloudSave() void
        +syncRecords(r) void
        +syncLedger(r) void
        +syncSettings(o) void
    }
    class User {
        +int id
        +string username
        +string pass_hash
        +string wb_uid
        +int created_at
    }
    class Save {
        +int id
        +int user_id
        +string data
        +int updated_at
    }
    class GameRecord {
        +int id
        +int user_id
        +string ext_id
        +string data
        +int created_at
    }
    class Ledger {
        +int id
        +int user_id
        +string ext_id
        +string data
        +int created_at
    }
    class Settings {
        +int id
        +int user_id
        +string data
        +int updated_at
    }
    class Db {
        +init() void
        +upsertSave(uid,data,ts) void
        +getSave(uid) Save
        +appendRecords(uid,recs) int
        +appendLedger(uid,rows) int
        +upsertSettings(uid,data,ts) void
        +getSettings(uid) Settings
    }
    class AuthService {
        +register(u,p) Token
        +login(u,p) Token
        +workbuddy(t) Token
        +me(t) User
    }
    class DataService {
        +getSave(uid) obj
        +putSave(uid,obj) void
        +getRecords(uid) list
        +postRecords(uid,list) int
        +getLedger(uid) list
        +putSettings(uid,obj) void
    }
    User "1" --> "0..1" Save : owns
    User "1" --> "*" GameRecord : owns
    User "1" --> "*" Ledger : owns
    User "1" --> "0..1" Settings : owns
    Db ..> User
    Db ..> Save
    Db ..> GameRecord
    Db ..> Ledger
    Db ..> Settings
    AuthService ..> Db
    DataService ..> Db
    Cloud ..> CLOUD_CONFIG : reads
```

## 附录 B：共享约定（Shared Knowledge，给工程师）
- 响应信封统一 `{code, message, data}`；`code:0` 成功。
- 鉴权统一 `Authorization: Bearer <jwt>`，`payload={uid,username}`。
- 时间戳统一 **epoch 毫秒（INTEGER）**，与客户端 `Date.now()` 一致；JSON 内日期字符串用 ISO 8601（仅战绩 `ts` 字段，UI 展示用）。
- 所有云端写操作**非阻塞 + 失败静默**，绝不抛错影响游戏。
- 前端 `cloud.config.js` 是用户唯一需编辑文件；其余前端改动对 `API_BASE` 为空时完全无副作用。
- `tools/setup-env.py`：**严禁写入 C 盘**，默认 `D:/fx-sdk` 或 `FX_SDK_HOME`，命中 C: 立即退出并报错。
