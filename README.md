# F/X PROTOCOL · 外汇模拟交易终端（含云端同步）

一个纯前端的 PWA 外汇模拟交易终端，原本所有数据存在浏览器 `localStorage`。
本仓库在**保留原版全量本地逻辑**的前提下，增量加入了一套**云端后端 + 前端云同步层 + 部署工具**：
当 `app/cloud.config.js` 中的 `API_BASE` 为空时，全部云同步**零副作用**，游戏行为与原版 100% 一致。

> 详细架构、类图与序列图见 [`docs/`](docs/system_design.md)、[`docs/class-diagram.mermaid`](docs/class-diagram.mermaid)、[`docs/sequence-diagram.mermaid`](docs/sequence-diagram.mermaid)。

---

## 一、项目简介

- **游戏本体**：`app/index.html` + `app/game.js`（约 4200 行，所有玩法逻辑）+ `app/style.css` + `app/sw.js`（离线缓存）+ `app/manifest.webmanifest`（PWA）。
- **云端后端**：`server/`（Node.js + Express + better-sqlite3），提供账号体系与进度/战绩/账本/设置的跨设备同步。
- **前端云同步层**：`app/cloud.js`（全局 `window.Cloud`），低侵入地挂在原版 6 处逻辑上。
- **部署工具**：`tools/deploy-cloud.py`（自动配置与部署）、`tools/setup-env.py`（非 C 盘 SDK 下载）。

**核心设计原则**：云同步是「增量叠加」，不是「重写」。原版 `localStorage` 全量逻辑一字未删，仅在指定 6 处追加云端调用；`API_BASE` 为空时这些调用全部 `return`，游戏照常离线运行。

---

## 二、系统架构

```
┌───────────────────────── 浏览器（前端 PWA） ─────────────────────────┐
│  app/index.html · game.js · style.css · sw.js · manifest.webmanifest  │
│  app/cloud.config.js  ← 用户唯一需编辑的文件（填 API_BASE）            │
│  app/cloud.js        ← window.Cloud：登录 UI + 同步层（零副作用开关）  │
│  app/sw.js          ← 离线缓存，但 /api 请求一律直连后端、不缓存       │
└───────────────┬───────────────────────────────────┬──────────────────┘
                │  fetch /api/* (Bearer JWT)          │  GET / (同源静态托管)
                ▼                                     ▼
┌───────────────────────── 云端后端 server/ ────────────────────────────┐
│  server.js (Express) ── /api/auth  /api/data  /api/config             │
│  auth.js · data.js · middleware.js · db.js · utils.js · config.js      │
│  存储：better-sqlite3（缺失时自动回退 JSON 文件，零依赖可跑）           │
└──────────────────────────────────────────────────────────────────────┘
```

数据模型（详见 `docs/system_design.md`）：

| 数据 | 本地 key | 云端表 | 同步时机 |
|------|----------|--------|----------|
| 进行中进度快照 | `fx_save_v1` | `saves` | 每次存档 / 返回首页时 `syncSave`；登录后 `prefetch` 若云端更新则回写本地 |
| 战绩档案 | `fx_records_v1` | `records` | 每次结算 `syncRecords([rec])` |
| 累计账本 | `fx_ledger_v1` | `ledgers` | 每次结算 `syncLedger([ledRow])` |
| 设置项 | `fx_bgm_v1` 等 | `settings` | 切 BGM / 开场动画 / 引导 / 开局时 `saveSettings` |

---

## 三、目录结构

```
fx炒股/
├── app/                      # 前端（原版 + 云端增量）
│   ├── index.html           # 已注入 cloud.config.js / cloud.js，并新增登录浮层
│   ├── game.js              # 原版玩法（低侵入 6 处追加云端调用）
│   ├── cloud.js             # 新增：window.Cloud 云同步层 + 登录 UI 逻辑
│   ├── cloud.config.js      # 新增：用户唯一需改的文件（API_BASE）
│   ├── style.css            # 已追加 .auth-overlay 毛玻璃样式
│   ├── sw.js                # 已改：/api 请求透传、不缓存
│   ├── manifest.webmanifest
│   ├── audio/ icons/        # 静态资源
├── server/                  # 云端后端（新增）
│   ├── server.js            # Express 入口：路由 + 静态托管 + SPA 回退
│   ├── config.js            # 读 .env，导出 PORT/JWT_SECRET/...（缺密钥即退出）
│   ├── db.js                # 数据层（better-sqlite3，缺失回退 JSON）
│   ├── auth.js              # /api/auth 注册/登录/WorkBuddy/me
│   ├── data.js              # /api/data 进度/战绩/账本/设置
│   ├── middleware.js        # requireAuth（Bearer JWT）
│   ├── utils.js             # ok/fail 统一响应信封
│   ├── package.json
│   ├── Dockerfile  .dockerignore  .gitignore  .env.example
├── tools/                   # 部署与构建工具（新增）
│   ├── deploy-cloud.py      # 自动配置 + 部署（docker/node/init/status）
│   ├── setup-env.py         # 非 C 盘 SDK 自动下载（绝不写 C 盘）
│   └── env.config.json      # SDK 清单（NSIS/Gradle/Android/微信开发者工具）
├── docs/                    # 架构文档与图（由架构师产出）
└── README.md                # 本文件
```

