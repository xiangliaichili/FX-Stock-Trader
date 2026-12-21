<?php
/**
 * 通用工具：统一响应信封、CORS、JSON 读取、Base64URL、手工 HS256 JWT、鉴权。
 * 与 Node 版 server/utils.js + middleware.js 等价。
 */

/** 毫秒时间戳（与 Node 版 Date.now() 对齐）。 */
function now_ms() {
    return (int) round(microtime(true) * 1000);
}

/**
 * 综合评分 → 段位等级（SSS / SS / S / A / B / C / D / E）。
 * 维度权重：盈亏额(pnl) 45% · 表现(roi/胜率/最佳单局) 35% · 时间(局数/活跃度) 20%。
 *   - 时间维含「经验（完成局数）」与「活跃度（距最近一次对战的天数）」。
 *   - 表现维含「累计收益率、胜率、最佳单局收益率」。
 * 返回 ['score'=>0~100, 'grade'=>'SSS'...]；不足 1 局返回空段位。
 */
function fx_rate($n, $pnl, $roi, $best, $winrate, $lastAt, $nowMs) {
    if (!is_numeric($n) || (int)$n < 1) return ['score' => 0, 'grade' => ''];
    $n = (int)$n;
    $pnl = (float)$pnl; $roi = (float)$roi; $best = (float)$best; $winrate = (float)$winrate;
    $lastAt = (int)$lastAt; $nowMs = (int)$nowMs;

    // 盈亏额：tanh 平滑映射到 ~[0,100]，pnl=0 取中值 50
    $pnlScore = 50 + 25 * tanh($pnl / 2000);

    // 表现：收益率 / 胜率 / 最佳单局
    $roiScore  = 50 + 25 * tanh($roi / 30);
    $winScore  = max(0.0, min(100.0, $winrate));
    $bestScore = 50 + 25 * tanh($best / 20);
    $perfScore = 0.4 * $roiScore + 0.4 * $winScore + 0.2 * $bestScore;

    // 时间：经验（局数）+ 活跃度（最近一次对战距今）
    $nScore = min(100.0, 20 + $n * 6);
    $days = ($nowMs > 0 && $lastAt > 0) ? ($nowMs - $lastAt) / 86400000 : 9999;
    if ($days <= 7)       $active = 100;
    elseif ($days <= 30)  $active = 70;
    elseif ($days <= 90)  $active = 45;
    else                  $active = 18;
    $timeScore = 0.6 * $nScore + 0.4 * $active;

    $score = 0.45 * $pnlScore + 0.35 * $perfScore + 0.20 * $timeScore;
    $score = max(0.0, min(100.0, $score));

    if ($score >= 87)      $grade = 'SSS';
    elseif ($score >= 77)  $grade = 'SS';
    elseif ($score >= 67)  $grade = 'S';
    elseif ($score >= 57)  $grade = 'A';
    elseif ($score >= 47)  $grade = 'B';
    elseif ($score >= 37)  $grade = 'C';
    elseif ($score >= 27)  $grade = 'D';
    else                   $grade = 'E';

    return ['score' => round($score, 1), 'grade' => $grade];
}

/** 成功响应：{ code, message, data }，HTTP 状态与 code 一致（code=0 → 200）。 */
function ok($data = null, $code = 0, $message = '') {
    $http = ($code !== 0) ? $code : 200;
    http_response_code($http);
    if (!headers_sent()) header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['code' => $code, 'message' => $message, 'data' => $data], JSON_UNESCAPED_UNICODE);
    exit;
}

/** 失败响应：{ code, message, data }，HTTP 状态 = status。 */
function fail($status, $message, $data = null) {
    http_response_code($status);
    if (!headers_sent()) header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['code' => $status, 'message' => $message, 'data' => $data], JSON_UNESCAPED_UNICODE);
    exit;
}

