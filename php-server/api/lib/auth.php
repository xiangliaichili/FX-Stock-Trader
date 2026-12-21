<?php
/**
 * 鉴权处理器。与 Node 版 server/auth.js 等价。
 *   auth_register / auth_login / auth_workbuddy / auth_me
 * 均返回统一信封 {code,message,data}，成功时 data 含 {token,user} 或 {user}。
 */

/** 去掉密码哈希后再返回给前端。 */
function sanitize_user($u) {
    if (!$u) return null;
    unset($u['pass_hash']);
    if (!isset($u['region'])) $u['region'] = '';
    $u['region'] = (string)$u['region'];
    $u['regionName'] = fx_region_name($u['region']);
    return $u;
}

/** 签发 JWT（payload: {uid, username}）。 */
function issue_token($uid, $username) {
    $C = $GLOBALS['CONFIG'];
    $days = isset($C['jwt_expire_days']) ? (int)$C['jwt_expire_days'] : 30;
    $payload = [
        'uid'      => (int)$uid,
        'username' => $username,
        'iat'      => time(),
        'exp'      => time() + $days * 86400,
    ];
    return jwt_encode($payload, $C['jwt_secret']);
}

/** 注册。 */
function auth_register() {
    $C = $GLOBALS['CONFIG'];
    if (empty($C['allow_register'])) {
        fail(403, '当前服务已关闭公开注册');
    }
    $b = read_json_body();
    $username = isset($b['username']) ? trim($b['username']) : '';
    $password = isset($b['password']) ? (string)$b['password'] : '';
    if ($username === '' || $password === '') fail(400, '用户名与密码均不能为空');
    if (strlen($password) < 4) fail(400, '密码长度至少 4 位');
    if (FxDb::getUserByUsername($username)) fail(409, '该用户名已被占用');
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $user = FxDb::createUser($username, $hash, null);
    $token = issue_token($user['id'], $user['username']);
    ok(['token' => $token, 'user' => sanitize_user($user)]);
}

/** 实时查重：GET ?r=auth/check&username=xxx → {available:bool}。注册表单边输入边校验。 */
function auth_check() {
    $username = isset($_GET['username']) ? trim((string)$_GET['username']) : '';
    if ($username === '') ok(['available' => false, 'reason' => 'empty']);
    // 与注册一致的轻量规则：非空即可，重名则不可用
    $taken = FxDb::getUserByUsername($username) !== null;
    ok(['available' => !$taken, 'username' => $username]);
}

/** 登录。 */
function auth_login() {
    $b = read_json_body();
    $username = isset($b['username']) ? trim($b['username']) : '';
    $password = isset($b['password']) ? (string)$b['password'] : '';
    if ($username === '' || $password === '') fail(400, '用户名与密码均不能为空');
    $user = FxDb::getUserByUsername($username);
    if (!$user || !password_verify($password, $user['pass_hash'])) {
        fail(401, '用户名或密码错误');
    }
    $token = issue_token($user['id'], $user['username']);
    ok(['token' => $token, 'user' => sanitize_user($user)]);
}

/* =====================================================================
 * WorkBuddy 单点登录（OAuth 2.1 授权码流程）—— 与 Node 版 server/auth.js 等价
 *
 *   GET  ?r=auth/workbuddy/status    前端据此显示/隐藏按钮
 *   GET  ?r=auth/workbuddy/start     302 到 WorkBuddy 授权页
 *   GET  /api/wb-callback.php        授权回调（换 token → 取资料 → 发 ticket）
 *   POST ?r=auth/workbuddy/exchange  用一次性 ticket 换正式 JWT
 *   POST ?r=auth/workbuddy           兼容：直接拿 access_token 换账号
 * ===================================================================== */