---

## 四、客户端只需改一处 ⭐

```
app/cloud.config.js
```

```js
window.CLOUD_CONFIG = {
  API_BASE: '',      // ← 填这里！后端 /api 前缀地址；留空 '' 则完全走本地（无云端）
  WB_LOGIN: true     // 是否允许显示 WorkBuddy 登录入口（最终以后端状态为准）
};
```

- **同源部署**（同一台 server 同时托管前端与 `/api`）：`API_BASE` 可留空 `''`，或填 `https://你的域名/api`。
- **独立前端**（前端部署在别处）：填后端完整地址，例如 `https://fx-cloud.example.com/api`。
- **留空即纯本地**：所有云同步代码直接 `return`，与原版行为完全一致，零报错、零网络请求。
- WorkBuddy 的 `client_id` / `client_secret` **不要写在这个文件里**（前端可见 = 等于泄露），只填在服务端配置。

---

## 五、账号体系

后端提供三类登录方式（`server/auth.js` / `php-server/api/lib/auth.php`）：

1. **注册 / 登录**（用户名 + 密码）
   - 受 `ALLOW_REGISTER` 控制；`false` 时注册接口返回 403（生产建议关闭，改用 WorkBuddy 或手动建号）。
   - 密码长度 ≥ 4，使用 `bcrypt`（PHP 为 `password_hash`）哈希存储。
   - 登录成功签发 JWT（`{uid, username}`），有效期由 `JWT_EXPIRES_IN` 决定（默认 30 天）。
2. **WorkBuddy 单点登录（OAuth 2.1 授权码流程）**
   - 点「使用 WorkBuddy 登录」→ 整页跳到 WorkBuddy 官方授权页 → 用户授权 → 回调本站 → 后端用 `code` 换 `access_token` → 用 `open_id` 落库/复用账号 → 跳回游戏页并自动登录。
   - 用户全程不接触密码，本站也拿不到密码；`client_secret` 只在服务端参与换令牌。
   - 只在服务端**同时配好** `client_id` 与 `client_secret` 时按钮才出现，否则自动隐藏（fail-closed，不会出现"点了没反应"）。

> JWT 与用户信息存储在前端 `localStorage`（`fx_token` / `fx_user`，由 `cloud.js` 私有管理）。

---

## 六、WorkBuddy 登录（已内置官方端点，只需两个值）

### 6.1 端点（已写死在代码里，无需配置）

以下四个地址来自 **WorkBuddy 开放平台官方文档**（<https://open.workbuddy.cn/docs/openapi>），
已实测可达（授权端点 302 → 登录页；令牌端点对错误 code 返回 `invalid_grant`）：

| 用途 | 方法 | 地址 |
|---|---|---|
| 授权页（第三方应用授权） | GET | `https://www.workbuddy.cn/openapi/v2/authorize` |
| 换 / 刷新令牌 | POST | `https://www.workbuddy.cn/openapi/v2/token` |
| 取用户资料 | GET | `https://www.workbuddy.cn/openapi/v2/user/profile` |
| 授权范围（scope） | — | `user.profile.readable` |

它们默认由 `WORKBUDDY_BASE=https://www.workbuddy.cn` 推导，代码位置：
`server/config.js` 与 `php-server/api/config.php` 的 `workbuddy` 段。**正常不用改。**

### 6.2 唯一需要填的两个值：`client_id` / `client_secret`

这两个值**不是公开信息**，只能由平台在「创建应用」时一次性生成，无法凭空获取，
也不能从别处借用（平台的回调地址白名单会拒绝）。获取方式（约 3 分钟，只需一次）：

