'use strict';

/**
 * F/X PROTOCOL 云同步层（低侵入、零副作用）。
 *
 * 设计原则：
 *   1. 仅当 window.CLOUD_CONFIG.API_BASE 非空时才启用（enabled）。
 *      若为空，本模块所有方法直接 return，绝不影响原版 game.js 的任何逻辑。
 *   2. 所有网络操作都包在 try/catch 里，失败只 console.warn，绝不抛错打断游戏。
 *   3. 不依赖 game.js 的常量/变量定义，直接读写 localStorage 键，降低耦合。
 *
 * 对外暴露全局 window.Cloud。
 */

(function () {
  // ---- 与 game.js 共用的 localStorage 键（直接写字面量，避免依赖 game.js 常量）----
  var KEY_SAVE = 'fx_save_v1';
  var KEY_REC = 'fx_records_v1';
  var KEY_LEDGER = 'fx_ledger_v1';
  var KEY_BGM = 'fx_bgm_v1';
  var KEY_BGM_IDX = 'fx_bgm_idx_v1';
  var KEY_INTRO = 'fx_intro_v1';
  var KEY_GUIDE = 'fx_guide_v1';

  var KEY_TOKEN = 'fx_token';   // 云端登录令牌（本模块私有）
  var KEY_USER = 'fx_user';     // 云端用户信息（本模块私有）
  var KEY_SETTINGS = 'fx_settings_v1';
  var KEY_SKIP = 'fx_skip_auth'; // 用户主动选了"暂不登录"：下次刷新不再自动弹窗

  /** HTML 转义：排行榜用户名来自用户输入，必须转义后再拼字符串 */
  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 毫秒时间戳 → "MM-DD HH:mm" 紧凑展示（对战明细用） */
  function recDate(ts) {
    ts = Number(ts) || 0;
    if (!ts) return '—';
    var d = new Date(ts);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  var Cloud = {
    cfg: null,
    apiBase: '',
    enabled: false,
    online: false,
    token: '',
    user: null,

    /* ----------------------- 初始化 ----------------------- */
    init: async function () {
      try {
        this.cfg = window.CLOUD_CONFIG || {};
        this.apiBase = (this.cfg.API_BASE || '').trim();
        // 仅在 API_BASE 非空且非 'false' 时启用
        this.enabled = this.apiBase !== '' && this.apiBase !== 'false';
        if (!this.enabled) {
          // 完全本地：不读取/不写入任何云端状态，行为与原版 100% 一致
          return;
        }

        // 先把登录 UI 事件绑好（此时 enabled 已确定），再处理登录态，
        // 否则 showLogin() 弹出来的浮层按钮点不动
        this.bindAuth();

        // 从 WorkBuddy 授权页跳回：地址栏带 wb_ticket，先换成正式令牌
        await this.consumeWbTicket();

        // 恢复登录态
        try { this.token = localStorage.getItem(KEY_TOKEN) || ''; } catch (e) { this.token = ''; }
        try {
          var u = localStorage.getItem(KEY_USER);
          this.user = u ? JSON.parse(u) : null;
        } catch (e) { this.user = null; }

        if (this.token) {
          // 校验令牌是否仍然有效
          var me = await this.me();
          if (!me) {
            // 令牌失效：清掉，重新弹登录
            this._clearSession();
            this.showLogin();
          } else {
            this.online = true;
            await this.prefetch();
            await this.getRegion();
            await this.loadTeam();
          }
        } else {
          // 未登录：不再强制弹出全屏登录墙（它曾盖住整页，导致"我的战队/排行榜"点击无反应）。
          // 改为：右上角账户胶囊 + 战队面板内的登录引导，按需触发登录；排行榜访客即可看。
        }
        // 无论登录与否，都在右上角挂一个账户胶囊（登录入口 / 已登录状态 / 退出）
        this.ensureBadge();
        // 进入网站时自动弹出「昨日第一」弹幕公示
        this.showChampionDanmaku();
      } catch (e) {
        // 任何异常都不能影响游戏启动
        console.warn('[Cloud] init 失败，已退回纯本地模式：', e && e.message);
      }
    },

    /* ----------------------- 网络封装 ----------------------- */
    /**
     * 拼接接口地址（兼容两种后端寻址方式）。
     *   1) PHP 虚拟主机：API_BASE 形如 https://域名/api/index.php → ?r=<route>
     *   2) Node REST：API_BASE 形如 https://域名/api → /route
     * params 会追加为查询参数（WorkBuddy 的 redirect 就靠它传）。
     */
    urlOf: function (path, params) {
      var url;
      if (this.apiBase.indexOf('index.php') !== -1) {
        var route = String(path).replace(/^\/+/, '');
        url = this.apiBase + (this.apiBase.indexOf('?') !== -1 ? '&' : '?') +
          'r=' + encodeURIComponent(route);
      } else {
        url = this.apiBase.replace(/\/+$/, '') + path;
      }
      if (params) {
        Object.keys(params).forEach(function (k) {
          var v = params[k];
          if (v === undefined || v === null) return;
          url += (url.indexOf('?') === -1 ? '?' : '&') + encodeURIComponent(k) + '=' + encodeURIComponent(v);
        });
      }
      return url;
    },

    req: async function (path, opts) {
      if (!this.enabled) return null;
      opts = opts || {};
      var url = this.urlOf(path, opts.params);
      var headers = { 'Accept': 'application/json' };
      if (opts.json !== false) headers['Content-Type'] = 'application/json';
      if (this.token) headers['Authorization'] = 'Bearer ' + this.token;
      var fetchOpts = { method: opts.method || 'GET', headers: headers };
      if (opts.body !== undefined) fetchOpts.body = JSON.stringify(opts.body);
      var resp = await fetch(url, fetchOpts);
      var data = null;
      try { data = await resp.json(); } catch (e) { data = null; }
      if (!resp.ok) {
        var err = new Error((data && data.message) || ('HTTP ' + resp.status));
        err.status = resp.status;
        throw err;
      }
      return data;
    },

    /* ----------------------- 鉴权 ----------------------- */
    me: async function () {
      try {
        var r = await this.req('/auth/me', { method: 'GET' });
        return r && r.data ? r.data.user : null;
      } catch (e) {
        return null;
      }
    },

    login: async function (username, password) {
      var r = await this.req('/auth/login', {
        method: 'POST', body: { username: username, password: password }
      });
      if (!r || !r.data) throw new Error('登录失败');
      this._setSession(r.data.token, r.data.user);
      this.hideLogin();
      await this.prefetch();
      return r.data;
    },

    register: async function (username, password) {
      var r = await this.req('/auth/register', {
        method: 'POST', body: { username: username, password: password }
      });
      if (!r || !r.data) throw new Error('注册失败');
      this._setSession(r.data.token, r.data.user);
      this.hideLogin();
      await this.prefetch();
      return r.data;
    },

    /* ---------------- WorkBuddy 登录（OAuth 2.1 授权码流程） ---------------- */
    /** 询问后端是否已配好 WorkBuddy 应用凭据（决定按钮显隐） */
    wbStatus: async function () {
      try {
        var r = await this.req('/auth/workbuddy/status', { method: 'GET' });
        return r && r.data ? r.data : null;
      } catch (e) {
        return null;
      }
    },

    /** 整页跳转到 WorkBuddy 官方授权页（登录完成后会自动跳回本页） */
    startWbLogin: function () {
      var redirect = String(location.href).split('#')[0]
        .replace(/([?&])wb_(ticket|error|error_desc)=[^&]*&?/g, '$1')
        .replace(/[?&]$/, '');
      location.href = this.urlOf('/auth/workbuddy/start', { redirect: redirect });
    },

    /** 兼容：直接用 WorkBuddy access_token 换本地账号 */
    wbLogin: async function (token) {
      var r = await this.req('/auth/workbuddy', {
        method: 'POST', body: { token: token }
      });
      if (!r || !r.data) throw new Error('WorkBuddy 登录失败');
      this._setSession(r.data.token, r.data.user);
      this.hideLogin();
      await this.prefetch();
      return r.data;
    },

    /** 处理授权页跳回时地址栏上的 wb_ticket / wb_error */
    consumeWbTicket: async function () {
      if (!this.enabled) return false;
      var qs = String(location.search || '').replace(/^\?/, '');
      if (!qs) return false;
      var q = {};
      qs.split('&').forEach(function (kv) {
        if (!kv) return;
        var i = kv.indexOf('=');
        var k = decodeURIComponent(i === -1 ? kv : kv.slice(0, i));
        var v = i === -1 ? '' : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
        q[k] = v;
      });
      if (!q.wb_ticket && !q.wb_error) return false;

      this._cleanWbParams();
      if (q.wb_error) {
        this._wbError = q.wb_error_desc || q.wb_error;
        return false;
      }
      try {
        var r = await this.req('/auth/workbuddy/exchange', {
          method: 'POST', body: { ticket: q.wb_ticket }
        });
        if (!r || !r.data || !r.data.token) throw new Error('WorkBuddy 登录失败');
        this._setSession(r.data.token, r.data.user);
        this._wbError = '';
        this.hideLogin();
        await this.prefetch();
        return true;
      } catch (e) {
        this._wbError = (e && e.message) || 'WorkBuddy 登录失败';
        return false;
      }
    },

    /** 把 wb_* 参数从地址栏抹掉，避免刷新重复提交 ticket / 泄露到 Referer */
    _cleanWbParams: function () {
      try {
        var u = new URL(location.href);
        ['wb_ticket', 'wb_error', 'wb_error_desc'].forEach(function (k) { u.searchParams.delete(k); });
        history.replaceState(null, '', u.toString());
      } catch (e) { /* 老浏览器忽略 */ }
    },

    logout: function () {
      this._clearSession();
      // 可选：刷新页面让本地状态复位（不强制，避免打断当前游戏）
      try { this.showLogin(); } catch (e) {}
    },

    _setSession: function (token, user) {
      this.token = token || '';
      this.user = user || null;
      this.online = !!this.token;
      try { if (this.token) localStorage.setItem(KEY_TOKEN, this.token); } catch (e) {}
      try { if (this.user) localStorage.setItem(KEY_USER, JSON.stringify(this.user)); } catch (e) {}
      // 登录成功即视为用户不再"暂不登录"
      try { localStorage.removeItem(KEY_SKIP); } catch (e) {}
      this._refreshLogoutBtn();
      this.refreshBadge();
      this.refreshRankEntry();
      this.refreshTeamEntry();
      // 登录后补拉战队状态（失败静默）
      this.loadTeam();
    },

    _clearSession: function () {
      this.token = '';
      this.user = null;
      this.online = false;
      this.myRegion = '';
      this._team = null;
      try { localStorage.removeItem(KEY_TOKEN); } catch (e) {}
      try { localStorage.removeItem(KEY_USER); } catch (e) {}
      this._refreshLogoutBtn();
      this.refreshBadge();
      this.refreshRankEntry();
      this.refreshTeamEntry();
    },

    /* ----------------------- 数据同步 ----------------------- */
    syncSave: async function (snap) {
      if (!this.enabled) return;
      try {
        await this.req('/data/save', { method: 'PUT', body: { save: snap } });
      } catch (e) {
        console.warn('[Cloud] syncSave 失败：', e && e.message);
      }
    },

    clearCloudSave: async function () {
      if (!this.enabled) return;
      try {
        await this.req('/data/save', { method: 'PUT', body: { save: null } });
      } catch (e) {
        console.warn('[Cloud] clearCloudSave 失败：', e && e.message);
      }
    },

    syncRecords: async function (rows) {
      if (!this.enabled) return;
      if (!Array.isArray(rows) || !rows.length) return;
      try {
        await this.req('/data/records', { method: 'POST', body: { records: rows } });
      } catch (e) {
        console.warn('[Cloud] syncRecords 失败：', e && e.message);
      }
    },

    syncLedger: async function (rows) {
      if (!this.enabled) return;
      if (!Array.isArray(rows) || !rows.length) return;
      try {
        await this.req('/data/ledger', { method: 'POST', body: { ledger: rows } });
      } catch (e) {
        console.warn('[Cloud] syncLedger 失败：', e && e.message);
      }
    },

    syncSettings: async function (obj) {
      if (!this.enabled) return;
      try {
        await this.req('/data/settings', { method: 'PUT', body: { settings: obj } });
      } catch (e) {
        console.warn('[Cloud] syncSettings 失败：', e && e.message);
      }
    },

    /* ----------------------- 预拉取（登录后/启动时） ----------------------- */
    prefetch: async function () {
      if (!this.enabled) return;
      try {
        // 云端存档：仅当比本地新时才覆盖本地
        var saveRes = await this.req('/data/save', { method: 'GET' });
        if (saveRes && saveRes.data && saveRes.data.save) {
          var cloud = saveRes.data.save;
          var local = null;
          try { local = JSON.parse(localStorage.getItem(KEY_SAVE) || 'null'); } catch (e) { local = null; }
          var cloudAt = cloud && cloud.at ? cloud.at : 0;
          var localAt = local && local.at ? local.at : 0;
          if (cloudAt && cloudAt > localAt) {
            try { localStorage.setItem(KEY_SAVE, JSON.stringify(cloud)); } catch (e) {}
            if (typeof renderResumeRow === 'function') renderResumeRow();
          }
        }
      } catch (e) {
        console.warn('[Cloud] prefetch save 失败：', e && e.message);
      }

      try {
        // 云端设置：存在则写回分散的 localStorage 键（不触发额外 UI 副作用）
        var setRes = await this.req('/data/settings', { method: 'GET' });
        if (setRes && setRes.data && setRes.data.settings) {
          this.applySettings(setRes.data.settings);
        }
      } catch (e) {
        console.warn('[Cloud] prefetch settings 失败：', e && e.message);
      }
    },

    /* ----------------------- 设置读写 ----------------------- */
    collectSettings: function () {
      var bgmOn = true, bgmIdx = 0, intro = true, guide = false, cap = 0, lev = 0, ms = 0;
      try {
        var b = localStorage.getItem(KEY_BGM);
        if (b !== null) bgmOn = b !== '0';
        var bi = localStorage.getItem(KEY_BGM_IDX);
        if (bi !== null) bgmIdx = Number(bi) || 0;
        var it = localStorage.getItem(KEY_INTRO);
        if (it !== null) intro = it !== '0';
        var gd = localStorage.getItem(KEY_GUIDE);
        if (gd !== null) guide = gd === '1';
      } catch (e) {}

      // 运行时状态（可能尚未开局，做防御性读取）
      try {
        if (typeof S !== 'undefined' && S && typeof S.capital === 'number') cap = S.capital;
        if (typeof S !== 'undefined' && S && typeof S.maxLev === 'number') lev = S.maxLev;
      } catch (e) {}
      try { if (typeof tickMs !== 'undefined' && tickMs) ms = tickMs; } catch (e) {}

      return {
        bgm: { on: bgmOn, idx: bgmIdx },
        intro: intro,
        guide: guide,
        cap: cap,
        lev: lev,
        ms: ms
      };
    },

    applySettings: function (obj) {
      if (!obj || typeof obj !== 'object') return;
      try {
        if (obj.bgm && typeof obj.bgm === 'object') {
          localStorage.setItem(KEY_BGM, obj.bgm.on ? '1' : '0');
          if (typeof obj.bgm.idx === 'number') localStorage.setItem(KEY_BGM_IDX, String(obj.bgm.idx));
        }
        if (typeof obj.intro === 'boolean') localStorage.setItem(KEY_INTRO, obj.intro ? '1' : '0');
        if (typeof obj.guide === 'boolean') localStorage.setItem(KEY_GUIDE, obj.guide ? '1' : '0');
        // cap/lev/ms 为运行期参数，仅在云端展示使用；本地依赖大厅选项，不强行回写
      } catch (e) {}
    },

    saveSettings: function () {
      if (!this.enabled) return;
      try {
        localStorage.setItem(KEY_SETTINGS, JSON.stringify(this.collectSettings()));
      } catch (e) {}
      this.syncSettings(this.collectSettings());
    },

    /* ----------------------- 地区 & 排行榜 ----------------------- */
    regions: null,
    myRegion: '',
    _rank: { scope: 'all', metric: 'roi', data: null, me: null },
    _team: null,            // 最近的 GET /team 结果 {team, members, maxMembers, inviteUrl}
    _pendingTeamCode: '',   // 地址栏 ?team=CODE（邀请链接）

    /** 地区代码 → 名称（用后端下发的字典，避免两端硬编码不一致） */
    regionName: function (code) {
      code = String(code || '').toUpperCase();
      if (!code) return '';
      var list = this.regions || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i].code === code) return list[i].name;
      }
      return code;
    },

    /** 读取当前账号加入的地区（顺带缓存地区字典） */
    getRegion: async function () {
      if (!this.enabled || !this.token) return null;
      try {
        var r = await this.req('/auth/region', { method: 'GET' });
        if (r && r.data) {
          this.myRegion = r.data.region || '';
          if (r.data.regions && r.data.regions.length) this.regions = r.data.regions;
          this._persistRegion();
          this.refreshRankEntry();
          return r.data;
        }
      } catch (e) {
        console.warn('[Cloud] 读取地区失败：', e && e.message);
      }
      return null;
    },

    /** 加入 / 更换 / 退出地区（code 传空串 = 退出地区榜） */
    setRegion: async function (code) {
      if (!this.enabled) throw new Error('未连接云端');
      if (!this.token) {
        this.showLogin();
        throw new Error('请先登录');
      }
      var r = await this.req('/auth/region', { method: 'POST', body: { region: String(code || '') } });
      if (!r || !r.data) throw new Error('设置地区失败');
      this.myRegion = r.data.region || '';
      if (r.data.regions && r.data.regions.length) this.regions = r.data.regions;
      this._persistRegion();
      this.refreshRankEntry();
      return r.data;
    },

    _persistRegion: function () {
      if (!this.user) return;
      this.user.region = this.myRegion;
      this.user.regionName = this.regionName(this.myRegion);
      try { localStorage.setItem(KEY_USER, JSON.stringify(this.user)); } catch (e) {}
    },

    /** 拉取排行榜（scope: all|region|team，metric: roi|pnl|best） */
    fetchRank: async function () {
      if (!this.enabled) return;
      var listEl = document.getElementById('rankList');
      if (listEl) listEl.innerHTML = '<div class="hist-empty">读取中…</div>';
      var q = {
        scope: this._rank.scope,
        metric: this._rank.metric,
        limit: 50
      };
      if (this._rank.scope === 'region') q.region = this.myRegion || '';
      // 地区字典只取一次
      if (!this.regions) q.withRegions = '1';

      try {
        var r = await this.req('/leaderboard', { method: 'GET', params: q });
        if (!r || !r.data) throw new Error('返回数据为空');
        if (r.data.regions && r.data.regions.length) this.regions = r.data.regions;
        this._rank.data = r.data;
        this._rank.me = r.data.me || null;
        if (r.data.myRegion !== undefined) this.myRegion = r.data.myRegion || this.myRegion;
        this.renderRank();
        this.refreshRankEntry();
      } catch (e) {
        if (e && e.status === 401) this._clearSession();
        this._rank.data = null;
        if (listEl) {
          listEl.innerHTML = '<div class="hist-empty">排行榜读取失败<br>' +
            escapeHtml((e && e.message) || '网络异常') + '</div>';
        }
      }
    },

    /** 打开排行榜浮层 */
    openRank: async function () {
      var layer = document.getElementById('rankLayer');
      if (!layer) return;
      if (!this.enabled) {
        alert('排行榜需要云端服务：请先部署后端，并把 app/cloud.config.js 的 API_BASE 指向它。');
        return;
      }
      layer.classList.add('show');
      if (this.online) await this.getRegion();
      this._syncRankUI();
      await this.fetchRank();
    },

    closeRank: function () {
      var layer = document.getElementById('rankLayer');
      if (layer) layer.classList.remove('show');
    },

    setRankScope: function (scope) {
      this._rank.scope = (scope === 'region' || scope === 'team') ? scope : 'all';
      this._syncRankUI();
      // 地区榜：登录后若还没有地区，直接把选择器弹出来
      if (this._rank.scope === 'region' && this.online && !this.myRegion) {
        this.openRegionPicker();
      }
      // 战队榜：确保战队状态是最新的（决定空态文案）
      if (this._rank.scope === 'team' && this.online && !this._team) this.loadTeam();
      this.fetchRank();
    },

    setRankMetric: function (metric) {
      this._rank.metric = (metric === 'pnl' || metric === 'best') ? metric : 'roi';
      this._syncRankUI();
      this.fetchRank();
    },

    /** 同步 tab / 地区栏的选中态与文案 */
    _syncRankUI: function () {
      var self = this;
      var tabs = document.querySelectorAll('#rankLayer .rt');
      for (var i = 0; i < tabs.length; i++) {
        tabs[i].classList.toggle('on', tabs[i].getAttribute('data-scope') === this._rank.scope);
      }
      var ms = document.querySelectorAll('#rankLayer .rm');
      for (var j = 0; j < ms.length; j++) {
        ms[j].classList.toggle('on', ms[j].getAttribute('data-metric') === this._rank.metric);
      }

      var sub = document.getElementById('rankSub');
      if (sub) {
        var name = this._rank.scope === 'team' ? '战队榜'
          : (this._rank.scope === 'region' ? '地区榜' : '全国榜');
        sub.textContent = name + ' · ' + this._metricName();
      }

      var txt = document.getElementById('rankRegionTxt');
      var btn = document.getElementById('rankRegionBtn');
      if (txt) {
        if (!this.online) txt.textContent = '登录后可加入地区';
        else if (this.myRegion) txt.textContent = '我的地区 · ' + this.regionName(this.myRegion);
        else txt.textContent = '未加入地区';
      }
      if (btn) {
        btn.textContent = this.myRegion ? '更换' : '选择省份';
        btn.style.display = this.online ? 'inline-block' : 'none';
      }
      var bar = document.getElementById('rankRegionBar');
      if (bar) bar.style.display = (this._rank.scope === 'region') ? 'flex' : 'none';
      void self;
    },

    _metricName: function () {
      var m = this._rank.metric;
      return m === 'pnl' ? '按累计盈亏排名' : (m === 'best' ? '按最佳单局排名' : '按累计收益率排名');
    },

    /** 当前指标下，一名玩家的展示值与涨跌色（红涨绿跌） */
    _metricText: function (r) {
      var m = this._rank.metric;
      var v = (m === 'pnl') ? r.pnl : (m === 'best' ? r.best : r.roi);
      v = Number(v) || 0;
      var text;
      if (m === 'pnl') text = (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(2);
      else text = (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2) + '%';
      return { text: text, cls: v >= 0 ? 'up' : 'down' };
    },

    /** 榜单行 HTML（个人榜与战队榜共用，isTeam 时字段换成战队口径） */
    _rankRowsHtml: function (rows, isTeam) {
      var self = this;
      var d = this._rank.data || {};
      var html = '';
      rows.forEach(function (r, idx) {
        r.rank = idx + 1; // 展示名次（后端返回已排序的列表，无显式 rank 字段）
        var isMe = isTeam
          ? (d.myTeamId && Number(r.tid) === Number(d.myTeamId))
          : (self.user && Number(r.uid) === Number(self.user.id));
        var val = self._metricText(r);
        var medal = r.rank <= 3 ? ' rk-top rk-' + r.rank : '';
        var title = isTeam ? r.name : r.username;
        var meta = isTeam
          ? (r.memberCount + ' 人 · ' + r.n + ' 局 · 胜率 ' + r.winrate + '%')
          : (r.n + ' 局 · 胜率 ' + r.winrate + '%');
        var grade = r.grade || '';
        var gradeHtml = grade
          ? '<span class="rk-grade grd grd-' + grade + '" title="综合评分 ' +
            (typeof r.score === 'number' ? r.score.toFixed(1) : '?') + '">' + grade + '</span>'
          : '';
        var keyAttr = isTeam ? ('data-tid="' + r.tid + '"') : ('data-uid="' + r.uid + '"');
        html += '<div class="rk-row' + (isMe ? ' me' : '') + '" data-kind="' + (isTeam ? 'team' : 'user') + '" ' + keyAttr + '>' +
          '<span class="rk-no' + medal + '">' + r.rank + '</span>' +
          gradeHtml +
          '<div class="rk-main">' +
            '<div class="rk-name">' + escapeHtml(title) +
              (r.regionName ? '<i class="rk-region">' + escapeHtml(r.regionName) + '</i>' : '') +
            '</div>' +
            '<div class="rk-meta">' + meta + '</div>' +
          '</div>' +
          '<b class="rk-val ' + val.cls + '">' + val.text + '</b>' +
          '<span class="rk-go">详情 ›</span>' +
        '</div>';
      });
      return html;
    },

    /** 点击排行榜某行 → 打开对战详情弹层 */
    openRankDetail: async function (kind, id) {
      var layer = document.getElementById('rankDetailLayer');
      if (!layer) return;
      if (!this.enabled) {
        alert('查看对战详情需要云端服务：请先部署后端，并把 app/cloud.config.js 的 API_BASE 指向它。');
        return;
      }
      layer.classList.add('show');
      var body = document.getElementById('rankDetailBody');
      var head = document.getElementById('rankDetailTitle');
      if (body) body.innerHTML = '<div class="hist-empty">读取中…</div>';
      if (head) head.textContent = kind === 'team' ? '战队对战详情' : '对战详情';
      try {
        if (kind === 'team') {
          await this._renderTeamDetail(id, body, head);
        } else {
          await this._renderUserDetail(id, body, head);
        }
      } catch (e) {
        if (body) body.innerHTML = '<div class="hist-empty">读取失败<br>' + escapeHtml((e && e.message) || '网络异常') + '</div>';
      }
    },

    _renderUserDetail: async function (uid, body, head) {
      var r = await this.req('/records/detail', { method: 'GET', params: { uid: uid } });
      if (!r || !r.data) throw new Error('返回数据为空');
      var rows = r.data.rows || [];
      if (head) head.textContent = escapeHtml(r.data.username) + ' 的对战档案（共 ' + rows.length + ' 局）';
      if (!rows.length) {
        if (body) body.innerHTML = '<div class="hist-empty">这位玩家还没有战绩</div>';
        return;
      }
      if (body) body.innerHTML = this._battleTableHtml(rows, null);
    },

    _renderTeamDetail: async function (tid, body, head) {
      // 取战队成员（公开接口，可看任意战队，无需登录）
      var members = [];
      var teamName = '战队';
      try {
        var t = await this.req('/team/members', { method: 'GET', params: { tid: tid } });
        if (t && t.data) {
          teamName = t.data.name || teamName;
          members = (t.data.members || []);
        }
      } catch (e) {
        // 公开接口失败（如 404）时退回空，下方会提示「还没有战绩」
      }
      if (head) head.textContent = escapeHtml(teamName) + ' 的对战详情';
      // 并行拉取每位成员的逐局战绩
      var rows = [];
      if (members.length) {
        var self = this;
        var parts = await Promise.all(members.map(function (m) {
          return self.req('/records/detail', { method: 'GET', params: { uid: m.uid } })
            .then(function (rr) {
              var list = (rr && rr.data && rr.data.rows) || [];
              return list.map(function (x) { x._who = m.username; return x; });
            })
            .catch(function () { return []; });
        }));
        parts.forEach(function (p) { rows = rows.concat(p); });
      }
      rows.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
      if (body) {
        if (!rows.length) {
          body.innerHTML = '<div class="hist-empty">该战队还没有战绩</div>';
        } else {
          body.innerHTML = this._battleTableHtml(rows, '_who');
        }
      }
    },

    /** 把逐局对战数据渲染成表格（whoKey 存在时显示玩家列） */
    _battleTableHtml: function (rows, whoKey) {
      var self = this;
      var h = '<div class="bt-wrap"><table class="bt-table"><thead><tr>' +
        (whoKey ? '<th>玩家</th>' : '') +
        '<th>时间</th><th>入场</th><th>净值</th><th>盈亏</th><th>收益率</th><th>交易</th><th>胜率</th><th>结果</th></tr></thead><tbody>';
      rows.forEach(function (r) {
        var cap = Number(r.cap) || 0;
        var eq = Number(r.equity) || 0;
        var ret = typeof r.ret === 'number' ? r.ret : (cap > 0 ? (eq - cap) / cap * 100 : 0);
        var pnl = Math.round((eq - cap) * 100) / 100;
        var trades = Number(r.trades) || 0;
        var wins = Number(r.wins) || 0;
        var winrate = (typeof r.winrate === 'number') ? r.winrate : (trades > 0 ? Math.round(wins / trades * 100) : 0);
        var isWin = (r.win === true || r.win === 1) ? true : (r.win === false || r.win === 0 ? false : (ret >= 0));
        var resCls = isWin ? 'up' : 'down';
        var resTxt = isWin ? '胜' : '负';
        h += '<tr>' +
          (whoKey ? '<td class="bt-who">' + escapeHtml(r[whoKey] || '—') + '</td>' : '') +
          '<td>' + (r.ts ? recDate(r.ts) : '—') + '</td>' +
          '<td>$' + cap.toFixed(2) + '</td>' +
          '<td>$' + eq.toFixed(2) + '</td>' +
          '<td class="' + (pnl >= 0 ? 'up' : 'down') + '">' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2) + '</td>' +
          '<td class="' + (ret >= 0 ? 'up' : 'down') + '">' + (ret >= 0 ? '+' : '') + ret.toFixed(2) + '%</td>' +
          '<td>' + trades + '</td>' +
          '<td>' + winrate + '%</td>' +
          '<td class="bt-res ' + resCls + '">' + resTxt + '</td>' +
        '</tr>';
      });
      h += '</tbody></table></div>';
      return h;
    },

    /** 进入网站时，若昨日第一存在，自动弹出弹幕公示 */
    showChampionDanmaku: async function () {
      var bar = document.getElementById('danmaku');
      if (!bar) return;
      if (!this.enabled) return;
      try {
        var r = await this.req('/champion', { method: 'GET', params: { date: 'yesterday' } });
        if (!r || !r.data || !r.data.champion) return;
        var c = r.data.champion;
        var gradeCls = c.grade ? ('grd grd-' + c.grade) : '';
        var content = document.getElementById('danmakuContent');
        if (content) content.innerHTML = '<span class="dm-tag">昨日榜首</span>' +
          '<span class="dm-name">' + escapeHtml(c.name) + '</span>' +
          (c.grade ? '<span class="dm-grade ' + gradeCls + '">' + c.grade + '</span>' : '') +
          '<span class="dm-metric">收益率 ' + (Number(c.roi) >= 0 ? '+' : '') + Number(c.roi).toFixed(2) +
          '% · 累计盈亏 ' + (Number(c.pnl) >= 0 ? '+$' : '-$') + Math.abs(Number(c.pnl)).toFixed(2) + '</span>';
        bar.classList.add('show');
        // 8 秒后自动收起，可点 × 提前关闭
        clearTimeout(this._dmTimer);
        this._dmTimer = setTimeout(function () { bar.classList.remove('show'); }, 8000);
      } catch (e) { /* 弹幕失败不影响主流程 */ }
    },

    closeDanmaku: function () {
      var bar = document.getElementById('danmaku');
      if (bar) bar.classList.remove('show');
    },

    renderRank: function () {
      var listEl = document.getElementById('rankList');
      var meEl = document.getElementById('rankMe');
      if (!listEl) return;
      var d = this._rank.data;
      var isTeam = !!(d && d.scope === 'team');

      if (isTeam) {
        // 战队榜的空态分三种：未登录 / 没入队 / 榜上还没有战队
        if (!this.online) {
          listEl.innerHTML = '<div class="hist-empty">登录后可创建战队<br>和队友一起进入战队榜</div>';
        } else if (!d.myTeamId) {
          listEl.innerHTML = '<div class="hist-empty">你还没有加入战队<br>点下方按钮建队或输入邀请码加入</div>';
        } else if (!d.rows || !d.rows.length) {
          listEl.innerHTML = '<div class="hist-empty">还没有战队上榜<br>队里任意一人完成一局就会出现在这里</div>';
        } else {
          listEl.innerHTML = this._rankRowsHtml(d.rows, true);
        }
      } else if (d && d.scope === 'region' && !this.online) {
        listEl.innerHTML = '<div class="hist-empty">登录后可加入地区<br>和同省的玩家一起排名</div>';
      } else if (d && d.scope === 'region' && !this.myRegion) {
        listEl.innerHTML = '<div class="hist-empty">你还没有加入地区<br>点上方「选择省份」即可参与本省排名</div>';
      } else if (!d || !d.rows || !d.rows.length) {
        listEl.innerHTML = '<div class="hist-empty">还没有人上榜<br>完成一局模拟交易就会出现在这里</div>';
      } else {
        listEl.innerHTML = this._rankRowsHtml(d.rows, false);
      }

      if (!meEl) return;
      if (isTeam) {
        if (!this.online) {
          meEl.innerHTML = '<span>登录后可组建战队，战队榜按全队战绩合计</span>' +
            '<button type="button" data-act="login">去登录</button>';
        } else if (d.me) {
          var tv = this._metricText(d.me);
          meEl.innerHTML = '<span>我的战队 · 第 <b>' + d.me.rank + '</b> 名 / 共 ' + d.total + ' 支</span>' +
            '<em class="' + tv.cls + '">' + tv.text + '</em>';
        } else if (d.myTeamId) {
          meEl.innerHTML = '<span>战队还没有战绩，完成一局就能上榜</span>' +
            '<button type="button" data-act="team">看战队</button>';
        } else {
          meEl.innerHTML = '<span>组建战队，和队友一起上榜</span>' +
            '<button type="button" data-act="team">创建 / 加入</button>';
        }
        return;
      }

      if (!this.online) {
        meEl.innerHTML = '<span>登录后可参与排名，进度与战绩自动上云</span>' +
          '<button type="button" data-act="login">去登录</button>';
      } else if (d && d.me) {
        var mv = this._metricText(d.me);
        var bg = (typeof bestGrade === 'function') ? bestGrade() : null;
        meEl.innerHTML = '<span class="rm-left">我的排名 · 第 <b>' + d.me.rank + '</b> 名 / 共 ' + d.total + ' 人</span>' +
          (bg ? '<i class="rk-me-grade hr-g-' + bg.grade + '" title="你历史最高评级 · ' + bg.label + '">最高 ' + bg.grade + '</i>' : '') +
          '<em class="' + mv.cls + '">' + mv.text + '</em>';
      } else if (d && d.scope === 'region' && !this.myRegion) {
        meEl.innerHTML = '<span>加入地区后即可参与地区榜</span>' +
          '<button type="button" data-act="region">加入地区</button>';
      } else {
        meEl.innerHTML = '<span>你还没有战绩，完成一局模拟交易就能上榜</span>';
      }
    },

    /* 地区选择器 */
    openRegionPicker: function () {
      var layer = document.getElementById('regionLayer');
      if (!layer) return;
      if (!this.online) {
        this.showLogin();
        return;
      }
      this.renderRegionGrid();
      layer.classList.add('show');
    },

    closeRegionPicker: function () {
      var layer = document.getElementById('regionLayer');
      if (layer) layer.classList.remove('show');
    },

    renderRegionGrid: function () {
      var grid = document.getElementById('regionGrid');
      if (!grid) return;
      var self = this;
      var list = this.regions;
      if (!list || !list.length) {
        grid.innerHTML = '<div class="hist-empty">地区列表读取中…</div>';
        // 触发一次拉取
        this.req('/leaderboard', { method: 'GET', params: { scope: 'all', withRegions: '1', limit: 1 } })
          .then(function (r) {
            if (r && r.data && r.data.regions) {
              self.regions = r.data.regions;
              self.renderRegionGrid();
            }
          })
          .catch(function () {});
        return;
      }
      var html = '';
      list.forEach(function (r) {
        var on = (r.code === self.myRegion) ? ' on' : '';
        html += '<button type="button" class="rg' + on + '" data-code="' + escapeHtml(r.code) + '">' +
          escapeHtml(r.name) + '</button>';
      });
      grid.innerHTML = html;
    },

    refreshRankEntry: function () {
      var scopeEl = document.getElementById('lobbyRankScope');
      if (scopeEl) scopeEl.textContent = this.myRegion ? this.regionName(this.myRegion) : '全国';
      var tip = document.getElementById('lobbyRankTip');
      if (tip) {
        var me = this._rank && this._rank.me;
        var rank = me && me.rank ? me.rank : 0;
        tip.textContent = rank ? '第 ' + rank + ' 名' : '';
        tip.className = 'lh-pnl' + (rank ? ' up' : '');
      }
      // 大厅排行榜入口旁:标注你历史最高评级(本地战绩,与 HUD/结算同一套 computeGrade)
      var bgEl = document.getElementById('lobbyRankGrade');
      if (bgEl) {
        var bg = (typeof bestGrade === 'function') ? bestGrade() : null;
        if (bg) {
          bgEl.textContent = bg.grade;
          bgEl.className = 'lk-grade hr-g-' + bg.grade;
          bgEl.title = '你历史最高评级 · ' + bg.label;
        } else {
          bgEl.textContent = '—';
          bgEl.className = 'lk-grade lk-none';
          bgEl.title = '完成一局解锁评级';
        }
      }
    },

    /* ----------------------- 战队 ----------------------- */
    /** 大厅「我的战队」入口文案 */
    refreshTeamEntry: function () {
      var scopeEl = document.getElementById('lobbyTeamScope');
      var tip = document.getElementById('lobbyTeamTip');
      var t = this._team && this._team.team;
      if (scopeEl) scopeEl.textContent = t ? (t.memberCount + '/' + (t.maxMembers || 10) + ' 人') : '未加入';
      if (tip) {
        tip.textContent = t ? t.name : '';
        tip.className = 'lh-pnl' + (t ? ' up' : '');
      }
    },

    /** 读地址栏 ?team=CODE（队友分享的邀请链接） */
    readTeamParam: function () {
      try {
        var code = (new URL(location.href)).searchParams.get('team') || '';
        code = String(code).toUpperCase().trim();
        if (code) this._pendingTeamCode = code;
        return code;
      } catch (e) {
        return '';
      }
    },

    /** 清掉地址栏的 ?team=（加入成功后调用，避免反复提示） */
    clearTeamParam: function () {
      this._pendingTeamCode = '';
      try {
        var u = new URL(location.href);
        if (!u.searchParams.get('team')) return;
        u.searchParams.delete('team');
        history.replaceState(null, '', u.toString());
      } catch (e) { /* 老浏览器忽略 */ }
    },

    /** 拉取我的战队（未登录/未启用时置空） */
    loadTeam: async function () {
      if (!this.enabled || !this.token) {
        this._team = null;
        this.refreshTeamEntry();
        return null;
      }
      try {
        var r = await this.req('/team', { method: 'GET' });
        this._team = (r && r.data) ? r.data : null;
      } catch (e) {
        if (e && e.status === 401) this._clearSession();
        this._team = null;
      }
      this.refreshTeamEntry();
      return this._team;
    },

    createTeam: async function (name) {
      var r = await this.req('/team', { method: 'POST', body: { name: String(name || '') } });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    joinTeam: async function (code) {
      var r = await this.req('/team/join', { method: 'POST', body: { code: String(code || '') } });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    leaveTeam: async function () {
      var r = await this.req('/team/leave', { method: 'POST', body: {} });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    disbandTeam: async function () {
      var r = await this.req('/team/disband', { method: 'POST', body: {} });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    kickMember: async function (uid) {
      var r = await this.req('/team/kick', { method: 'POST', body: { uid: Number(uid) } });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    transferOwner: async function (uid) {
      var r = await this.req('/team/transfer', { method: 'POST', body: { uid: Number(uid) } });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    renameTeam: async function (name) {
      var r = await this.req('/team/rename', { method: 'POST', body: { name: String(name || '') } });
      this._applyTeam(r && r.data);
      return r && r.data;
    },

    /** 统一吸收接口返回的战队视图，并同步入口 / 面板 / 战队榜 */
    _applyTeam: function (data) {
      if (data && typeof data === 'object' && data.team !== undefined) this._team = data;
      this.refreshTeamEntry();
      this.renderTeam();
      if (this._rank.scope === 'team') this.fetchRank();
    },

    teamInviteLink: function () {
      var t = this._team && this._team.team;
      var code = t ? t.code : this._pendingTeamCode;
      if (!code) return '';
      var base = String(location.href).split('#')[0].split('?')[0];
      return base + '?team=' + encodeURIComponent(code);
    },

    /** 复制到剪贴板（http 下 clipboard 不可用时回退到 textarea 方案） */
    _copy: function (text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
          return true;
        }
      } catch (e) {}
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        return true;
      } catch (e) {
        return false;
      }
    },

    openTeam: async function () {
      var layer = document.getElementById('teamLayer');
      if (!layer) return;
      if (!this.enabled) {
        alert('战队需要云端服务：请先部署后端，并把 app/cloud.config.js 的 API_BASE 指向它。');
        return;
      }
      layer.classList.add('show');
      var prefill = this._pendingTeamCode || this.readTeamParam();
      if (!this.token) {
        // 未登录也先打开面板，引导登录后再创建/加入，避免「点了没反应」
        this.renderTeam(prefill);
        return;
      }
      await this.loadTeam();
      this.renderTeam(prefill);
    },

    closeTeam: function () {
      var layer = document.getElementById('teamLayer');
      if (layer) layer.classList.remove('show');
    },

    /** 未加入战队：创建 / 邀请码加入 */
    _teamEmptyHtml: function (code) {
      if (!this.token) {
        return '' +
          '<div class="tm-intro">组一支最多 <b>10 人</b> 的战队，队友各自的战绩会合并进<b>战队榜</b>，' +
          '一个人打得再好也不如一支队合起来稳。</div>' +
          '<div class="tm-login-gate">' +
            '<div class="tm-login-gate-tip">登录后即可创建战队，或凭队友发来的邀请码加入</div>' +
            '<button type="button" data-act="login">登录 / 注册</button>' +
          '</div>';
      }
      return '' +
        '<div class="tm-intro">组一支最多 <b>10 人</b> 的战队，队友各自的战绩会合并进<b>战队榜</b>，' +
        '一个人打得再好也不如一支队合起来稳。</div>' +
        '<div class="tm-block">' +
          '<label>创建战队</label>' +
          '<div class="tm-row">' +
            '<input id="teamNameInput" maxlength="16" placeholder="战队名（2–16 字）" autocomplete="off">' +
            '<button type="button" data-act="create">创建</button>' +
          '</div>' +
          '<div class="tm-hint">创建后你自动成为队长，可改名 / 踢人 / 转让 / 解散</div>' +
        '</div>' +
        '<div class="tm-or"><span>或</span></div>' +
        '<div class="tm-block">' +
          '<label>用邀请码加入</label>' +
          '<div class="tm-row">' +
            '<input id="teamCodeInput" maxlength="8" placeholder="6 位邀请码" value="' +
              escapeHtml(code || '') + '" autocomplete="off" style="text-transform:uppercase;letter-spacing:2px">' +
            '<button type="button" data-act="join">加入</button>' +
          '</div>' +
          '<div class="tm-hint">向队长要邀请码，或直接打开队友发来的邀请链接</div>' +
        '</div>' +
        '<div class="tm-msg" id="teamMsg"></div>';
    },

    /** 成员的个人收益率（涨红跌绿；0 局显示 —） */
    _teamMemberVal: function (m) {
      if (!m || !m.n) return { text: '—', cls: 'flat' };
      var v = Number(m.roi) || 0;
      return {
        text: (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2) + '%',
        cls: v > 0 ? 'up' : (v < 0 ? 'down' : 'flat')
      };
    },

    renderTeam: function (prefillCode) {
      var body = document.getElementById('teamBody');
      if (!body) return;
      var d = this._team || {};
      var t = d.team;
      if (!t) {
        body.innerHTML = this._teamEmptyHtml(prefillCode || this._pendingTeamCode);
        return;
      }

      var self = this;
      var isOwner = t.myRole === 'owner';
      var st = t.stats || {};
      var pnl = Number(st.pnl) || 0;
      var roi = Number(st.roi) || 0;
      var pnlCls = pnl > 0 ? 'up' : (pnl < 0 ? 'down' : '');
      var roiCls = roi > 0 ? 'up' : (roi < 0 ? 'down' : '');
      var max = t.maxMembers || 10;
      var html = '';

      // 战队概况
      html += '<div class="tm-hero">' +
        '<div class="tm-hero-top"><b>' + escapeHtml(t.name) + '</b>' +
          (isOwner ? '<i class="tm-badge">队长</i>' : '') +
          (t.rank ? '<i class="tm-badge">战队榜 #' + t.rank + '</i>' : '') +
        '</div>' +
        '<div class="tm-hero-sub">队长 ' + escapeHtml(t.ownerName || '—') +
          (t.regionName ? ' · ' + escapeHtml(t.regionName) : '') +
          ' · ' + t.memberCount + '/' + max + ' 人</div>' +
        '<div class="tm-stats">' +
          '<div><span>累计盈亏</span><b class="' + pnlCls + '">' +
            (pnl >= 0 ? '+$' : '-$') + Math.abs(pnl).toFixed(2) + '</b></div>' +
          '<div><span>累计收益率</span><b class="' + roiCls + '">' +
            (roi >= 0 ? '+' : '-') + Math.abs(roi).toFixed(2) + '%</b></div>' +
          '<div><span>总 局 数</span><b>' + (Number(st.n) || 0) + '</b></div>' +
          '<div><span>胜 率</span><b>' + (Number(st.winrate) || 0) + '%</b></div>' +
        '</div>' +
      '</div>';

      // 邀请区
      html += '<div class="tm-invite">' +
        '<div class="tm-code">邀请码<b>' + escapeHtml(t.code) + '</b></div>' +
        '<div class="tm-invite-btns">' +
          '<button type="button" data-act="copy-code">复制邀请码</button>' +
          '<button type="button" data-act="copy-link">复制邀请链接</button>' +
        '</div>' +
      '</div>';

      // 成员列表
      html += '<div class="tm-block"><label>成员 ' + t.memberCount + '/' + max +
        '（满员后不能再加入）</label><div class="tm-members">';
      (d.members || []).forEach(function (m, i) {
        var isMe = self.user && Number(m.uid) === Number(self.user.id);
        var v = self._teamMemberVal(m);
        html += '<div class="tm-m' + (isMe ? ' me' : '') + '">' +
          '<span class="tm-mno">' + (i + 1) + '</span>' +
          '<div class="tm-mmain">' +
            '<div class="tm-mname">' + escapeHtml(m.username) +
              (m.role === 'owner' ? '<i class="tm-badge">队长</i>' : '') +
              (m.regionName ? '<i class="rk-region">' + escapeHtml(m.regionName) + '</i>' : '') +
            '</div>' +
            '<div class="tm-mmeta">' + (Number(m.n) || 0) + ' 局 · 胜率 ' + (Number(m.winrate) || 0) + '%</div>' +
          '</div>' +
          '<b class="tm-mval ' + v.cls + '">' + v.text + '</b>';
        if (isOwner && !isMe) {
          html += '<div class="tm-mact">' +
            '<button type="button" data-act="transfer" data-uid="' + m.uid + '" title="把队长交给这名队友">转让</button>' +
            '<button type="button" class="danger" data-act="kick" data-uid="' + m.uid + '" title="移出战队">踢出</button>' +
          '</div>';
        }
        html += '</div>';
      });
      html += '</div></div>';

      // 操作
      html += '<div class="tm-actions">' +
        '<button type="button" class="primary" data-act="rank">看战队榜</button>' +
        '<button type="button" data-act="room">战队操盘房</button>' +
        (isOwner ? '<button type="button" data-act="rename">战队改名</button>' : '') +
        (isOwner
          ? '<button type="button" class="danger" data-act="disband">解散战队</button>'
          : '<button type="button" class="danger" data-act="leave">退出战队</button>') +
      '</div>' +
      '<div class="tm-msg" id="teamMsg"></div>';

      body.innerHTML = html;
    },

    /** 面板内动作分发 */
    _teamAct: async function (act, uid, btn) {
      var self = this;
      var msg = document.getElementById('teamMsg');
      function say(text, cls) {
        var el = document.getElementById('teamMsg');
        if (!el) return;
        el.textContent = text || '';
        el.className = 'tm-msg' + (cls ? ' ' + cls : '');
        void msg;
      }

      if (act === 'login') { this.showLogin(); return; }

      var p = null;
      var t = this._team && this._team.team;

      if (act === 'create') {
        var nameEl = document.getElementById('teamNameInput');
        var name = (nameEl && nameEl.value || '').trim();
        if (!name) { say('请先输入战队名', 'err'); return; }
        if (name.length < 2) { say('战队名至少 2 个字符', 'err'); return; }
        p = this.createTeam(name);
      } else if (act === 'join') {
        var codeEl = document.getElementById('teamCodeInput');
        var code = (codeEl && codeEl.value || '').trim().toUpperCase();
        if (!code) { say('请输入邀请码', 'err'); return; }
        p = this.joinTeam(code);
      } else if (act === 'copy-code') {
        if (!t) return;
        this._copy(t.code);
        say('邀请码已复制：' + t.code, 'ok');
        return;
      } else if (act === 'copy-link') {
        var link = this.teamInviteLink();
        if (!link) return;
        this._copy(link);
        say('邀请链接已复制，发给队友即可加入', 'ok');
        return;
      } else if (act === 'rank') {
        this.closeTeam();
        this._rank.scope = 'team';
        this._syncRankUI();
        this.openRank();
        return;
      } else if (act === 'room') {
        this.closeTeam();
        this.openRoom();
        return;
      } else if (act === 'leave') {
        if (!window.confirm('退出后你的战绩不再计入这支战队，确定退出？')) return;
        p = this.leaveTeam();
      } else if (act === 'disband') {
        if (!window.confirm('解散后所有成员都会被移出，战队榜上的这支队伍也会消失。确定解散？')) return;
        p = this.disbandTeam();
      } else if (act === 'rename') {
        var nn = window.prompt('新的战队名（2–16 字）', t ? t.name : '');
        if (nn === null) return;
        nn = nn.trim();
        if (!nn) { say('战队名不能为空', 'err'); return; }
        p = this.renameTeam(nn);
      } else if (act === 'kick') {
        if (!window.confirm('把这名队友移出战队？')) return;
        p = this.kickMember(Number(uid));
      } else if (act === 'transfer') {
        if (!window.confirm('把队长转交给这名队友？转交后你变成普通成员。')) return;
        p = this.transferOwner(Number(uid));
      } else {
        return;
      }

      if (btn) btn.disabled = true;
      try {
        await p;
        if (act === 'create' || act === 'join') this.clearTeamParam();
      } catch (e) {
        if (btn) btn.disabled = false;
        say((e && e.message) || '操作失败', 'err');
        return;
      }
      if (btn) btn.disabled = false;
      void self;
    },

    /** 绑定战队相关 DOM（与登录 UI 独立） */
    bindTeam: function () {
      var self = this;
      if (this._teamBound) return;
      var entry = document.getElementById('btnLobbyTeam');
      if (!entry) return;
      this._teamBound = true;

      entry.addEventListener('click', function () { self.openTeam(); });

      var close = document.getElementById('teamClose');
      if (close) close.addEventListener('click', function () { self.closeTeam(); });

      var body = document.getElementById('teamBody');
      if (body) {
        body.addEventListener('click', function (ev) {
          var b = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
          if (!b) return;
          self._teamAct(b.getAttribute('data-act'), b.getAttribute('data-uid'), b);
        });
        body.addEventListener('keydown', function (ev) {
          if (ev.key !== 'Enter' || !ev.target) return;
          if (ev.target.id === 'teamNameInput') { ev.preventDefault(); self._teamAct('create'); }
          if (ev.target.id === 'teamCodeInput') { ev.preventDefault(); self._teamAct('join'); }
        });
      }

      if (this.enabled) {
        this.readTeamParam();
        this.refreshTeamEntry();
        this.loadTeam();
      }
    },

    /** 绑定排行榜相关 DOM（与登录 UI 独立，纯本地模式下也要能提示） */
    bindRank: function () {
      var self = this;
      if (this._rankBound) return;
      var entry = document.getElementById('btnLobbyRank');
      if (!entry) return;
      this._rankBound = true;

      entry.addEventListener('click', function () { self.openRank(); });

      var close = document.getElementById('rankClose');
      if (close) close.addEventListener('click', function () { self.closeRank(); });

      var tabs = document.querySelectorAll('#rankLayer .rt');
      for (var i = 0; i < tabs.length; i++) {
        (function (el) {
          el.addEventListener('click', function () {
            self.setRankScope(el.getAttribute('data-scope'));
          });
        })(tabs[i]);
      }

      var ms = document.querySelectorAll('#rankLayer .rm');
      for (var j = 0; j < ms.length; j++) {
        (function (el) {
          el.addEventListener('click', function () {
            self.setRankMetric(el.getAttribute('data-metric'));
          });
        })(ms[j]);
      }

      var regionBtn = document.getElementById('rankRegionBtn');
      if (regionBtn) regionBtn.addEventListener('click', function () { self.openRegionPicker(); });

      var regionClose = document.getElementById('regionClose');
      if (regionClose) regionClose.addEventListener('click', function () { self.closeRegionPicker(); });

      var grid = document.getElementById('regionGrid');
      if (grid) {
        grid.addEventListener('click', function (ev) {
          var b = ev.target && ev.target.closest ? ev.target.closest('.rg') : null;
          if (!b) return;
          var code = b.getAttribute('data-code');
          Promise.resolve(self.setRegion(code)).then(function () {
            self.closeRegionPicker();
            self._syncRankUI();
            return self.fetchRank();
          }).catch(function (e) {
            alert((e && e.message) || '设置地区失败');
          });
        });
      }

      var quit = document.getElementById('regionQuit');
      if (quit) {
        quit.addEventListener('click', function () {
          Promise.resolve(self.setRegion('')).then(function () {
            self.closeRegionPicker();
            self._syncRankUI();
            self._rank.scope = 'all';
            self._syncRankUI();
            return self.fetchRank();
          }).catch(function (e) {
            alert((e && e.message) || '操作失败');
          });
        });
      }

      var meEl = document.getElementById('rankMe');
      if (meEl) {
        meEl.addEventListener('click', function (ev) {
          var act = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-act');
          if (act === 'login') self.showLogin();
          if (act === 'region') self.openRegionPicker();
          if (act === 'team') { self.closeRank(); self.openTeam(); }
        });
      }

      // 排行榜行点击 → 打开对战详情
      var listEl = document.getElementById('rankList');
      if (listEl) {
        listEl.addEventListener('click', function (ev) {
          var row = ev.target && ev.target.closest ? ev.target.closest('.rk-row') : null;
          if (!row) return;
          var kind = row.getAttribute('data-kind');
          if (kind === 'team') self.openRankDetail('team', row.getAttribute('data-tid'));
          else if (kind === 'user') self.openRankDetail('user', row.getAttribute('data-uid'));
        });
      }

      // 对战详情弹层关闭
      var detailClose = document.getElementById('rankDetailClose');
      if (detailClose) detailClose.addEventListener('click', function () {
        var l = document.getElementById('rankDetailLayer');
        if (l) l.classList.remove('show');
      });
      var detailLayer = document.getElementById('rankDetailLayer');
      if (detailLayer) {
        detailLayer.addEventListener('click', function (ev) {
          if (ev.target === detailLayer) detailLayer.classList.remove('show');
        });
      }

      // 弹幕关闭
      var dmClose = document.getElementById('danmakuClose');
      if (dmClose) dmClose.addEventListener('click', function () { self.closeDanmaku(); });

      if (this.enabled) {
        this.getRegion();
        this.refreshRankEntry();
      }
    },

    /* ===================== 战队操盘房 ===================== */
    /** 实时查重用户名是否可用。 */
    authCheck: async function (username) {
      if (!this.enabled) return null;
      try {
        var r = await this.req('/auth/check', { method: 'GET', params: { username: username } });
        return r && r.data ? r.data : null;
      } catch (e) { return null; }
    },

    roomInfo: async function () {
      var r = await this.req('/team/room/info', { method: 'GET' });
      return r && r.data ? r.data : null;
    },
    roomCreate: async function (mode, total, allocations) {
      var r = await this.req('/team/room/create', { method: 'POST', body: { mode: mode, total: total, allocations: allocations || {} } });
      return r && r.data ? r.data : null;
    },
    roomUpdate: async function (opts) {
      var r = await this.req('/team/room/update', { method: 'POST', body: opts || {} });
      return r && r.data ? r.data : null;
    },
    roomChat: async function (since) {
      var r = await this.req('/team/room/chat', { method: 'GET', params: { since: since || 0 } });
      return (r && r.data && r.data.messages) ? r.data.messages : [];
    },
    roomChatSend: async function (text) {
      var r = await this.req('/team/room/chat/send', { method: 'POST', body: { text: text } });
      return (r && r.data && r.data.message) ? r.data.message : null;
    },
    roomHeartbeat: async function (equity, capital) {
      try { await this.req('/team/room/heartbeat', { method: 'POST', body: { equity: equity, capital: capital } }); } catch (e) {}
    },

    _fmtMoney: function (n) {
      n = Number(n) || 0;
      return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
    },
    _roomModeName: function (mode) {
      if (mode === 'pool') return '一起用总金额';
      if (mode === 'custom') return '逐人分配金额';
      return '平分初始金额';
    },

    /** 打开操盘房（队长建房/队员加入都走这里）。 */
    openRoom: async function () {
      if (!this.enabled) { alert('操盘房需要云端服务：请先部署后端，并把 app/cloud.config.js 的 API_BASE 指向它。'); return; }
      try {
        var view = await this.roomInfo();
        if (!view) return;
        this._roomView = view;
        this._roomLastMsg = 0;
        this.renderRoom(view);
        var layer = document.getElementById('roomLayer');
        if (layer) { layer.style.display = 'flex'; layer.classList.remove('room-min'); }
        var fb = document.getElementById('roomFloatBtn');
        if (fb) fb.classList.add('hidden');
        this._roomOpen = true;
        this._startRoomLoops();
        this._roomRefreshChat();
      } catch (e) {
        alert('打开操盘房失败：' + ((e && e.message) || e));
      }
    },

    _startRoomLoops: function () {
      var self = this;
      this._stopRoomLoops();
      this._roomInfoTimer = setInterval(function () { self._roomRefreshInfo(); }, 5000);
      this._roomChatTimer = setInterval(function () { self._roomRefreshChat(); }, 2500);
      this._roomHbTimer = setInterval(function () { self._roomHeartbeatTick(); }, 2000);
    },
    _stopRoomLoops: function () {
      if (this._roomInfoTimer) { clearInterval(this._roomInfoTimer); this._roomInfoTimer = null; }
      if (this._roomChatTimer) { clearInterval(this._roomChatTimer); this._roomChatTimer = null; }
      if (this._roomHbTimer) { clearInterval(this._roomHbTimer); this._roomHbTimer = null; }
    },
    _roomRefreshInfo: async function () {
      if (!this._roomOpen) return;
      try {
        var view = await this.roomInfo();
        if (!view) return;
        this._roomView = view;
        this._renderRoomDynamic(view);
      } catch (e) {}
    },
    _roomRefreshChat: async function () {
      if (!this._roomOpen) return;
      try {
        var msgs = await this.roomChat(this._roomLastMsg || 0);
        if (msgs && msgs.length) this.appendRoomChat(msgs);
      } catch (e) {}
    },
    _roomHeartbeatTick: function () {
      if (!this._roomOpen) return;
      try {
        if (window.S && window.S.phase === 'live') this.roomHeartbeat(window.S.equity, window.S.capital);
      } catch (e) {}
    },

    /** 渲染整个房间（首屏）。 */
    renderRoom: function (view) {
      var layer = document.getElementById('roomLayer');
      if (!layer) return;
      var tn = document.getElementById('roomTeamName');
      if (tn) tn.textContent = (view.teamName || '战队') + ' 操盘房';
      var mb = document.getElementById('roomModeBadge');
      if (mb) mb.textContent = view.room ? this._roomModeName(view.room.mode) : '';
      var sb = document.getElementById('roomStatusBadge');
      if (sb) {
        sb.textContent = view.room ? (view.room.status === 'open' ? '开放中' : '已关闭') : '';
        sb.className = 'room-status ' + (view.room && view.room.status === 'open' ? 'on' : 'off');
      }
      var sub = document.getElementById('roomSub');
      if (sub) sub.textContent = view.room
        ? ('总金额 ' + this._fmtMoney(view.room.total) + ' · ' + this._roomModeName(view.room.mode))
        : (view.myRole === 'owner' ? '你还没有创建操盘房' : '队长尚未创建操盘房');
      this._renderRoomDynamic(view);
    },

    /** 渲染房间动态部分（成员/汇总/队长面板），不触碰聊天。 */
    /** 让元素里的数字平滑跳动(复用全局 rollDigits;不可用时退回纯文本) */
    _rollText: function (el, text) {
      if (typeof rollDigits === 'function') { rollDigits(el, text); return; }
      if (el) el.textContent = text;
    },

    _renderRoomDynamic: function (view) {
      // 团队汇总:三行结构固定,只原地更新三个数字,避免每 5s 整块重建造成的「整个在闪」
      var sum = document.getElementById('roomSummary');
      if (sum) {
        var key = view.room ? (view.room.mode + '|' + view.room.total) : 'none';
        if (sum._built && sum._builtFor === key) {
          var bs = sum.querySelectorAll('.rs-row > b');
          var eq = Number(view.teamEquity) || 0;
          var cap = Number(view.teamCapital) || 0;
          var pct = cap > 0 ? (eq - cap) / cap * 100 : 0;
          var cls = pct >= 0 ? 'up' : 'down';
          if (bs[0]) this._rollText(bs[0], this._fmtMoney(eq));
          if (bs[1]) this._rollText(bs[1], this._fmtMoney(cap));
          if (bs[2]) {
            this._rollText(bs[2], (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%');
            bs[2].className = 'rs-pct ' + cls;
          }
        } else {
          sum.innerHTML = this._roomSummaryHtml(view);
          sum._built = true;
          sum._builtFor = key;
        }
      }
      // 成员战况:成员集合没变时只原地更新盈亏 / 进度条 / 百分比,不重播整行入场动画
      var wrap = document.getElementById('roomMembers');
      if (wrap) {
        if (!view.room) {
          wrap.innerHTML = '<div class="rm-empty">' + (view.myRole === 'owner' ? '点击下方按钮创建操盘房' : '等队长创建操盘房后即可一起操盘') + '</div>';
          wrap._rmSig = '';
        } else {
          var sig = (view.members || []).map(function (m) { return m.uid; }).join(',');
          if (wrap._rmSig === sig) {
            var self = this;
            (view.members || []).forEach(function (m) {
              var item = wrap.querySelector('.rm-item[data-uid="' + m.uid + '"]');
              if (!item) return;
              var pct = Number(m.pnlPct) || 0;
              var pnlCls = pct > 0 ? 'up' : (pct < 0 ? 'down' : '');
              var w = Math.min(100, Math.abs(pct));
              var color = pct >= 0 ? 'var(--up, #ff5a6a)' : 'var(--down, #2fd07a)';
              var eqSpan = item.querySelector('.rm-eq');
              if (eqSpan) { self._rollText(eqSpan, m.equity > 0 ? self._fmtMoney(m.equity) : '—'); eqSpan.className = 'rm-eq ' + pnlCls; }
              var pctEl = item.querySelector('.rm-pct');
              if (pctEl) { pctEl.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%'; pctEl.className = 'rm-pct ' + pnlCls; }
              var bar = item.querySelector('.rm-bar i');
              if (bar) { bar.style.width = w + '%'; bar.style.background = color; }
              item.classList.toggle('online', !!m.online);
            });
          } else {
            wrap.innerHTML = (view.members || []).map(this._roomMemberHtml, this).join('');
            wrap._rmSig = sig;
          }
        }
      }
      var cap = document.getElementById('roomCaptain');
      if (cap) {
        var capSig = view.myRole === 'owner'
          ? (view.room ? (view.room.mode + '|' + view.room.status + '|' + view.room.total) : 'create')
          : 'none';
        if (cap._capSig === capSig) {
          // 状态没变,保留当前 DOM,避免每 5s 重渲染冲掉队长正在填的表单
        } else {
          cap._capSig = capSig;
          if (view.myRole === 'owner') {
            cap.style.display = '';
            cap.innerHTML = this._roomCaptainFormHtml(view);
            this._wireRoomCaptain();
          } else {
            cap.style.display = 'none';
          }
        }
      }
      var enter = document.getElementById('roomEnterBtn');
      if (enter) {
        if (view.room && view.room.status === 'open') {
          enter.style.display = '';
          var cap2 = Number(view.myCap) || 0;
          enter.textContent = cap2 > 0 ? ('进入操盘（我的资金 ' + this._fmtMoney(cap2) + '）') : '进入操盘';
        } else {
          enter.style.display = 'none';
        }
      }
    },

    _roomSummaryHtml: function (view) {
      var eq = Number(view.teamEquity) || 0;
      var cap = Number(view.teamCapital) || 0;
      var pct = cap > 0 ? (eq - cap) / cap * 100 : 0;
      var cls = pct >= 0 ? 'up' : 'down';
      return '<div class="rs-row"><span>团队实时净值</span><b>' + this._fmtMoney(eq) + '</b></div>' +
        '<div class="rs-row"><span>团队总资金</span><b>' + this._fmtMoney(cap) + '</b></div>' +
        '<div class="rs-row"><span>团队浮动盈亏</span><b class="rs-pct ' + cls + '">' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%</b></div>';
    },
    _roomMemberHtml: function (m) {
      var pct = Number(m.pnlPct) || 0;
      var pnlCls = pct > 0 ? 'up' : (pct < 0 ? 'down' : '');
      var w = Math.min(100, Math.abs(pct));
      var color = pct >= 0 ? 'var(--up, #ff5a6a)' : 'var(--down, #2fd07a)';
      return '<div class="rm-item' + (m.online ? ' online' : '') + '" data-uid="' + m.uid + '">' +
        '<div class="rm-top"><span class="rm-name">' + escapeHtml(m.username) +
          (m.role === 'owner' ? '<i class="tm-badge">队长</i>' : '') + '</span>' +
          '<span class="rm-dot ' + (m.online ? 'on' : '') + '" title="' + (m.online ? '实时在线' : '离线') + '"></span></div>' +
        '<div class="rm-line"><span>分配 ' + this._fmtMoney(m.cap) + '</span>' +
          '<span class="rm-eq ' + pnlCls + '">' + (m.equity > 0 ? this._fmtMoney(m.equity) : '—') + '</span></div>' +
        '<div class="rm-bar"><i style="width:' + w + '%;background:' + color + '"></i></div>' +
        '<div class="rm-pct ' + pnlCls + '">' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%</div>' +
      '</div>';
    },
    _roomCaptainFormHtml: function (view) {
      var hasRoom = !!(view.room);
      var room = view.room;
      var mode = room ? room.mode : 'split';
      var total = room ? room.total : 100000;
      var tip = hasRoom
        ? '队长设置：选择资金模式、设定总额，队员即可加入一起操盘'
        : '你还没有操盘房：选择资金模式、设定总额，点击下方按钮创建，队员即可加入一起操盘';
      var actions = hasRoom
        ? '<button type="button" class="primary" id="roomUpdateBtn">保存设置</button>' +
          '<button type="button" id="roomToggleBtn">' + (room.status === 'open' ? '关闭房间' : '开放房间') + '</button>'
        : '<button type="button" class="primary" id="roomCreateBtn">创建操盘房</button>';
      return '<div class="room-cap-tip">' + tip + '</div>' +
      '<div class="room-cap-form">' +
        '<label>资金模式</label>' +
        '<div class="room-mode-sel" id="roomModeSel">' +
          '<button type="button" data-mode="split" class="' + (mode === 'split' ? 'on' : '') + '">平分</button>' +
          '<button type="button" data-mode="pool" class="' + (mode === 'pool' ? 'on' : '') + '">共用总额</button>' +
          '<button type="button" data-mode="custom" class="' + (mode === 'custom' ? 'on' : '') + '">逐人分配</button>' +
        '</div>' +
        '<label>总金额（队长投入 / 团队总池）</label>' +
        '<input type="number" id="roomTotalInput" value="' + (Number(total) || 0) + '" min="100" />' +
        '<div class="room-custom" id="roomCustomWrap" style="' + (mode === 'custom' ? '' : 'display:none') + '">' +
          '<label>逐人初始金额</label><div id="roomCustomList">' + this._roomCustomListHtml(view) + '</div>' +
        '</div>' +
        '<div class="room-cap-actions">' + actions + '</div>' +
        '<div class="room-cap-msg" id="roomCapMsg"></div>' +
      '</div>';
    },
    _roomCustomListHtml: function (view) {
      var html = '';
      (view.members || []).forEach(function (m) {
        html += '<div class="room-custom-row"><span>' + escapeHtml(m.username) + '</span>' +
          '<input type="number" data-uid="' + m.uid + '" value="' + (Number(m.cap) || 0) + '" min="0" /></div>';
      });
      return html;
    },
    _wireRoomCaptain: function () {
      var self = this;
      var sel = document.getElementById('roomModeSel');
      if (sel) {
        sel.querySelectorAll('button[data-mode]').forEach(function (b) {
          b.addEventListener('click', function () {
            sel.querySelectorAll('button').forEach(function (x) { x.classList.remove('on'); });
            b.classList.add('on');
            var custom = document.getElementById('roomCustomWrap');
            var isCustom = b.getAttribute('data-mode') === 'custom';
            if (custom) custom.style.display = isCustom ? '' : 'none';
            if (isCustom) {
              var list = document.getElementById('roomCustomList');
              if (list) list.innerHTML = self._roomCustomListHtml(self._roomView || { members: [] });
            }
          });
        });
      }
      var upd = document.getElementById('roomUpdateBtn');
      if (upd) upd.addEventListener('click', function () { self._roomSave(); });
      var crt = document.getElementById('roomCreateBtn');
      if (crt) crt.addEventListener('click', function () { self._roomCreate(); });
      var tog = document.getElementById('roomToggleBtn');
      if (tog) tog.addEventListener('click', function () { self._roomToggle(); });
    },
    _roomCapMsg: function (t, cls) {
      var el = document.getElementById('roomCapMsg');
      if (el) { el.textContent = t || ''; el.className = 'room-cap-msg' + (cls ? ' ' + cls : ''); }
    },
    _roomSave: async function () {
      var self = this;
      var sel = document.getElementById('roomModeSel');
      var mode = 'split';
      if (sel) { var on = sel.querySelector('button.on'); if (on) mode = on.getAttribute('data-mode'); }
      var totalEl = document.getElementById('roomTotalInput');
      var total = totalEl ? Number(totalEl.value) : 0;
      if (!(total > 0)) { this._roomCapMsg('请填写大于 0 的总金额', 'err'); return; }
      var allocations = {};
      if (mode === 'custom') {
        var list = document.getElementById('roomCustomList');
        if (list) list.querySelectorAll('input[data-uid]').forEach(function (inp) {
          allocations[Number(inp.getAttribute('data-uid'))] = Number(inp.value) || 0;
        });
      }
      this._roomCapMsg('保存中…');
      try {
        var view = await this.roomUpdate({ mode: mode, total: total, allocations: allocations });
        if (view) { this._roomView = view; this.renderRoom(view); }
        this._roomCapMsg('已保存', 'ok');
      } catch (e) { this._roomCapMsg((e && e.message) || '保存失败', 'err'); }
    },
    _roomToggle: async function () {
      var view = this._roomView;
      if (!view || !view.room) return;
      var next = view.room.status === 'open' ? 'closed' : 'open';
      try {
        var v = await this.roomUpdate({ status: next });
        if (v) { this._roomView = v; this.renderRoom(v); }
      } catch (e) { this._roomCapMsg((e && e.message) || '操作失败', 'err'); }
    },
    /** 队长建房（无房间时调用，走 /team/room/create） */
    _roomCreate: async function () {
      var self = this;
      var sel = document.getElementById('roomModeSel');
      var mode = 'split';
      if (sel) { var on = sel.querySelector('button.on'); if (on) mode = on.getAttribute('data-mode'); }
      var totalEl = document.getElementById('roomTotalInput');
      var total = totalEl ? Number(totalEl.value) : 0;
      if (!(total > 0)) { this._roomCapMsg('请填写大于 0 的总金额', 'err'); return; }
      var allocations = {};
      if (mode === 'custom') {
        var list = document.getElementById('roomCustomList');
        if (list) list.querySelectorAll('input[data-uid]').forEach(function (inp) {
          allocations[Number(inp.getAttribute('data-uid'))] = Number(inp.value) || 0;
        });
      }
      this._roomCapMsg('创建中…');
      try {
        var view = await this.roomCreate(mode, total, allocations);
        if (view) { this._roomView = view; this.renderRoom(view); }
        this._roomCapMsg('已创建并开放操盘房', 'ok');
      } catch (e) { this._roomCapMsg((e && e.message) || '创建失败', 'err'); }
    },

    appendRoomChat: function (msgs) {
      var box = document.getElementById('roomChat');
      if (!box) return;
      var self = this;
      (msgs || []).forEach(function (m) {
        if (m.id <= (self._roomLastMsg || 0)) return;
        self._roomLastMsg = m.id;
        var me = self.user && Number(m.uid) === Number(self.user.id);
        var div = document.createElement('div');
        div.className = 'rc-msg' + (me ? ' me' : '');
        var who = document.createElement('span');
        who.className = 'rc-who'; who.textContent = m.username || '—';
        var txt = document.createElement('span');
        txt.className = 'rc-text'; txt.textContent = m.text || '';
        div.appendChild(who); div.appendChild(txt);
        box.appendChild(div);
      });
      box.scrollTop = box.scrollHeight;
    },
    sendRoomChat: async function () {
      var inp = document.getElementById('roomChatInput');
      if (!inp) return;
      var text = inp.value.trim();
      if (!text) return;
      inp.value = '';
      try {
        var m = await this.roomChatSend(text);
        if (m) this.appendRoomChat([m]);
      } catch (e) {}
    },

    /** 进入操盘：以房间分配的资金启动本地模拟（保留房间轮询/心跳）。 */
    enterRoomGame: function () {
      var view = this._roomView;
      if (!view || !view.room) { alert('房间不存在'); return; }
      var cap = Number(view.myCap) || 0;
      if (cap <= 0) { alert('你在该房间还没有分配操盘资金（联系队长设置金额）'); return; }
      var layer = document.getElementById('roomLayer');
      if (layer) layer.style.display = 'none';
      var fb = document.getElementById('roomFloatBtn');
      if (fb) fb.classList.remove('hidden');
      try {
        if (typeof window.startGame === 'function') window.startGame(cap, 100, 400);
        else alert('无法启动操盘（游戏脚本未就绪）');
      } catch (e) { alert('启动失败：' + (e && e.message)); }
    },
    hideRoomOverlay: function () {
      var layer = document.getElementById('roomLayer');
      if (layer) layer.style.display = 'none';
      var fb = document.getElementById('roomFloatBtn');
      if (fb && this._roomView && this._roomView.room && this._roomOpen) fb.classList.remove('hidden');
    },
    showRoomOverlay: function () {
      var layer = document.getElementById('roomLayer');
      if (layer) {
        layer.style.display = 'flex';
        layer.classList.toggle('room-min', !!(window.S && window.S.phase === 'live'));
      }
      var fb = document.getElementById('roomFloatBtn');
      if (fb) fb.classList.add('hidden');
    },
    closeRoom: function () {
      this._roomOpen = false;
      this._stopRoomLoops();
      var layer = document.getElementById('roomLayer');
      if (layer) { layer.style.display = 'none'; layer.classList.remove('room-min'); }
      var fb = document.getElementById('roomFloatBtn');
      if (fb) fb.classList.add('hidden');
    },

    /* ----------------------- 登录 UI ----------------------- */
    showLogin: function () {
      var el = document.getElementById('authOverlay');
      if (el) el.classList.remove('hidden');
    },
    hideLogin: function () {
      var el = document.getElementById('authOverlay');
      if (el) el.classList.add('hidden');
    },

    _refreshLogoutBtn: function () {
      var btn = document.getElementById('authLogout');
      if (!btn) return;
      btn.style.display = this.online ? 'block' : 'none';
    },

    /* -------- 右上角常驻账户胶囊：登录入口 / 已登录状态 / 退出 -------- */
    ensureBadge: function () {
      if (!this.enabled) return; // 未启用云端时完全不插入任何 DOM
      var self = this;
      if (!document.body) {
        // body 还没就绪，等 DOMContentLoaded 再试一次
        document.addEventListener('DOMContentLoaded', function () { self.ensureBadge(); });
        return;
      }
      if (document.getElementById('cloudBadge')) { this.refreshBadge(); return; }

      var badge = document.createElement('div');
      badge.id = 'cloudBadge';
      badge.className = 'cloud-badge';
      badge.innerHTML = '<span class="cb-dot"></span><span class="cb-name">云端</span>';
      document.body.appendChild(badge);

      var menu = document.createElement('div');
      menu.id = 'cloudMenu';
      menu.className = 'cloud-menu';
      menu.innerHTML =
        '<div class="cm-id">未登录</div>' +
        '<button type="button" data-act="open">登录 / 注册</button>' +
        '<button type="button" data-act="logout" style="display:none">退出登录</button>';
      document.body.appendChild(menu);

      badge.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (self.online) {
          self.refreshBadge();
          menu.classList.toggle('show');
        } else {
          self.showLogin();
        }
      });
      menu.addEventListener('click', function (ev) {
        var act = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-act');
        if (!act) return;
        menu.classList.remove('show');
        if (act === 'open') { self.showLogin(); return; }
        if (act === 'logout') {
          if (window.confirm('退出后将停止云同步（本地进度仍保留）。确定退出？')) {
            self.logout();
          }
        }
      });
      document.addEventListener('click', function () { menu.classList.remove('show'); });

      this.refreshBadge();
    },

    refreshBadge: function () {
      var badge = document.getElementById('cloudBadge');
      if (!badge) return;
      var menu = document.getElementById('cloudMenu');
      var nameEl = badge.querySelector('.cb-name');
      var idEl = menu ? menu.querySelector('.cm-id') : null;
      var openBtn = menu ? menu.querySelector('[data-act="open"]') : null;
      var outBtn = menu ? menu.querySelector('[data-act="logout"]') : null;

      if (this.online && this.user) {
        badge.classList.add('on');
        if (nameEl) nameEl.textContent = this.user.username || '已登录';
        badge.title = '云端已连接：' + (this.user.username || '') + '（点击查看/退出）';
        if (idEl) idEl.textContent = '已登录：' + (this.user.username || '');
        if (openBtn) openBtn.style.display = 'none';
        if (outBtn) outBtn.style.display = 'block';
      } else {
        badge.classList.remove('on');
        if (nameEl) nameEl.textContent = '云端登录';
        badge.title = '点击登录云端账号，进度将自动保存到云端';
        if (idEl) idEl.textContent = '未登录（进度仅保存在本机）';
        if (openBtn) openBtn.style.display = 'block';
        if (outBtn) outBtn.style.display = 'none';
      }
    },

    bindRoom: function () {
      var self = this;
      if (this._roomBound) return;
      this._roomBound = true;
      var layer = document.getElementById('roomLayer');
      if (!layer) return;
      var close = document.getElementById('roomClose');
      if (close) close.addEventListener('click', function () { self.hideRoomOverlay(); });
      var enter = document.getElementById('roomEnterBtn');
      if (enter) enter.addEventListener('click', function () { self.enterRoomGame(); });
      var send = document.getElementById('roomChatSend');
      if (send) send.addEventListener('click', function () { self.sendRoomChat(); });
      var inp = document.getElementById('roomChatInput');
      if (inp) inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') self.sendRoomChat(); });
      var fb = document.getElementById('roomFloatBtn');
      if (fb) {
        fb.addEventListener('click', function () { self.showRoomOverlay(); });
        // 退出/重开一局时隐藏浮标
        document.addEventListener('click', function (e) {
          if (e.target && e.target.id === 'btnRestart') fb.classList.add('hidden');
        });
      }
    },

    bindAuth: function () {
      var self = this;
      // 幂等：可能被 DOMContentLoaded 与 init() 各调用一次，只绑一次
      if (this._authBound) return;
      // 懒初始化配置：bindAuth 可能早于 init() 执行，此时 enabled 还是 false，
      // 若直接 return 会导致所有按钮事件都没绑上（历史 Bug）。
      if (!this.cfg) {
        this.cfg = window.CLOUD_CONFIG || {};
        this.apiBase = (this.cfg.API_BASE || '').trim();
        this.enabled = this.apiBase !== '' && this.apiBase !== 'false';
        // 顺带恢复本地登录态，供胶囊显示
        try { this.token = localStorage.getItem(KEY_TOKEN) || ''; } catch (e) { this.token = ''; }
        try {
          var u0 = localStorage.getItem(KEY_USER);
          this.user = u0 ? JSON.parse(u0) : null;
        } catch (e) { this.user = null; }
        this.online = !!(this.token && this.user);
      }
      if (!this.enabled) return;
      this._authBound = true;

      // 账户胶囊独立于登录浮层，先挂上
      this.ensureBadge();

      var overlay = document.getElementById('authOverlay');
      if (!overlay) { this._authBound = false; return; }
      var userEl = document.getElementById('authUser');
      var hintEl = document.getElementById('authUserHint');
      var passEl = document.getElementById('authPass');
      var submitEl = document.getElementById('authSubmit');
      var errEl = document.getElementById('authErr');
      var wbEl = document.getElementById('authWb');
      var logoutEl = document.getElementById('authLogout');
      var skipEl = document.getElementById('authSkip');
      var tabLogin = document.getElementById('authTabLogin');
      var tabReg = document.getElementById('authTabRegister');

      var mode = 'login'; // 'login' | 'register'
      function setErr(msg) { if (errEl) errEl.textContent = msg || ''; }
      function setMode(m) {
        mode = m;
        if (tabLogin) tabLogin.classList.toggle('active', m === 'login');
        if (tabReg) tabReg.classList.toggle('active', m === 'register');
        if (submitEl) submitEl.textContent = (m === 'login' ? '登录' : '注册并登录');
        setErr('');
      }
      function doSubmit() {
        var username = (userEl && userEl.value || '').trim();
        var password = (passEl && passEl.value || '');
        if (!username || !password) { setErr('请输入用户名和密码'); return; }
        if (mode === 'register' && self._lastUserCheck && self._lastUserCheck.name === username && self._lastUserCheck.available === false) {
          setErr('该用户名已被占用，请换一个'); return;
        }
        setErr('处理中…');
        var p = (mode === 'login')
          ? self.login(username, password)
          : self.register(username, password);
        Promise.resolve(p).then(function () {
          setErr('');
          if (passEl) passEl.value = '';
        }).catch(function (e) {
          setErr((e && e.message) || '操作失败');
        });
      }

      if (tabLogin) tabLogin.addEventListener('click', function () { setMode('login'); });
      if (tabReg) tabReg.addEventListener('click', function () { setMode('register'); });
      if (submitEl) submitEl.addEventListener('click', doSubmit);
      if (passEl) passEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSubmit(); });
      if (userEl) userEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSubmit(); });

      // 注册时实时查重用户名（边输入边检测）
      function checkUserAvail() {
        if (!hintEl) return;
        var u = (userEl && userEl.value || '').trim();
        self._lastUserCheck = null;
        if (u === '') { hintEl.textContent = ''; hintEl.className = 'auth-hint'; return; }
        hintEl.textContent = '检测中…'; hintEl.className = 'auth-hint pending';
        self.authCheck(u).then(function (r) {
          if (!r) return;
          self._lastUserCheck = { name: u, available: !!r.available };
          if (r.available) { hintEl.textContent = '✓ 用户名可用'; hintEl.className = 'auth-hint ok'; }
          else { hintEl.textContent = '✗ 该用户名已被占用'; hintEl.className = 'auth-hint bad'; }
        }).catch(function () { hintEl.textContent = ''; });
      }
      if (userEl) {
        userEl.addEventListener('input', function () {
          clearTimeout(self._userCheckT);
          self._userCheckT = setTimeout(checkUserAvail, 400);
        });
      }

      // WorkBuddy：先隐藏，等后端返回「凭据是否配好」再决定是否显示
      if (wbEl) {
        var wbAllowed = !(this.cfg && this.cfg.WB_LOGIN === false);
        wbEl.style.display = 'none';
        if (wbAllowed) {
          this.wbStatus().then(function (st) {
            var on = !!(st && st.enabled);
            wbEl.style.display = on ? 'block' : 'none';
            if (on) wbEl.title = '跳转 WorkBuddy 官方授权页登录';
            // 从授权页带错误跳回时，把原因显示在浮层里
            if (self._wbError) setErr('WorkBuddy 登录失败：' + self._wbError);
          });
        } else {
          this._wbError = '';
        }
        wbEl.addEventListener('click', function () {
          if (wbEl.style.display === 'none') return;
          setErr('正在跳转 WorkBuddy 授权页…');
          self.startWbLogin();
        });
      }

      if (logoutEl) {
        logoutEl.addEventListener('click', function () {
          self.logout();
          if (userEl) userEl.value = '';
          if (passEl) passEl.value = '';
          setErr('');
        });
      }
      if (skipEl) {
        skipEl.addEventListener('click', function () {
          // 记住"暂不登录"，下次刷新不再自动弹窗（右上角胶囊仍可随时登录）
          try { localStorage.setItem(KEY_SKIP, '1'); } catch (e) {}
          self.hideLogin();
        });
      }

      this._refreshLogoutBtn();
    }
  };

  // 暴露全局
  window.Cloud = Cloud;

  // 绑定登录 UI 与排行榜入口（DOM 就绪后）
  function bootCloudUI() {
    Cloud.bindAuth();
    Cloud.bindRank();
    Cloud.bindTeam();
    Cloud.bindRoom();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootCloudUI);
  } else {
    bootCloudUI();
  }
})();
