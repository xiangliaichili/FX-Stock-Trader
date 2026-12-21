<?php
/**
 * 业务数据处理器。与 Node 版 server/data.js 等价。
 *   data_save / data_records / data_ledger / data_settings
 * 全部 require_auth 并按 uid 行级隔离。
 */

/** 进度快照：GET 取；PUT/POST 写（save=null 表示清空）。 */
function data_save() {
    $uid = require_auth();
    $method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
    if ($method === 'GET') {
        $r = FxDb::getSave($uid);
        if (!$r) ok(['save' => null, 'updatedAt' => null]);
        ok(['save' => $r['save'], 'updatedAt' => $r['updatedAt']]);
    } elseif ($method === 'PUT' || $method === 'POST') {
        $b = read_json_body();
        $has = array_key_exists('save', $b);
        $save = $has ? $b['save'] : null;
        if ($save === null) {
            // 显式清空
            $t = FxDb::upsertSave($uid, 'null', now_ms());
            ok(['ok' => true, 'updatedAt' => $t, 'cleared' => true]);
        }
        if (!is_array($save)) fail(400, 'save 字段必须是对象');
        $t = FxDb::upsertSave($uid, $save, now_ms());
        ok(['ok' => true, 'updatedAt' => $t]);
    } else {
        fail(405, 'method not allowed');
    }
}

/** 战绩档案：GET 取全部；POST 追加（按 ext_id 去重）。 */
function data_records() {
    $uid = require_auth();
    $method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
    if ($method === 'GET') {
        ok(['records' => FxDb::getRecords($uid)]);
    } elseif ($method === 'POST') {
        $b = read_json_body();
        $rows = isset($b['records']) ? $b['records'] : [];
        if (!is_array($rows)) fail(400, 'records 必须是数组');
        $count = FxDb::addRecords($uid, $rows);
        ok(['ok' => true, 'count' => $count]);
    } else {
        fail(405, 'method not allowed');
    }
}

/** 累计账本：GET 取全部；POST 追加（按 ext_id 去重）。 */
function data_ledger() {
    $uid = require_auth();
    $method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
    if ($method === 'GET') {
        ok(['ledger' => FxDb::getLedgers($uid)]);
    } elseif ($method === 'POST') {
        $b = read_json_body();
        $rows = isset($b['ledger']) ? $b['ledger'] : [];
        if (!is_array($rows)) fail(400, 'ledger 必须是数组');
        $count = FxDb::addLedgers($uid, $rows);
        ok(['ok' => true, 'count' => $count]);
    } else {
        fail(405, 'method not allowed');
    }
}

/** 设置：GET 取；PUT/POST 写。 */
function data_settings() {
    $uid = require_auth();
    $method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
    if ($method === 'GET') {
        $r = FxDb::getSettings($uid);
        if (!$r) ok(['settings' => null, 'updatedAt' => null]);
        ok(['settings' => $r['settings'], 'updatedAt' => $r['updatedAt']]);
    } elseif ($method === 'PUT' || $method === 'POST') {
        $b = read_json_body();
        if (!array_key_exists('settings', $b) || $b['settings'] === null) {
            fail(400, 'settings 不能为空');
        }
        $t = FxDb::upsertSettings($uid, $b['settings'], now_ms());
        ok(['ok' => true, 'updatedAt' => $t]);
    } else {
        fail(405, 'method not allowed');
    }
}

/**
 * 排行榜（公开可读）。
 *
 *   GET ?r=leaderboard&scope=all|region|team&region=GD&metric=roi|pnl|best&limit=50
 *
 * scope=region 且未传 region 时，登录用户自动用自己加入的地区。
 * scope=team 走战队榜（按全队成员战绩合计排名）。
 * 带 Bearer 时额外返回 me（我的排名，可能不在前 limit 内）。
 */