1. 打开 <https://open.workbuddy.cn> → 用 WorkBuddy 账号登录 → 完成开发者入驻。
2. 进入「应用管理 / 创建新应用」，类型选 **Buddy 应用**（或硬件应用）。
3. 三个必填项：
   - 应用名称：`F/X PROTOCOL`（会显示在授权页上）
   - **OAuth 回调地址**（原样复制，Node 与 PHP 略有不同）：
     - PHP 虚拟主机：`https://你的域名/api/wb-callback.php`
     - Node 服务：`https://你的域名/api/auth/workbuddy/callback`
     - 本地调试可加：`http://127.0.0.1:3000/api/auth/workbuddy/callback`
   - 授权列表 / scope：勾选 `user.profile.readable`
4. 创建后立刻复制 **Client ID** 与 **Client Secret**（Secret 只显示一次）。

### 6.3 填到哪里

- **Node**：`server/.env`
  ```
  WORKBUDDY_CLIENT_ID=你的ID
  WORKBUDDY_CLIENT_SECRET=你的SECRET
  # 若回调地址不用自动推导，再补一行（必须与平台登记的一致）
  # WORKBUDDY_REDIRECT_URI=https://你的域名/api/auth/workbuddy/callback
  ```
- **PHP**：`php-server/api/config.php` 的 `workbuddy` 段
  ```php
  'client_id'     => '你的ID',
  'client_secret' => '你的SECRET',
  ```
- 前端 `app/cloud.config.js` **不用改**，按钮会自动出现。

### 6.4 自检

```bash
python tools/wb-oauth-check.py --php --origin https://你的域名
python tools/wb-oauth-check.py --origin https://你的域名            # Node
python tools/wb-oauth-check.py --php --origin https://你的域名 --live https://你的域名
```

脚本会检查：三个官方端点是否可达、两个值是否已填写、后端 `/auth/workbuddy/status` 是否真的 `enabled`，
并打印**必须原样登记到开放平台**的回调地址（这里写错是这类接入最常见的失败原因）。

> ⚠️ 脚本不会谎报"凭据有效"：平台对 `client_id`/`client_secret` 的判定发生在真实授权码交换时，
> 拿假 code 试探只会先返回 `invalid_grant`，与凭据对错无关。凭据是否可用，只能靠**实际登录一次**确认。

### 6.5 流程与安全要点

```
浏览器                    本站后端                         WorkBuddy
  │ 点登录                  │                                │
  ├──GET /start───────────▶│ 生成签名 state(10min, 含回跳页)  │
  │◀──302 authorize────────┤                                │
  ├─────────────授权页──────────────────────────────────────▶│ 用户登录+确认
  │◀──302 回调 ?code&state───────────────────────────────────┤
  ├──GET /callback────────▶│ 校验 state → POST token         │
  │                        ├─────────client_id/secret──────▶│
  │                        │◀────────access_token+open_id───┤
  │                        │ GET user/profile (Bearer)      │
  │                        │ 按 open_id 建/复用本地账号       │
  │◀──302 回原页面?wb_ticket┘                                │
  ├──POST /exchange {ticket}▶ 换正式 JWT（3 分钟一次性）      │
```

- `state` 是签名 JWT（10 分钟），防 CSRF；回跳地址经同源白名单校验，防开放重定向。
- `wb_ticket` 是 3 分钟一次性票据，换完立即失效；前端拿到后会立刻从地址栏抹掉。
- `code` 一次性、10 分钟有效；`access_token` 1 小时，刷新用 `refresh_token`。
- 账号主键用 `open_id`（稳定不变），用户名自动生成 `wb_<open_id前8位>`，重名自动加后缀。
- 未配置凭据时：`/auth/workbuddy/status` 返回 `enabled:false`，前端隐藏按钮，接口返回 501。

---

## 七、数据模型与同步行为

### 云端优先、离线回退

- **进度快照（saves）**
  - 本地：`saveProgress()` 写入 `fx_save_v1`（仅 `phase==='live'`）。
  - 云端：`Cloud.syncSave(snap)` 在每次存档时 `PUT /api/data/save`。
  - 登录后 `Cloud.prefetch()` 拉取云端存档：**仅当云端 `at` 比本地新**时，才把云端快照回写 `fx_save_v1` 并刷新大厅的「继续上次进度」入口（`renderResumeRow()`）。本地更新不会被云端旧数据覆盖。
  - 清空存档：`clearSave()` 同时调用 `Cloud.clearCloudSave()`（`PUT /api/data/save {save:null}`）。