/** 读取请求体并解析为关联数组（兼容 JSON 体）。 */
function read_json_body() {
    $raw = file_get_contents('php://input');
    if ($raw === false || $raw === '') return [];
    $d = json_decode($raw, true);
    return is_array($d) ? $d : [];
}

/** 输出 CORS 头；处理 OPTIONS 预检（204 直接结束）。 */
function cors() {
    $origin = isset($GLOBALS['CONFIG']['cors_origin']) ? $GLOBALS['CONFIG']['cors_origin'] : '*';
    if ($origin === '*') {
        header('Access-Control-Allow-Origin: *');
    } else {
        $list = array_values(array_filter(array_map('trim', explode(',', $origin))));
        $req = isset($_SERVER['HTTP_ORIGIN']) ? $_SERVER['HTTP_ORIGIN'] : '';
        if ($req !== '' && in_array($req, $list, true)) {
            header('Access-Control-Allow-Origin: ' . $req);
            header('Vary: Origin');
        } elseif (!empty($list)) {
            header('Access-Control-Allow-Origin: ' . $list[0]);
        }
    }
    header('Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, Authorization');
    header('Access-Control-Max-Age: 86400');
    if (isset($_SERVER['REQUEST_METHOD']) && $_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
        http_response_code(204);
        exit;
    }
}

/** URL 安全的 Base64 编码（无填充、+- 换成 -_）。 */
function b64url_encode($data) {
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

/** URL 安全的 Base64 解码。 */
function b64url_decode($data) {
    $pad = strlen($data) % 4;
    if ($pad) $data .= str_repeat('=', 4 - $pad);
    return base64_decode(strtr($data, '-_', '+/'));
}

/** 手工实现 HS256 JWT 编码。 */
function jwt_encode($payload, $secret) {
    $header = ['alg' => 'HS256', 'typ' => 'JWT'];
    $h = b64url_encode(json_encode($header));
    $p = b64url_encode(json_encode($payload, JSON_UNESCAPED_UNICODE));
    $sig = b64url_encode(hash_hmac('sha256', $h . '.' . $p, $secret, true));
    return $h . '.' . $p . '.' . $sig;
}

/** 手工实现 HS256 JWT 解码 + 校验签名与过期；失败返回 null。 */
function jwt_decode($token, $secret) {
    $parts = explode('.', $token);
    if (count($parts) !== 3) return null;
    list($h, $p, $s) = $parts;
    $expected = b64url_encode(hash_hmac('sha256', $h . '.' . $p, $secret, true));
    if (!hash_equals($expected, $s)) return null;
    $payload = json_decode(b64url_decode($p), true);
    if (!is_array($payload)) return null;
    if (isset($payload['exp']) && (int)$payload['exp'] < time()) return null;
    return $payload;
}

/**
 * 以 POST + form-urlencoded 请求并解析 JSON（用于 OAuth 换令牌）。
 * 返回 ['code' => HTTP 状态, 'json' => 数组|null, 'raw' => 原始响应]。
 */
function http_post_form($url, $fields, $timeout = 15) {
    $body = http_build_query($fields);
    $headers = "Content-Type: application/x-www-form-urlencoded\r\nAccept: application/json\r\n";
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_HTTPHEADER     => ['Content-Type: application/x-www-form-urlencoded', 'Accept: application/json'],
            CURLOPT_TIMEOUT        => $timeout,
        ]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($resp === false) return ['code' => 0, 'json' => null, 'raw' => ''];
        $d = json_decode($resp, true);
        return ['code' => $code, 'json' => is_array($d) ? $d : null, 'raw' => (string)$resp];
    }
    $ctx = stream_context_create([
        'http' => ['method' => 'POST', 'header' => $headers, 'content' => $body,
                   'timeout' => $timeout, 'ignore_errors' => true],
    ]);
    $resp = @file_get_contents($url, false, $ctx);
    if ($resp === false) return ['code' => 0, 'json' => null, 'raw' => ''];
    $code = 0;
    if (isset($http_response_header) && is_array($http_response_header)) {
        foreach ($http_response_header as $h) {
            if (preg_match('#^HTTP/\S+\s+(\d+)#', $h, $m)) $code = (int)$m[1];
        }
    }
    $d = json_decode($resp, true);
    return ['code' => $code, 'json' => is_array($d) ? $d : null, 'raw' => (string)$resp];
}

