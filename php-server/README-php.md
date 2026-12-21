# F/X PROTOCOL —— PHP 后端部署说明（宝塔 / 共享主机）

> **本实例已部署上线并实测通过**：
> - 游戏地址：`http://154-222-30-146.sslip.io/`
> - API：`http://154-222-30-146.sslip.io/api/index.php?r=config`
> - 主机：`154.222.30.146`，面板 `https://ct.besthost.icu`
> - 已实测：注册 / 登录 / 存档回环 / 战绩去重 / 设置 / 401 / 账号隔离 / 浏览器内真实保存并云同步（本地与云端 equity 一致）
>
> 详细部署记录、域名与 HTTPS 现状见根目录 `README.md` 第 15 章。

本目录是 **Node 后端的 PHP 等价实现**，面向「只有 PHP / 静态文件、跑不了 Node 常驻进程」的
宝塔共享主机。接口契约与 Node 版**完全一致**，前端 `app/cloud.js` 无需改逻辑，只把
`app/cloud.config.js` 的 `API_BASE` 指向本目录的 `index.php` 即可自动切换为「查询式」寻址。

> 一句话结论：**把 `app/` 里的全部内容 + `api/` 文件夹一起上传到站点根目录**（见下方「上传」）。

---

## 一、目录结构

```
站点根目录（www/wwwroot/你的站点/）
├── index.html              ← 来自 app/
├── game.js
├── style.css
├── sw.js
├── manifest.webmanifest
├── cloud.config.js         ← 改这里的 API_BASE
├── cloud.js
├── pwa.css
├── audio/                  ← 来自 app/audio/
├── icons/                  ← 来自 app/icons/
└── api/                    ← 本目录 php-server/api/ 整个拷进来
    ├── index.php           ← 前端控制器（所有请求入口）
    ├── config.php          ← ★ 改这里的 jwt_secret
    ├── .htaccess           ← 可选的路由重写（Apache）
    ├── lib/
    │   ├── util.php
    │   ├── db.php
    │   ├── auth.php
    │   └── data.php
    └── data/               ← SQLite 数据库目录（含 .htaccess 防下载）
        └── .fxdata.db      ← 首次访问自动创建（点文件，nginx 默认不可直链）
```

> 也可直接用打包工具 `python tools/package-php.py` 生成 `dist-php/fx-php.zip`，
> 其站点根目录结构即为上述（`index.html + api/ ...`），解压到站点根目录即可。

---

## 二、上传步骤（宝塔面板）

1. 宝塔面板 → 网站 → 你的站点 → 根目录（通常是 `www/wwwroot/你的域名/`）。
2. 把打包产物内容（`index.html`、`game.js`、`style.css`、`sw.js`、`manifest.webmanifest`、
   `cloud.config.js`、`cloud.js`、`pwa.css`、`audio/`、`icons/`、`api/`）上传到该根目录。
   - 若用 `dist-php/fx-php.zip`：上传后**解压到根目录**，确保 `index.html` 与 `api/` 在同一层。
3. 修改 `api/config.php` 的 `jwt_secret`（见下节）。
4. 打开浏览器访问 `https://你的域名/api/index.php?r=config`，应返回类似：
   ```json
   {"code":0,"message":"","data":{"wbEnabled":false,"allowRegister":true,"apiVersion":"1.0.0"}}
   ```

---

## 三、必改项：`jwt_secret`

打开 `api/config.php`，把：
```php
'jwt_secret' => 'CHANGE_ME_RANDOM_32_HEX',
```
改成一段随机字符串（32 字节十六进制）。在宝塔「终端」或本机生成：
```bash
php -r "echo bin2hex(random_bytes(32));"
```
> 不修改则令牌可被伪造，务必替换。

---

## 四、数据库：SQLite（默认）/ MySQL（可选）

- **默认 SQLite**：零配置，数据库文件 `api/data/.fxdata.db` 会在首次请求时自动创建。
  请确保 `api/data/` 目录**可写**（宝塔里对该目录设置 755/777，属主为运行 PHP 的用户，如 www）。
  若目录不存在或不可写，会在访问时返回 500 JSON 并在日志中提示。
  > **安全**：数据库默认用**点文件**（`.fxdata.db`）。nginx 默认屏蔽点文件、且目录列表为 403，
  > 因此无法被直接下载。生产建议在 `api/config.php` 里把它改成 `.fxdata_<随机串>.db`（随机名更难猜）。
- **改用 MySQL**：编辑 `api/config.php` 的 `db` 段：
  ```php
  'db' => [
      'driver'   => 'mysql',
      'host'     => '127.0.0.1',
      'port'     => 3306,
      'database' => 'fx',
      'username' => 'root',
      'password' => '你的密码',
      'charset'  => 'utf8mb4',
  ],
  ```
  并在宝塔「数据库」里先建好 `fx` 库。表会在首次访问时幂等创建。

- **排行榜用的地区列**：`users.region`（省级行政区代码，如 `GD`）。
  老库不需要手工改：首次请求时 `FxDb::ensureRegionColumn()` 会自动 `ALTER TABLE` 补列，
  已存在则静默跳过（SQLite / MySQL 都适用）。
  地区字典在 `api/lib/regions.php` 的 `fx_regions()`，改这里即可增删地区。

---

## 五、WorkBuddy 登录（可选）