- **战绩（records）/ 账本（ledgers）**
  - 每次结算 `saveResult()` 成功后，追加 `Cloud.syncRecords([rec])` 与 `Cloud.syncLedger([ledRow(rec)])`。
  - 后端按 `ext_id`（`rec.id`）去重，重复同步安全。
- **设置（settings）**
  - `Cloud.collectSettings()` 从分散的 `localStorage` 键（BGM / 开场动画 / 引导 / 曲目索引）与运行时状态（`S.cap` / `S.maxLev` / `tickMs`）组装为 `{bgm:{on,idx},intro,guide,cap,lev,ms}`。
  - 在以下 4 处写设置后调用 `Cloud.saveSettings()`：BGM 开关、开场动画开关、`GUIDE_KEY` 写入、`startGame()` 开局完成。
  - 登录后 `prefetch` 若云端有设置，`applySettings()` 把值写回分散的 `localStorage` 键（只写键、不触发额外 UI 副作用，下次启动自然生效）。

### 零副作用保证

- `Cloud.enabled` 仅在 `API_BASE` 非空且非 `'false'` 时为 `true`。
- 所有 `Cloud.*` 方法首句 `if(!this.enabled) return;`，且全程 `try/catch`，失败只 `console.warn`，绝不抛错打断游戏。
- `sw.js` 对 `/api/*` 请求**一律 `fetch(req,{cache:'no-store'})` 直连后端**，不做任何缓存或离线兜底，避免登录态/数据错乱。

---

## 七·五、战绩排行榜（全国榜 / 地区榜）

入口在大厅「战绩档案」下方的**排行榜**按钮（`#btnLobbyRank` → `Cloud.openRank()`）。

### 榜单口径

| 指标 | 计算方式 |
|---|---|
| 收益率（默认） | 累计盈亏 ÷ 累计入场资金 × 100%（每局本金都计入，资金量不同也能比） |
| 累计盈亏 | Σ(单局最终净值 − 单局入场资金) |
| 最佳单局 | 单局最高收益率 |

> 数据来源就是云端 `records` 表（每局结算时 `saveResult()` 自动上传），不额外建统计表；
> 地区存在 `users.region`（省级行政区代码）。每次拉榜实时聚合，刚打完一局立即反映。

### 全国榜 / 地区榜

- **全国榜**：所有玩家统一排名。没加入地区的人也在榜上，只是不显示地区徽标。
- **地区榜**：只看自己加入的那个省。点「地区榜」时若还没加入地区，会自动弹出省份选择器。
- **地区完全由用户自己加入**：34 个省级行政区（含中国香港 / 中国澳门 / 中国台湾），
  随时可换、可退出（`POST /auth/region` 传空串即退出地区榜）。
- 并列时：局数多的靠前，再按最近活跃时间。

### 前端行为

- 未登录也能看全国榜（接口公开）；底部「我的排名」位置提示登录。
- 已登录：底部固定显示 `我的排名 · 第 N 名 / 共 M 人`，榜单里自己那一行金色高亮。
- 涨跌配色遵循国内习惯：**正数红、负数绿**。
- 用户名渲染前做 HTML 转义（`escapeHtml()`），防止昵称注入。

### 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/leaderboard` | 公开。`?scope=all&region=GD&metric=roi&limit=50&withRegions=1`；带 Bearer 时另返回 `me`（我的排名，可能不在前 N 内） |
| GET | `/api/auth/region` | 需登录。返回 `{region, regionName, regions}` |
| POST | `/api/auth/region` | 需登录。body `{"region":"GD"}` 加入 / 更换；传空串退出 |

PHP 版路径分别是 `/api/index.php?r=leaderboard` 与 `?r=auth/region`。

### 地区字典在哪

- PHP：`php-server/api/lib/regions.php`（`fx_regions()`）
- Node：`server/regions.js`（`REGIONS`）
- 前端**不硬编码**，从接口响应的 `regions` 字段取 —— 改一处，两端与前端同时生效。

### 老库迁移

`FxDb::init()` / `buildSqlite()` 启动时会检查 `users` 表有没有 `region` 列，没有就自动
`ALTER TABLE users ADD COLUMN region`，**不需要手工改库**。

---

## 八、自动部署（deploy-cloud.py）

> 工具全程中文提示，出错给出明确原因，且**不会删除任何已有文件**（`.env` 已存在时保留原 `JWT_SECRET`）。

### 1. 仅生成配置（不启动）

```bash
python tools/deploy-cloud.py --init --url https://fx.example.com
```