/** 归一化 WorkBuddy 配置（端点缺省时用官方默认值）。 */
function wb_cfg() {
    $w = isset($GLOBALS['CONFIG']['workbuddy']) && is_array($GLOBALS['CONFIG']['workbuddy'])
        ? $GLOBALS['CONFIG']['workbuddy'] : [];
    $base = !empty($w['base']) ? rtrim($w['base'], '/') : 'https://www.workbuddy.cn';
    return [
        'authorize'     => !empty($w['authorize_url']) ? $w['authorize_url'] : ($base . '/openapi/v2/authorize'),
        'token'         => !empty($w['token_url']) ? $w['token_url'] : ($base . '/openapi/v2/token'),
        'userinfo'      => !empty($w['userinfo_url']) ? $w['userinfo_url'] : ($base . '/openapi/v2/user/profile'),
        'client_id'     => isset($w['client_id']) ? trim((string)$w['client_id']) : '',
        'client_secret' => isset($w['client_secret']) ? trim((string)$w['client_secret']) : '',
        'scope'         => !empty($w['scope']) ? $w['scope'] : 'user.profile.readable',
        'redirect_uri'  => isset($w['redirect_uri']) ? trim((string)$w['redirect_uri']) : '',
        'app_origin'    => isset($w['app_origin']) ? trim((string)$w['app_origin']) : '',
    ];
}

/** 凭据是否齐全（决定前端按钮是否出现）。 */
function wb_ready() {
    $c = wb_cfg();
    return $c['client_id'] !== '' && $c['client_secret'] !== '';
}

/** 回调地址：配置优先，否则按当前请求推导。 */
function wb_redirect_uri() {
    $c = wb_cfg();
    return $c['redirect_uri'] !== '' ? $c['redirect_uri'] : (request_origin() . '/api/wb-callback.php');
}

/** 回跳地址白名单：同源或 app_origin 中列出的源。 */
function wb_return_allowed($to) {
    if (!$to) return false;
    $p = parse_url($to);
    if (!$p || empty($p['host']) || empty($p['scheme'])) return false;
    if ($p['scheme'] !== 'http' && $p['scheme'] !== 'https') return false;
    $self = parse_url(request_origin());
    if (!empty($self['host']) && strcasecmp($p['host'], $self['host']) === 0) return true;
    $c = wb_cfg();
    foreach (array_filter(array_map('trim', explode(',', $c['app_origin']))) as $ori) {
        $q = parse_url($ori);
        if ($q && !empty($q['host']) && strcasecmp($q['host'], $p['host']) === 0) return true;
    }
    return false;
}

/** 依据 open_id 落库/复用本地账号，返回 [user, isNew]。 */
function wb_upsert_user($openId, $nickname = '') {
    $wbUid = (string)$openId;
    $user = FxDb::getUserByWbUid($wbUid);
    if ($user) return [$user, false];

    $base = 'wb_' . substr(preg_replace('/[^A-Za-z0-9]/', '', $wbUid), 0, 8);
    if ($base === 'wb_' || $base === '') $base = 'wb_' . bin2hex(random_bytes(4));
    $username = $base;
    $n = 1;
    while (FxDb::getUserByUsername($username)) {
        $n++;
        $username = ($n > 20) ? ($base . '_' . bin2hex(random_bytes(2))) : ($base . '_' . $n);
        if ($n > 20) break;
    }
    // WorkBuddy 登录不依赖密码，写入随机占位哈希
    $hash = password_hash(bin2hex(random_bytes(24)), PASSWORD_DEFAULT);
    $user = FxDb::createUser($username, $hash, $wbUid);
    return [$user, true];
}

/** 前端可查询的 WorkBuddy 登录状态。 */
function auth_workbuddy_status() {
    ok([
        'enabled'      => wb_ready(),
        'authorizeUrl' => wb_ready() ? wb_cfg()['authorize'] : '',
        'redirectUri'  => wb_ready() ? wb_redirect_uri() : '',
        'scope'        => wb_cfg()['scope'],
    ]);
}