在 `api/config.php` 的 `workbuddy` 段填入平台提供的地址：
WorkBuddy 登录采用官方 **OAuth 2.1 授权码流程**，三个端点已内置默认值（不用填）：
```php
'workbuddy' => [
    'base'          => 'https://www.workbuddy.cn',   // 端点按 base 推导
    'client_id'     => '...',   // ★ 只有这两个要填（open.workbuddy.cn 创建应用后获得）
    'client_secret' => '...',   // ★ Secret 只显示一次，务必立即保存
    'scope'         => 'user.profile.readable',
    'redirect_uri'  => '',      // 留空 = <站点源>/api/wb-callback.php
],
```
- 两个值都填了，前端才会出现「使用 WorkBuddy 登录」；缺一个自动隐藏（接口返回 501）。
- 开放平台登记的「OAuth 回调地址」必须与 `wb_redirect_uri()` 推导结果**字节级一致**，
  默认为 `https://你的域名/api/wb-callback.php`（这就是独立文件 `api/wb-callback.php` 的用途）。
- 主机需启用 `curl` 或 `openssl` 扩展（换令牌要访问 HTTPS）；缺失时会返回可读错误而不是白屏。
- 自检：`python tools/wb-oauth-check.py --php --origin https://你的域名`。

---

## 六、前端配置：`cloud.config.js`

PHP 虚拟主机填写：
```js
window.CLOUD_CONFIG = {
  API_BASE: 'https://你的域名/api/index.php',   // ← PHP 模式：指向 index.php
  WB_LOGIN: true        // WorkBuddy 按钮显隐以后端 /auth/workbuddy/status 为准
};
```
`cloud.js` 检测到 `API_BASE` 含 `index.php` 时，会自动把请求拼成
`https://你的域名/api/index.php?r=auth/login` 这类查询式，无需你再做任何配置。
（Node 模式仍然是 `https://域名/api/auth/login`，不受影响。）

---

## 七、Apache 与 Nginx 的差异

- **Apache（宝塔常见）**：`api/.htaccess` 里已提供**可选**的路径式重写
  （`/api/auth/login` → `index.php?r=auth/login`）。默认的查询式寻址**不需要**它。
  如未生效，可在宝塔「网站-设置-伪静态」里选「自定义」或确认 `mod_rewrite` 已开。
- **Nginx**：不读取 `.htaccess`。**直接用默认查询式即可**（前端会拼 `?r=...`），无需任何配置。
  如确需路径式，可自行加：
  ```nginx
  location /api/ {
      try_files $uri $uri/ /api/index.php?r=$uri&$args;
  }
  ```
  但推荐直接用查询式，最省心。

---

## 八、安全提示

1. **数据库勿被直接下载**：默认数据库是**点文件** `api/data/.fxdata.db`——nginx 默认屏蔽点文件、
   目录列表 403，二者叠加已能挡住直链。`api/data/.htaccess` 的 `Require all denied` 仅对 Apache 有效。
   若用 Nginx，想再加固可在站点配置里显式禁止：
   ```nginx
   location ~* /api/data/ { deny all; }
   ```
   并确保 `api/` 目录下不存在可被直接执行的其它入口。
2. **公开注册风险**：`allow_register=true` 时任何人均可注册；公网建议改为 `false`，改用
   WorkBuddy 或手动建号。
3. **生产建议 MySQL**：Shared 主机上 SQLite 并发与备份略弱，量大时建议切 MySQL。
4. **HTTPS**：JWT 以 `Bearer` 明文传输，务必为站点启用 HTTPS（宝塔可一键申请证书）。
5. **`jwt_secret` 务必替换**为随机长串（见第三节）。

---

## 九、接口速查（与 Node 完全一致）

统一信封 `{code,message,data}`，HTTP 状态与 `code` 一致。Base：`/api/index.php?r=<route>`。

| 方法 | route | 说明 |
|------|-------|------|
| POST | `auth/register` | 注册（受 allow_register 控制，false→403） |
| POST | `auth/login` | 登录 |
| GET  | `auth/workbuddy/status` | 返回 `{enabled, authorizeUrl, redirectUri, scope}` |
| GET  | `auth/workbuddy/start` | 302 跳 WorkBuddy 授权页 |
| POST | `auth/workbuddy/exchange` | `{ticket}` → 正式 JWT |
| POST | `auth/workbuddy` | 兼容：access_token 换账号（未配→501） |
| GET  | `auth/me` | 校验 JWT（Bearer） |
| GET  | `auth/region` | 我的地区 + 可选地区字典（需登录） |
| POST | `auth/region` | 加入 / 更换 / 退出地区（`{"region":"GD"}`，空串退出） |
| GET/PUT | `data/save` | 进度快照（PUT 传 `save:null` 清空） |
| GET/POST | `data/records` | 战绩（POST `{records:[]}`，按 ext_id 去重） |
| GET/POST | `data/ledger` | 账本（POST `{ledger:[]}`） |
| GET/PUT | `data/settings` | 设置 |
| GET  | `leaderboard` | 公开排行榜：`scope=all\|region&region=GD&metric=roi\|pnl\|best&limit=50`；带 Bearer 另返回 `me` |
| GET  | `config` | 公开配置 `{wbEnabled,allowRegister,apiVersion}` |