生成 `server/.env` 与 `app/cloud.config.js`。

### 2. 部署到 Docker

```bash
python tools/deploy-cloud.py --target docker --url https://fx.example.com
```

- 在 `server/` 执行 `docker build -t fx-cloud -f Dockerfile .`
- `docker run -d --name fx-cloud -p 3000:3000 -v <db>:/app/data fx-cloud`
- 数据持久化在挂载卷 `/app/data`。

### 3. 部署到 Node

```bash
python tools/deploy-cloud.py --target node --url https://fx.example.com
```

- `cd server && npm install --omit=dev`（失败会提示手动执行）
- 后台启动 `node server.js`（日志 `server/server.out.log`）；生产推荐 `pm2 start server.js`。

### 4. 健康检查

```bash
python tools/deploy-cloud.py --status --url https://fx.example.com
# GET https://fx.example.com/api/config
```

### 常用参数

| 参数 | 说明 |
|------|------|
| `--target docker\|node` | 部署目标 |
| `--url <PUBLIC_URL>` | 服务公开地址；为空则 `API_BASE=''`（纯本地） |
| `--db-path PATH` | 数据库文件路径（默认 `server/data/app.db`） |
| `--allow-register true\|false` | 是否开放公开注册 |
| `--wb-client-id / --wb-client-secret` | WorkBuddy 开放平台应用凭据（端点已内置） |
| `--init` | 仅生成配置，不启动 |
| `--status` | 健康检查 |

---

## 九、手动部署

### Node 步骤

```bash
cd server
npm install --omit=dev
# 编辑 .env：至少设置 JWT_SECRET
node server.js
# 默认监听 http://localhost:3000，并托管 ../app 前端
```

### Docker 步骤

```bash
cd server
docker build -t fx-cloud -f Dockerfile .
docker run -d --name fx-cloud -p 3000:3000 -v "$PWD/data:/app/data" fx-cloud
```

### 前端托管

- **同源**：直接由 server 静态托管 `../app`，`cloud.config.js` 的 `API_BASE` 可留空或填 `https://域名/api`。
- **跨域/独立前端**：把 `app/` 部署到任意静态服务器，并把 `API_BASE` 设为后端 `/api` 地址。若跨域，后端 `CORS_ORIGIN` 需包含前端来源。

---

## 九·五、PHP 后端分支（宝塔共享主机，无 Node）

若目标主机**只有 PHP / 静态、跑不了 Node 常驻进程**（如宝塔共享主机），本仓库另提供一套
**PHP 等价后端** `php-server/`，接口契约与 Node 完全一致：

- 前端无需改代码：把 `app/cloud.config.js` 的 `API_BASE` 指向 `https://你的域名/api/index.php` 即可。
  `cloud.js` 检测到 `API_BASE` 含 `index.php` 时会自动改用**查询式寻址**（`api/index.php?r=auth/login`）。
- 数据库默认 SQLite（`api/data/app.db` 自动创建），也可切 MySQL。
- 一键打包可上传整包：`python tools/package-php.py` → `dist-php/fx-php.zip`
  （站点根目录结构：`index.html … audio/ icons/ api/`）。
- 详细步骤（上传、改 `jwt_secret`、Apache/Nginx 差异、安全提示）见
  [`php-server/README-php.md`](php-server/README-php.md)。

> Node 后端 `server/` 与 PHP 后端 `php-server/` 是**两套并列实现**，互不影响，按主机能力二选一。

---

## 十、SDK 自动下载工具（setup-env.py）

用于本机打包/构建（生成 Windows 安装包、Android 包、微信小程序等）时，自动准备 NSIS / Gradle / Android SDK / 微信开发者工具。

> ⚠️ **绝不下载到 C 盘**：目标根目录优先 `FX_SDK_HOME` 环境变量，否则默认 `D:/fx-sdk`；一旦最终路径落在 C: 盘，脚本**立即报错退出**。

```bash
# 执行下载/解压
python tools/setup-env.py

# 只查看缺/全，不下载
python tools/setup-env.py --check

# 只打印将做什么
python tools/setup-env.py --dry-run

# 列出配置的 SDK
python tools/setup-env.py --list

# 自定义根目录（必须非 C 盘）
python tools/setup-env.py --target E:/fx-sdk
```

安装完成后，请在执行构建前导出根目录环境变量：

```bash
# Windows
set FXBUILD_ROOT=D:/fx-sdk
# macOS / Linux
export FXBUILD_ROOT=/path/to/fx-sdk
```