/** 302 到 WorkBuddy 授权页（state 自带签名，无需服务端 session）。 */
function auth_workbuddy_start() {
    $C = $GLOBALS['CONFIG'];
    if (!wb_ready()) fail(501, '服务端未配置 WorkBuddy 应用凭据（client_id / client_secret）');

    $back = isset($_GET['redirect']) ? (string)$_GET['redirect'] : '';
    if (!wb_return_allowed($back)) $back = request_origin() . '/';

    $state = jwt_encode([
        't' => 'wb_state',
        'r' => $back,
        'n' => bin2hex(random_bytes(8)),
        'iat' => time(),
        'exp' => time() + 600,
    ], $C['jwt_secret']);

    $c = wb_cfg();
    $q = [
        'response_type' => 'code',
        'client_id'     => $c['client_id'],
        'redirect_uri'  => wb_redirect_uri(),
        'state'         => $state,
    ];
    // scope 留空表示"用应用授权的全部范围"，此时不带该参数
    if ($c['scope'] !== '') $q['scope'] = $c['scope'];
    $url = $c['authorize'] . (strpos($c['authorize'], '?') === false ? '?' : '&') . http_build_query($q);
    http_redirect($url);
}

/** 授权回调：code → access_token → 用户资料 → ticket → 跳回前端。 */
function auth_workbuddy_callback() {
    $C = $GLOBALS['CONFIG'];
    if (!wb_ready()) fail(501, '服务端未配置 WorkBuddy 应用凭据');

    $code  = isset($_GET['code']) ? (string)$_GET['code'] : '';
    $state = isset($_GET['state']) ? (string)$_GET['state'] : '';
    $error = isset($_GET['error']) ? (string)$_GET['error'] : '';
    $errDesc = isset($_GET['error_description']) ? (string)$_GET['error_description'] : '';

    // 先解 state 拿回跳地址；失败也要跳回前端并带错误码
    $back = '';
    $st = jwt_decode($state, $C['jwt_secret']);
    if ($st && isset($st['t']) && $st['t'] === 'wb_state' && wb_return_allowed($st['r'])) {
        $back = $st['r'];
    }
    if ($back === '') $back = request_origin() . '/';

    $bounce = function ($extra) use ($back) {
        $sep = (strpos($back, '?') === false) ? '?' : '&';
        http_redirect($back . $sep . http_build_query($extra));
    };

    if ($error !== '') $bounce(['wb_error' => $error, 'wb_error_desc' => $errDesc]);
    if ($code === '')  $bounce(['wb_error' => 'missing_code']);

    $c = wb_cfg();
    // 换令牌必须走 HTTPS：主机缺 curl 又没有 openssl 时给出可读的提示，而不是 "HTTP 0"
    if (!function_exists('curl_init') && !extension_loaded('openssl')) {
        $bounce(['wb_error' => 'no_https_support',
                 'wb_error_desc' => '服务器 PHP 未启用 curl / openssl 扩展，无法访问 WorkBuddy']);
    }
    $res = http_post_form($c['token'], [
        'grant_type'    => 'authorization_code',
        'code'          => $code,
        'redirect_uri'  => wb_redirect_uri(),
        'client_id'     => $c['client_id'],
        'client_secret' => $c['client_secret'],
    ]);
    if ($res['code'] < 200 || $res['code'] >= 300 || empty($res['json']['access_token'])) {
        $msg = '';
        if (!empty($res['json'])) {
            foreach (['error_description', 'error', 'message'] as $k) {
                if (!empty($res['json'][$k])) { $msg = $res['json'][$k]; break; }
            }
        }
        if ($msg === '') $msg = $res['code'] === 0 ? '无法连接 WorkBuddy（网络或 CA 证书问题）' : ('HTTP ' . $res['code']);
        $bounce(['wb_error' => 'token_failed', 'wb_error_desc' => $msg]);
    }

    $tk = $res['json'];
    $openId = isset($tk['open_id']) ? (string)$tk['open_id'] : '';
    $nickname = '';

    // 取昵称（失败不阻断：open_id 已足够建号）
    $profile = http_get_json($c['userinfo'], $tk['access_token']);
    if (is_array($profile)) {
        $p = isset($profile['data']) && is_array($profile['data']) ? $profile['data'] : $profile;
        if (!empty($p['nickname'])) $nickname = (string)$p['nickname'];
        elseif (!empty($p['name'])) $nickname = (string)$p['name'];
        if ($openId === '' && !empty($p['open_id'])) $openId = (string)$p['open_id'];
    }
    if ($openId === '') $bounce(['wb_error' => 'no_open_id']);

    list($user, $isNew) = wb_upsert_user($openId, $nickname);
    $ticket = jwt_encode([
        't'   => 'wb_ticket',
        'uid' => (int)$user['id'],
        'n'   => $isNew ? 1 : 0,
        'iat' => time(),
        'exp' => time() + 180,
    ], $C['jwt_secret']);
    $bounce(['wb_ticket' => $ticket]);
}