function data_leaderboard() {
    $scopeRaw = isset($_GET['scope']) ? (string)$_GET['scope'] : 'all';
    $scope = in_array($scopeRaw, ['region', 'team'], true) ? $scopeRaw : 'all';
    $region = isset($_GET['region']) ? strtoupper(trim((string)$_GET['region'])) : '';
    $metric = isset($_GET['metric']) ? (string)$_GET['metric'] : 'roi';
    if (!in_array($metric, ['roi', 'pnl', 'best'], true)) $metric = 'roi';

    $limit = isset($_GET['limit']) ? (int)$_GET['limit'] : 50;
    if ($limit < 1) $limit = 50;
    if ($limit > 100) $limit = 100;

    $meUid = optional_uid();
    $myRegion = '';
    if ($meUid > 0) {
        $u = FxDb::getUserById($meUid);
        if ($u && isset($u['region'])) $myRegion = (string)$u['region'];
    }

    // 未指定地区时用「我的地区」兜底
    if ($scope === 'region' && $region === '') $region = $myRegion;

    if ($scope === 'team') {
        $res = FxDb::teamLeaderboard($scope, $region, $metric, $limit, $meUid);
    } else {
        $res = FxDb::leaderboard($scope, $region, $metric, $limit, $meUid);
    }

    $out = [
        'scope'        => $scope,
        'region'       => $region,
        'regionName'   => fx_region_name($region),
        'metric'       => $metric,
        'limit'        => $limit,
        'total'        => $res['total'],
        'rows'         => $res['rows'],
        'me'           => $res['me'],
        'myRegion'     => $myRegion,
        'myRegionName' => fx_region_name($myRegion),
        'myTeamId'     => isset($res['myTeamId']) ? (int)$res['myTeamId'] : 0,
        'maxTeamSize'  => FxDb::teamMaxMembers(),
        'updatedAt'    => now_ms(),
    ];
    // 地区字典按需返回，避免每次拉榜都带 34 条冗余
    if (!empty($_GET['withRegions'])) $out['regions'] = fx_regions();
    ok($out);
}

/**
 * 公开：取某用户的逐局对战明细（排行榜点击查看）。
 *   GET ?r=records/detail&uid=<id>
 */
function data_user_records() {
    $uid = isset($_GET['uid']) ? (int)$_GET['uid'] : 0;
    if ($uid <= 0) fail(400, 'uid 无效');
    $u = FxDb::getUserById($uid);
    if (!$u) fail(404, '用户不存在');
    $rows = FxDb::userRecords($uid);
    ok(['uid' => $uid, 'username' => $u['username'], 'rows' => $rows, 'count' => count($rows)]);
}

/**
 * 公开：取某支战队的成员列表（排行榜点开任意战队详情时用，无需登录）。
 *   GET ?r=team/members&tid=<id>
 */
function data_team_members() {
    $tid = isset($_GET['tid']) ? (int)$_GET['tid'] : 0;
    if ($tid <= 0) fail(400, 'tid 无效');
    $team = FxDb::teamGetById($tid);
    if (!$team) fail(404, '战队不存在');
    $members = FxDb::teamMembers($tid);
    ok([
        'tid'      => $tid,
        'name'     => (string)$team['name'],
        'ownerUid' => (int)$team['owner_uid'],
        'members'  => array_map(function ($m) {
            return ['uid' => (int)$m['uid'], 'username' => $m['username'], 'role' => $m['role']];
        }, $members)
    ]);
}

/**
 * 公开：某日「排名第一」公示数据（用于进入网站时的弹幕）。
 *   GET ?r=champion&date=yesterday|today   （默认 yesterday）
 * 结果按日期缓存：首次请求时按「截至该日 23:59:59」的战绩算出 #1 并落库。
 */
function data_champion() {
    $date = isset($_GET['date']) ? strtolower(trim((string)$_GET['date'])) : 'yesterday';
    if ($date !== 'today' && $date !== 'yesterday') $date = 'yesterday';
    $now = now_ms();

    if ($date === 'today') {
        $endMs = $now;
        $dateStr = date('Y-m-d', (int)floor($now / 1000));
    } else {
        $endMs = (int)strtotime('today') * 1000 - 1;       // 昨日 23:59:59.999
        $dateStr = date('Y-m-d', strtotime('yesterday'));
    }

    $cached = FxDb::getChampion($dateStr);
    if ($cached) {
        ok(['date' => $dateStr, 'label' => $date, 'champion' => $cached, 'cached' => true]);
        return;
    }

    $row = FxDb::championAsOf('all', '', 'roi', $endMs);
    if (!$row) {
        ok(['date' => $dateStr, 'label' => $date, 'champion' => null]);
        return;
    }
    $rate = fx_rate($row['n'], $row['pnl'], $row['roi'], $row['best'], $row['winrate'], $row['lastAt'], $now);
    $champ = [
        'scope'   => 'all',
        'metric'  => 'roi',
        'uid'     => (int)$row['uid'],
        'name'    => $row['username'],
        'pnl'     => $row['pnl'],
        'roi'     => $row['roi'],
        'best'    => $row['best'],
        'winrate' => $row['winrate'],
        'n'       => $row['n'],
        'grade'   => $rate['grade'],
        'score'   => $rate['score'],
    ];
    FxDb::setChampion($dateStr, $champ);
    ok(['date' => $dateStr, 'label' => $date, 'champion' => $champ, 'cached' => false]);
}