SDK 清单在 `tools/env.config.json`，`url` 为合理占位（官方下载页），可按需替换；若 `local` 指向的本地缓存包已存在则优先解压，实现开箱即用。`.exe` 类（如微信开发者工具）默认只复制到目标目录并提示手动安装，不自动运行安装程序。

---

## 十一、REST API 速查

> 除 `/api/config` 外，所有 `/api/data` 与 `/api/auth`（除 `/me` 外的写操作）均需 `Authorization: Bearer <jwt>`。
> 统一响应信封：`{ code, message, data }`。

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/auth/register` | 注册（受 `ALLOW_REGISTER` 控制） |
| POST | `/api/auth/login` | 用户名 + 密码登录 |
| GET  | `/api/auth/workbuddy/status` | 返回 `{enabled, authorizeUrl, redirectUri, scope}` |
| GET  | `/api/auth/workbuddy/start` | 302 跳 WorkBuddy 授权页（`?redirect=` 指定回跳页） |
| GET  | `/api/auth/workbuddy/callback` | 授权回调（PHP 版为 `/api/wb-callback.php`） |
| POST | `/api/auth/workbuddy/exchange` | body `{ticket}` → 换正式 JWT |
| POST | `/api/auth/workbuddy` | 兼容：直接拿 WorkBuddy `access_token` 换本地账号 |
| GET  | `/api/auth/me` | 校验 JWT，返回用户信息 |
| GET  | `/api/auth/region` | 地区：我的地区 + 可选地区列表 |
| POST | `/api/auth/region` | 地区：加入 / 更换 / 退出（`region:""` 退出） |
| GET  | `/api/data/save` | 取进度快照 `{save, updatedAt}` |
| PUT  | `/api/data/save` | 写进度快照（body `{save}`；传 `null` 清空） |
| GET  | `/api/data/records` | 取战绩 `{records}` |
| POST | `/api/data/records` | 追加战绩（body `{records:[...]}`），按 `ext_id` 去重 |
| GET  | `/api/data/ledger` | 取账本 `{ledger}` |
| POST | `/api/data/ledger` | 追加账本（body `{ledger:[...]}`） |
| GET  | `/api/data/settings` | 取设置 `{settings}` |
| PUT  | `/api/data/settings` | 写设置（body `{settings}`） |
| GET  | `/api/leaderboard` | 公开：排行榜（`scope/region/metric/limit`；带 token 返回 `me`） |
| GET  | `/api/config` | 公开：`{wbEnabled, allowRegister, apiVersion}` |

---

## 十二、FAQ / 故障排查

- **Q：填上 `API_BASE` 后游戏变慢/报错？**
  A：检查后端是否可达、`/api/config` 是否返回；所有云调用已 `try/catch`，不应影响游戏。若想立即回到纯本地，把 `API_BASE` 改回 `''` 即可。
- **Q：`/api` 请求被 Service Worker 拦了 / 登录态失效？**
  A：`sw.js` 已对 `/api/*` 强制 `fetch(req,{cache:'no-store'})` 透传，不会被缓存。若仍异常，请硬刷新清掉旧 SW。
- **Q：结算后战绩没同步？**
  A：确认已登录（`Cloud.online` 为 `true`）；若未登录，本地仍正常记录，登录后下次同步即可。
- **Q：部署后前端白屏？**
  A：确认 `server.js` 已托管 `../app`；若独立部署前端，请正确设置 `API_BASE` 与后端 `CORS_ORIGIN`。
- **Q：`npm install` 卡在 better-sqlite3 原生编译？**
  A：后端已做韧性处理：原生模块不可用时自动回退 JSON 文件存储，功能一致。

---

## 十三、安全提示

- **务必设置强随机 `JWT_SECRET`**：`server/.env` 中 `JWT_SECRET` 缺失时服务会直接报错退出，绝不带空密钥运行（否则令牌可被伪造）。
  生成建议：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`。
- **公开注册风险**：`ALLOW_REGISTER=true` 时任何人均可注册账号；公网部署建议设为 `false`，改用 WorkBuddy 或手动建号。
- **CORS 配置**：`CORS_ORIGIN='*'` 便于开发，生产请精确填写前端来源（逗号分隔）。
- **数据库文件**：`server/data/*.db`（及回退的 `.json`）含全部用户数据，请做好备份与访问控制，勿提交到仓库（已在 `.gitignore`）。
- **HTTPS**：JWT 以 `Bearer` 明文传输，公网必须配合 HTTPS。

---

## 十四、对原版 game.js 的 6 处低侵入改动（备查）

| 编号 | 位置 | 改动 |
|------|------|------|
| G1 | `boot()` | 末尾调用 `if(window.Cloud) Cloud.init();`（不阻塞渲染） |
| G2 | `saveProgress()` | 写入本地后，若 `Cloud.enabled` 则 `Cloud.syncSave(snap)` |
| G3 | `loadSave()` / `renderResumeRow()` | 不改；云端更新由 `Cloud.prefetch` 预写 `SAVE_KEY` |
| G4 | `clearSave()` | 删本地后，若 `Cloud.enabled` 则 `Cloud.clearCloudSave()` |
| G5 | `saveResult()` | 结算成功后 `Cloud.syncRecords([rec])` + `Cloud.syncLedger([ledRow(rec)])` |
| G6 | `bgmSet` / `bindIntro` / `endGuide` / `btnEnter→startGame` | 四处写设置后调用 `Cloud.saveSettings()` |

`sw.js` 另有一处硬性改动：`/api/*` 请求一律直连后端、不做缓存。

---

## 十五、本次线上部署记录（已完成 · 已实测可用）

### 15.1 当前可用地址

| 项目 | 值 |
|---|---|
| **游戏地址** | **`http://154-222-30-146.sslip.io/`** |
| 后端 API | `http://154-222-30-146.sslip.io/api/index.php?r=config` |
| 服务器 IP | `154.222.30.146` |
| 面板 | `https://ct.besthost.icu` |
| 站点根目录 | 面板「在线文件管理」根目录（含 `index.html`、`game.js`、`api/`） |

> `sslip.io` 是一个公共通配 DNS 服务：`154-222-30-146.sslip.io` 会自动解析到 `154.222.30.146`。
> 它**不需要注册、不需要付费、永久有效**，适合在自有域名解析不了时先让站点可用。

### 15.2 域名问题（重要，已查清）

原面板里绑定的 `r1fcdju7.com` **在 `.com` 顶级域根本没有注册**：

```
权威 DNS（a/b.gtld-servers.net）查询 → rcode=3 (NXDOMAIN)，无 NS 委托
RDAP（rdap.verisign.com）→ 无记录
```

所以它不是"忘了加 A 记录"，而是**这个域名不存在**，永远无法解析、也无法申请证书。
处理方式：已在面板额外绑定 `154-222-30-146.sslip.io` 指向站点根目录。

**如果你想要一个好记的正式域名**：去域名注册商买一个（`.top`/`.xyz` 首年约 10 元），
把 A 记录指向 `154.222.30.146`，再到面板「域名绑定」加上即可。前端 `API_BASE` 是相对路径，
**换域名不需要改任何前端代码**。

### 15.3 HTTPS 现状（面板限制，已定位原因）

面板「SSL」页确实**成功签发了一张真正的 Let's Encrypt 证书**：

```
subject = CN=154-222-30-146.sslip.io
issuer  = C=US, O=Let's Encrypt, CN=YR1
chain   = leaf → YR1 → Root YR → ISRG Root X1
有效期   = 2026-11-04 ~ 2027-02-02
```

但**证书下发不到 443 端口**：该共享主机的 443 由前置默认 SSL 站点接管，
无论重复申请、重新保存 PEM、开启强制 HTTPS，443 返回的始终是一张 632 字节的空自签证书。
这是主机层面的限制，面板侧无法绕过。

**因此当前结论**：`http://` 完全可用；`https://` 会提示证书不受信任（可点「继续访问」，功能不受影响）。

**想要真正 HTTPS 的三条路（按成本排序）**：
1. **Cloudflare 免费 CDN**：需要你有一个自己的域名 → 把 NS 转到 Cloudflare → 开启橙色云朵（代理）→ 自动获得受信任证书（免费、最省事）。
2. **换一台支持 SSL 的主机/VPS**：当前这台是共享虚拟主机（只能跑 PHP/静态），443 不可控。
3. **自建 CDN/反代**：在任意有 443 控制权的地方反代到 `154.222.30.146`。

> 附带影响：HTTP 下浏览器不启用 Service Worker，所以 **PWA「安装到桌面 / 离线缓存」不可用**，
> 但游戏本体、登录、云同步全部正常。

### 15.4 本次部署做了哪些事

1. 用主机名/密码登录 `ct.besthost.icu` 面板，定位站点根目录。
2. 分块上传 `dist-php/fx-php.zip` 并解压到站点根（关键是解压/写文件必须用**相对路径**，带前导 `/` 会写到服务器绝对根）。
3. `app/cloud.config.js` 的 `API_BASE` 设为 `/api/index.php`（相对路径，换域名/IP 都不用改）。
4. `api/config.php` 的 `jwt_secret` 替换为 32 字节随机强密钥。
5. **修复真实 Bug**：主机 SQLite 版本较老，不支持 `INSERT … ON CONFLICT` UPSERT →
   把 `db.php` 的存档/设置写入改为 `INSERT OR REPLACE`。
6. **安全加固**：数据库改为随机点文件 `api/data/.fxdata_<随机>.db`（nginx 屏蔽点文件，目录 403，不可直链下载）。
7. **补充可用性修复**（本次新增）：`cloud.js` 的 `bindAuth()` 原先在 `enabled` 还是 `false` 时就被
   `DOMContentLoaded` 调用，导致登录/注册/跳过按钮**事件全部没绑上**（浮层能弹但点不动）。
   改为「懒初始化配置 + 幂等绑定」，并在 `init()` 里主动调用；同时新增右上角**常驻账户胶囊**
   （显示登录态 / 一键登录 / 退出登录），以及「暂不登录」记忆（下次刷新不再强弹窗）。
8. 删除上传的 zip 与全部测试账号数据（数据库已清空，你首次注册会自动重建）。

### 15.5 实测结果（真实浏览器 + 真实接口，非静态检查）

用无头 Edge 通过 CDP 驱动，在**线上站点**完整走了一遍：

| 验证项 | 结果 |
|---|---|
| 首页加载 / 大厅渲染 | ✅ `F/X PROTOCOL — 模拟外汇交易终端` |
| 登录浮层自动弹出、样式正确 | ✅ 深色毛玻璃 + 金色，含"暂不登录，本地游玩" |
| 注册账号（真实 HTTP 请求） | ✅ 拿到 172 字符 JWT，浮层自动关闭 |
| 右上角账户胶囊 | ✅ 绿色圆点 + 用户名，下拉含"退出登录" |
| "暂不登录"记忆 | ✅ 刷新后不再自动弹窗，胶囊仍可登录 |
| 进市场 → 下单 → 保存进度 | ✅ 净值 $19,987.49，4 个品种行情 |
| **本地存档 `fx_save_v1`** | ✅ `equity = 19987.486935266206` |
| **云端存档 `/data/save`** | ✅ `equity = 19987.486935266206`、`syms = 4`（与本地**完全一致**） |
| 控制台 JS 错误 | ✅ 0 条 |

### 15.6 待你决定的两件事

1. **公开注册要不要关**：当前 `api/config.php` 里 `allow_register = true`（谁都能注册）。
   因为 WorkBuddy 登录还没配，**现在不建议关**——关了就没有任何方式注册账号。
   建议顺序：你先注册自己的账号 → 再决定是否 `false`。
2. **WorkBuddy 登录**：四个端点已内置官方默认值并实测可达，**只剩两个值要填**——
   在 https://open.workbuddy.cn 创建应用拿 `client_id` / `client_secret`，填进
   `api/config.php` 的 `workbuddy` 段即可（前端 `cloud.config.js` 不用动）。
   详见「六、WorkBuddy 登录」。

> 面板操作提示：宝塔面板的「在线文件管理」中，解压/写文件一律用**相对路径**
> （如 `fx-php.zip`、`api/config.php`），带前导 `/` 会被当作服务器绝对路径。

### 15.7 战绩排行榜上线（2026-11-05）

- **后端**：`users` 表新增 `region` 列（首次请求自动 `ALTER TABLE` 迁移），
  新增 `GET /api/leaderboard`、`GET|POST /api/auth/region`。
- **前端**：大厅新增「排行榜」入口与浮层（全国榜 / 地区榜 / 三种指标），
  `cloud.js` 新增 `openRank / fetchRank / renderRank / setRegion` 等，
  `style.css` 新增 `.rank-*`、`.rk-*`、`.region-grid` 样式，`sw.js` 缓存版本升到 `v2`。
- **线上实测**（真实浏览器，非静态检查）：注册 → 打开排行榜 → 切地区榜（自动弹省份）→
  选「广东」→ 写入一局战绩 → 地区榜第 1 名、全国榜即时更新，控制台 0 报错。
- **清理**：测试账号与临时上传文件已删除，线上只保留真实用户。