/** 用一次性 ticket 换正式 JWT。 */
function auth_workbuddy_exchange() {
    $C = $GLOBALS['CONFIG'];
    $b = read_json_body();
    $ticket = isset($b['ticket']) ? (string)$b['ticket'] : '';
    if ($ticket === '') fail(400, '缺少 ticket');
    $p = jwt_decode($ticket, $C['jwt_secret']);
    if (!$p || !isset($p['t']) || $p['t'] !== 'wb_ticket') fail(401, 'ticket 无效或已过期，请重新登录');
    $user = FxDb::getUserById((int)$p['uid']);
    if (!$user) fail(401, '用户不存在');
    ok([
        'token' => issue_token($user['id'], $user['username']),
        'user'  => sanitize_user($user),
        'isNew' => !empty($p['n']),
    ]);
}

/** 兼容接口：直接拿 WorkBuddy access_token 换本地账号。 */
function auth_workbuddy() {
    $C = $GLOBALS['CONFIG'];
    $b = read_json_body();
    $token = isset($b['token']) ? (string)$b['token'] : '';
    if ($token === '') fail(400, '缺少 WorkBuddy token');

    $c = wb_cfg();
    if ($c['userinfo'] === '') fail(501, '服务端未配置 WorkBuddy 用户端点（userinfo_url）');

    $profile = http_get_json($c['userinfo'], $token);
    if ($profile === null) fail(401, 'WorkBuddy 令牌校验失败');
    $p = isset($profile['data']) && is_array($profile['data']) ? $profile['data'] : $profile;

    $wbUid = '';
    foreach (['open_id', 'openid', 'sub', 'uid', 'wb_uid'] as $k) {
        if (!empty($p[$k])) { $wbUid = (string)$p[$k]; break; }
    }
    if ($wbUid === '') fail(400, 'WorkBuddy 返回的用户信息缺少 open_id');

    $nickname = '';
    foreach (['nickname', 'name', 'username'] as $k) {
        if (!empty($p[$k])) { $nickname = (string)$p[$k]; break; }
    }

    list($user, $isNew) = wb_upsert_user($wbUid, $nickname);
    ok([
        'token' => issue_token($user['id'], $user['username']),
        'user'  => sanitize_user($user),
        'isNew' => $isNew,
    ]);
}

/** 校验当前 JWT，返回用户信息。 */
function auth_me() {
    $uid = require_auth();
    $user = FxDb::getUserById($uid);
    if (!$user) fail(401, '用户不存在');
    ok(['user' => sanitize_user($user)]);
}

/**
 * 地区（用户自己加入 / 更换 / 退出）。
 *   GET  → 当前地区 + 全部可选地区
 *   POST → {region:'GD'} 设置；{region:''} 退出地区榜
 */
function auth_region() {
    $uid = require_auth();
    $method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';

    if ($method === 'POST' || $method === 'PUT') {
        $b = read_json_body();
        if (!array_key_exists('region', $b)) fail(400, '缺少 region 字段');
        $code = strtoupper(trim((string)$b['region']));
        if ($code !== '' && !fx_region_valid($code)) fail(400, '地区代码无效');
        FxDb::setRegion($uid, $code);
        ok([
            'region'     => $code,
            'regionName' => fx_region_name($code),
            'regions'    => fx_regions(),
        ]);
    }

    $user = FxDb::getUserById($uid);
    if (!$user) fail(401, '用户不存在');
    $code = isset($user['region']) ? (string)$user['region'] : '';
    ok([
        'region'     => $code,
        'regionName' => fx_region_name($code),
        'regions'    => fx_regions(),
    ]);
}