/* ---------------- 战队操盘房（rooms） ---------------- */

/** 按资金模式计算每个成员被分配的初始资金。 */
function room_compute_allocations($mode, $total, $members, $custom) {
    $alloc = [];
    if ($mode === 'custom' && is_array($custom) && count($custom) > 0) {
        // 逐人分配：用各自填的金额
        foreach ($members as $m) {
            $muid = (int)$m['uid'];
            $v = isset($custom[$muid]) ? (float)$custom[$muid] : 0;
            if (!is_numeric($v)) $v = 0;
            $alloc[$muid] = $v > 0 ? round($v, 2) : 0;
        }
    } else if ($mode === 'pool') {
        // 一起用总金额：每人都拿到完整的总金额去操盘（共享同一资金池）
        foreach ($members as $m) {
            $alloc[(int)$m['uid']] = round($total, 2);
        }
    } else {
        // 平分：总额按人数均分
        $count = count($members);
        $per = $count > 0 ? round($total / $count, 2) : 0;
        foreach ($members as $m) {
            $alloc[(int)$m['uid']] = $per;
        }
    }
    return $alloc;
}

/** 组装房间视图：成员 + 实时净值心跳 + 团队合计。 */
function room_build_view($uid, $team, $room) {
    $tid = (int)$team['id'];
    $members = FxDb::teamMembers($tid);
    $alloc = $room ? json_decode($room['allocations'], true) : [];
    if (!is_array($alloc)) $alloc = [];
    $presence = $room ? FxDb::roomPresence((int)$room['id']) : [];
    $stats = FxDb::userStats();

    $outMembers = [];
    $teamEquity = 0;
    $teamCapital = 0;
    foreach ($members as $m) {
        $muid = (int)$m['uid'];
        $cap = isset($alloc[$muid]) ? (float)$alloc[$muid] : 0;
        $pres = isset($presence[$muid]) ? $presence[$muid] : null;
        $equity = $pres ? (float)$pres['equity'] : 0;
        $teamEquity += $equity;
        $teamCapital += $cap;
        $pnlPct = $cap > 0 ? ($equity - $cap) / $cap * 100 : 0;
        $st = isset($stats[$muid]) ? $stats[$muid] : null;
        $outMembers[] = [
            'uid'        => $muid,
            'username'   => $m['username'],
            'role'       => $m['role'],
            'cap'        => round($cap, 2),
            'equity'     => round($equity, 2),
            'online'     => $pres ? true : false,
            'pnlPct'     => round($pnlPct, 2),
            'updatedAt'  => $pres ? (int)$pres['updatedAt'] : 0,
            'n'          => $st ? $st['n'] : 0,
            'roi'        => $st ? $st['roi'] : 0,
        ];
    }
    // 团队总资金：pool 模式是「共享一整个资金池」，显示总额而非 总额×人数
    if ($room && (string)$room['mode'] === 'pool') {
        $teamCapital = round((float)$room['total'], 2);
    }
    return [
        'room' => $room ? [
            'id'         => (int)$room['id'],
            'teamId'     => $tid,
            'mode'       => (string)$room['mode'],
            'total'      => (float)$room['total'],
            'status'     => (string)$room['status'],
            'captainUid' => (int)$room['captain_uid'],
            'createdAt'  => (int)$room['created_at'],
        ] : null,
        'members'     => $outMembers,
        'teamEquity'  => round($teamEquity, 2),
        'teamCapital' => round($teamCapital, 2),
        'myCap'       => isset($alloc[$uid]) ? (float)$alloc[$uid] : 0,
        'myRole'      => (int)$team['owner_uid'] === $uid ? 'owner' : 'member',
        'teamName'    => (string)$team['name'],
    ];
}

/** 队长建房（每队仅一个）。 */
function data_team_room_create() {
    $uid = require_auth();
    $b = read_json_body();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入战队');
    if ((int)$team['owner_uid'] !== $uid) fail(403, '只有队长可以创建操盘房');
    if (FxDb::roomGetByTeam((int)$team['id'])) fail(409, '本战队已有一个操盘房，请先关闭或直接使用');

    $mode = isset($b['mode']) ? strtolower(trim((string)$b['mode'])) : 'split';
    if (!in_array($mode, ['split', 'pool', 'custom'], true)) $mode = 'split';
    $total = isset($b['total']) ? (float)$b['total'] : 0;
    if ($total <= 0) fail(400, '请设置大于 0 的总金额');
    if ($total > 1e12) fail(400, '金额过大');

    $members = FxDb::teamMembers((int)$team['id']);
    $alloc = room_compute_allocations($mode, $total, $members, isset($b['allocations']) ? $b['allocations'] : []);
    $room = FxDb::roomCreate((int)$team['id'], $uid, $mode, $total, $alloc, 'open');
    ok(room_build_view($uid, $team, $room));
}