/** 当前请求对外可达的源（兼容反向代理）。 */
function request_origin() {
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && stripos($_SERVER['HTTP_X_FORWARDED_PROTO'], 'https') !== false)
        || (isset($_SERVER['SERVER_PORT']) && (int)$_SERVER['SERVER_PORT'] === 443);
    $host = isset($_SERVER['HTTP_X_FORWARDED_HOST']) ? $_SERVER['HTTP_X_FORWARDED_HOST'] : (isset($_SERVER['HTTP_HOST']) ? $_SERVER['HTTP_HOST'] : 'localhost');
    $host = trim(explode(',', $host)[0]);
    return ($https ? 'https' : 'http') . '://' . $host;
}

/** 302 跳转并结束请求。 */
function http_redirect($url) {
    if (!headers_sent()) {
        header('Location: ' . $url, true, 302);
    }
    exit;
}

function bearer_token() {
    $hdr = '';
    if (!empty($_SERVER['HTTP_AUTHORIZATION'])) {
        $hdr = $_SERVER['HTTP_AUTHORIZATION'];
    } elseif (!empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
        $hdr = $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
    } elseif (function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) {
            if (strtolower($k) === 'authorization') { $hdr = $v; break; }
        }
    }
    if (preg_match('/^Bearer\s+(.+)$/i', $hdr, $m)) return $m[1];
    return '';
}

/** 鉴权：校验 Bearer JWT，成功返回 uid，失败 401（直接结束）。 */
function require_auth() {
    $tok = bearer_token();
    if ($tok === '') fail(401, 'invalid token');
    $payload = jwt_decode($tok, $GLOBALS['CONFIG']['jwt_secret']);
    if (!$payload || !isset($payload['uid'])) fail(401, 'invalid token');
    return $payload['uid'];
}

/**
 * 可选鉴权：带有效 Bearer 时返回 uid，否则返回 0（不中断请求）。
 * 用于「公开可看、登录后额外返回我的排名」这类接口。
 */
function optional_uid() {
    $tok = bearer_token();
    if ($tok === '') return 0;
    $payload = jwt_decode($tok, $GLOBALS['CONFIG']['jwt_secret']);
    if (!$payload || !isset($payload['uid'])) return 0;
    return (int)$payload['uid'];
}

/**
 * 以 GET + Bearer 拉取 JSON（用于 WorkBuddy 用户信息校验）。
 * 优先 curl，其次 file_get_contents。返回关联数组或 null。
 */
function http_get_json($url, $bearer) {
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $bearer, 'Accept: application/json'],
            CURLOPT_TIMEOUT => 10,
        ]);
        $resp = curl_exec($ch);
        $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($resp === false || $code < 200 || $code >= 300) return null;
        $d = json_decode($resp, true);
        return is_array($d) ? $d : null;
    }
    $headers = "Authorization: Bearer " . $bearer . "\r\nAccept: application/json\r\n";
    $ctx = stream_context_create([
        'http' => ['method' => 'GET', 'header' => $headers, 'timeout' => 10, 'ignore_errors' => true],
    ]);
    $resp = @file_get_contents($url, false, $ctx);
    if ($resp === false) return null;
    if (isset($http_response_header) && is_array($http_response_header)) {
        $okCode = false;
        foreach ($http_response_header as $h) {
            if (preg_match('#^HTTP/\S+\s+(\d+)#', $h, $m)) {
                $okCode = ((int)$m[1] >= 200 && (int)$m[1] < 300);
            }
        }
        if (!$okCode) return null;
    }
    $d = json_decode($resp, true);
    return is_array($d) ? $d : null;
}