/** 查看本战队的操盘房（含成员实时净值）。 */
function data_team_room_info() {
    $uid = require_auth();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) { ok(['room' => null, 'members' => [], 'teamName' => '']); return; }
    $room = FxDb::roomGetByTeam((int)$team['id']);
    if (!$room) {
        ok([
            'room'      => null,
            'members'   => [],
            'teamName'  => (string)$team['name'],
            'myRole'    => (int)$team['owner_uid'] === $uid ? 'owner' : 'member',
        ]);
        return;
    }
    ok(room_build_view($uid, $team, $room));
}

/** 队长调整资金模式 / 总额 / 自定义分配 / 开关房间。 */
function data_team_room_update() {
    $uid = require_auth();
    $b = read_json_body();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入战队');
    if ((int)$team['owner_uid'] !== $uid) fail(403, '只有队长可以调整操盘房');
    $room = FxDb::roomGetByTeam((int)$team['id']);
    if (!$room) fail(404, '操盘房不存在');

    $mode = isset($b['mode']) ? strtolower(trim((string)$b['mode'])) : $room['mode'];
    if (!in_array($mode, ['split', 'pool', 'custom'], true)) $mode = $room['mode'];
    $total = isset($b['total']) ? (float)$b['total'] : (float)$room['total'];
    if ($total <= 0) $total = (float)$room['total'];
    $status = isset($b['status']) ? strtolower(trim((string)$b['status'])) : $room['status'];
    if (!in_array($status, ['open', 'closed'], true)) $status = $room['status'];

    $members = FxDb::teamMembers((int)$team['id']);
    $custom = isset($b['allocations']) && is_array($b['allocations'])
        ? $b['allocations']
        : json_decode($room['allocations'], true);
    if (!is_array($custom)) $custom = [];
    $alloc = room_compute_allocations($mode, $total, $members, $custom);
    $room = FxDb::roomUpdate((int)$room['id'], $mode, $total, $alloc, $status);
    ok(room_build_view($uid, $team, $room));
}

/** 拉取聊天（?since=<id> 增量）。 */
function data_team_room_chat() {
    $uid = require_auth();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入战队');
    $room = FxDb::roomGetByTeam((int)$team['id']);
    if (!$room) fail(404, '操盘房不存在');
    $since = isset($_GET['since']) ? (int)$_GET['since'] : 0;
    ok(['messages' => FxDb::roomMessages((int)$room['id'], $since)]);
}

/** 发送聊天。 */
function data_team_room_chat_send() {
    $uid = require_auth();
    $b = read_json_body();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入战队');
    $room = FxDb::roomGetByTeam((int)$team['id']);
    if (!$room) fail(404, '操盘房不存在');
    $text = isset($b['text']) ? trim((string)$b['text']) : '';
    if ($text === '') fail(400, '消息不能为空');
    if (mb_strlen($text, 'UTF-8') > 500) $text = mb_substr($text, 0, 500, 'UTF-8');
    $u = FxDb::getUserById($uid);
    $msg = FxDb::roomMessageAdd((int)$room['id'], $uid, $u ? $u['username'] : '', $text);
    ok([
        'message' => [
            'id'        => (int)$msg['id'],
            'uid'       => (int)$msg['uid'],
            'username'  => (string)$msg['username'],
            'text'      => (string)$msg['text'],
            'createdAt' => (int)$msg['created_at'],
        ]
    ]);
}

/** 上报实时净值（游戏中每 2s 调用）。 */
function data_team_room_heartbeat() {
    $uid = require_auth();
    $b = read_json_body();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入战队');
    $room = FxDb::roomGetByTeam((int)$team['id']);
    if (!$room) fail(404, '操盘房不存在');
    $equity = isset($b['equity']) ? (float)$b['equity'] : 0;
    $capital = isset($b['capital']) ? (float)$b['capital'] : 0;
    FxDb::roomHeartbeat((int)$room['id'], $uid, $equity, $capital);
    ok(['ok' => true]);
}
