<?php
/**
 * 战队（team）处理器。与 Node 版 server/teams.js 等价。
 *
 * 规则：
 *   - 一人同一时间只能加入 1 支战队；每支战队最多 10 人（FIXED，前后端口径一致）
 *   - 创建者自动成为队长（role=owner），6 位免混淆邀请码，可分享邀请链接
 *   - 队长可改名 / 踢人 / 转让队长 / 解散；成员可随时退出
 *   - 战队榜按「全体成员战绩合计」排名，地区归属动态取队长所在省份
 *
 * 路由：
 *   GET  ?r=team            我的战队（含成员与战绩汇总；未加入返回 team=null）
 *   POST ?r=team            创建 {name}
 *   POST ?r=team/join       加入 {code}
 *   POST ?r=team/leave      退出
 *   POST ?r=team/kick       踢人 {uid}
 *   POST ?r=team/rename     改名 {name}
 *   POST ?r=team/transfer   转让队长 {uid}
 *   POST ?r=team/disband    解散
 */

/** 战队名长度（按字符数，中文算 1 个）。 */
function fx_str_len($s) {
    if (function_exists('mb_strlen')) return (int)mb_strlen($s, 'UTF-8');
    return (int)preg_match_all('/./u', $s, $m);
}

/** 校验战队名：2–16 个字符，禁止控制字符与 HTML/JSON 敏感符号。 */
function fx_team_name_err($name) {
    if ($name === '') return '战队名不能为空';
    $len = fx_str_len($name);
    if ($len < 2) return '战队名至少 2 个字符';
    if ($len > 16) return '战队名最多 16 个字符';
    if (preg_match('/[\x00-\x1f\x7f<>&"\'\\\\]/u', $name)) return '战队名包含不允许的字符';
    return '';
}

/** 生成 6 位邀请码（去掉易混淆的 I/O/0/1）。 */
function fx_team_new_code() {
    $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $max = strlen($alphabet) - 1;
    for ($attempt = 0; $attempt < 12; $attempt++) {
        $code = '';
        for ($i = 0; $i < 6; $i++) {
            $code .= $alphabet[random_int(0, $max)];
        }
        if (!FxDb::teamGetByCode($code)) return $code;
    }
    // 极端情况下用时间戳兜底，保证唯一性优先于可读性
    return strtoupper(substr(base64_encode(pack('N', time())), 0, 3)) . (string)random_int(100, 999);
}

/** 清空缓冲，返回我的战队完整视图。 */
function team_payload($uid) {
    $maxMembers = FxDb::teamMaxMembers();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) {
        ok(['team' => null, 'maxMembers' => $maxMembers]);
    }

    $tid = (int)$team['id'];
    $members = FxDb::teamMembers($tid);
    $stats = FxDb::userStats();

    // 战队汇总 & 名次：直接复用战队榜聚合，保证与榜单数字一致
    $lb = FxDb::teamLeaderboard('all', '', 'roi', 10000, $uid);
    $teamStats = null;
    $teamRank = 0;
    foreach ($lb['rows'] as $row) {
        if ((int)$row['tid'] === $tid) {
            $teamStats = $row;
            $teamRank = (int)$row['rank'];
            break;
        }
    }
    if (!$teamStats && $lb['me'] && (int)$lb['me']['tid'] === $tid) {
        $teamStats = $lb['me'];
        $teamRank = (int)$lb['me']['rank'];
    }

    $ownerName = '';
    $myRole = 'member';
    $outMembers = [];
    foreach ($members as $m) {
        $st = isset($stats[$m['uid']]) ? $stats[$m['uid']] : null;
        if ($m['role'] === 'owner') $ownerName = $m['username'];
        if ((int)$m['uid'] === (int)$uid) $myRole = $m['role'];
        $outMembers[] = [
            'uid'        => $m['uid'],
            'username'   => $m['username'],
            'role'       => $m['role'],
            'region'     => $m['region'],
            'regionName' => fx_region_name($m['region']),
            'joinedAt'   => $m['joinedAt'],
            'n'          => $st ? $st['n'] : 0,
            'pnl'        => $st ? $st['pnl'] : 0,
            'roi'        => $st ? $st['roi'] : 0,
            'best'       => $st ? $st['best'] : 0,
            'winrate'    => $st ? $st['winrate'] : 0,
        ];
    }

    $region = '';
    $owner = null;
    foreach ($members as $m) {
        if ((int)$m['uid'] === (int)$team['owner_uid']) { $owner = $m; break; }
    }
    if ($owner) $region = fx_region_name($owner['region']);

    ok([
        'team' => [
            'id'         => $tid,
            'name'       => (string)$team['name'],
            'code'       => (string)$team['invite_code'],
            'ownerUid'   => (int)$team['owner_uid'],
            'ownerName'  => $ownerName,
            'createdAt'  => (int)$team['created_at'],
            'memberCount'=> count($outMembers),
            'maxMembers' => $maxMembers,
            'myRole'     => $myRole,
            'region'     => $owner ? (string)$owner['region'] : '',
            'regionName' => $region,
            'rank'       => $teamRank,
            'stats'      => $teamStats ? [
                'n'       => (int)$teamStats['n'],
                'pnl'     => (float)$teamStats['pnl'],
                'roi'     => (float)$teamStats['roi'],
                'best'    => (float)$teamStats['best'],
                'winrate' => (int)$teamStats['winrate'],
            ] : ['n' => 0, 'pnl' => 0, 'roi' => 0, 'best' => 0, 'winrate' => 0],
        ],
        'members'    => $outMembers,
        'maxMembers' => $maxMembers,
        'inviteUrl'  => request_origin() . '/?team=' . rawurlencode((string)$team['invite_code']),
    ]);
}

/** 创建战队。 */
function team_create() {
    $uid = require_auth();
    $b = read_json_body();
    $name = isset($b['name']) ? trim((string)$b['name']) : '';

    $err = fx_team_name_err($name);
    if ($err !== '') fail(400, $err);
    if (FxDb::teamGetByUser($uid)) fail(409, '你已经在一支战队里了，请先退出');
    if (FxDb::teamGetByName($name)) fail(409, '这个战队名已经被占用了，换一个');

    $team = FxDb::teamCreate($name, fx_team_new_code(), $uid);
    if (!$team) fail(500, '创建战队失败');
    team_payload($uid);
}

/** 用邀请码加入战队。 */
function team_join() {
    $uid = require_auth();
    $b = read_json_body();
    $code = strtoupper(trim(isset($b['code']) ? (string)$b['code'] : ''));
    if ($code === '') fail(400, '请输入邀请码');

    if (FxDb::teamGetByUser($uid)) fail(409, '你已经在一支战队里了，请先退出');
    $team = FxDb::teamGetByCode($code);
    if (!$team) fail(404, '邀请码无效，请向队长确认');

    $count = FxDb::teamCountMembers((int)$team['id']);
    if ($count >= FxDb::teamMaxMembers()) {
        fail(409, '这支战队已满 ' . FxDb::teamMaxMembers() . ' 人');
    }
    FxDb::teamAddMember((int)$team['id'], $uid, 'member');
    team_payload($uid);
}

/** 退出战队。队长在还有其他成员时必须先转让或解散。 */
function team_leave() {
    $uid = require_auth();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入任何战队');
    $tid = (int)$team['id'];

    if ((int)$team['owner_uid'] === (int)$uid) {
        if (FxDb::teamCountMembers($tid) > 1) {
            fail(409, '你是队长，请先把队长转让给队友，或直接解散战队');
        }
        FxDb::teamDelete($tid);
        ok(['team' => null, 'disbanded' => true, 'maxMembers' => FxDb::teamMaxMembers()]);
    }
    FxDb::teamRemoveMember($tid, $uid);
    ok(['team' => null, 'maxMembers' => FxDb::teamMaxMembers()]);
}

/** 队长踢人。 */
function team_kick() {
    $uid = require_auth();
    $b = read_json_body();
    $target = isset($b['uid']) ? (int)$b['uid'] : 0;
    if ($target <= 0) fail(400, '缺少成员 uid');
    if ($target === (int)$uid) fail(400, '不能把自己踢出战队，请用「退出战队」');

    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入任何战队');
    if ((int)$team['owner_uid'] !== (int)$uid) fail(403, '只有队长可以踢人');
    if (!FxDb::teamRemoveMember((int)$team['id'], $target)) fail(404, '该成员不在这支战队里');
    team_payload($uid);
}

/** 队长改名。 */
function team_rename() {
    $uid = require_auth();
    $b = read_json_body();
    $name = isset($b['name']) ? trim((string)$b['name']) : '';
    $err = fx_team_name_err($name);
    if ($err !== '') fail(400, $err);

    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入任何战队');
    if ((int)$team['owner_uid'] !== (int)$uid) fail(403, '只有队长可以改名');
    if ((string)$team['name'] === $name) team_payload($uid);

    $other = FxDb::teamGetByName($name);
    if ($other && (int)$other['id'] !== (int)$team['id']) fail(409, '这个战队名已经被占用了');
    FxDb::teamRename((int)$team['id'], $name);
    team_payload($uid);
}

/** 转让队长。 */
function team_transfer() {
    $uid = require_auth();
    $b = read_json_body();
    $target = isset($b['uid']) ? (int)$b['uid'] : 0;
    if ($target <= 0) fail(400, '缺少成员 uid');
    if ($target === (int)$uid) fail(400, '你已经是队长了');

    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入任何战队');
    if ((int)$team['owner_uid'] !== (int)$uid) fail(403, '只有队长可以转让');

    $found = false;
    foreach (FxDb::teamMembers((int)$team['id']) as $m) {
        if ((int)$m['uid'] === $target) { $found = true; break; }
    }
    if (!$found) fail(404, '该成员不在这支战队里');

    FxDb::teamSetOwner((int)$team['id'], $target);
    team_payload($uid);
}

/** 解散战队（队长）。 */
function team_disband() {
    $uid = require_auth();
    $team = FxDb::teamGetByUser($uid);
    if (!$team) fail(404, '你还没有加入任何战队');
    if ((int)$team['owner_uid'] !== (int)$uid) fail(403, '只有队长可以解散战队');
    FxDb::teamDelete((int)$team['id']);
    ok(['team' => null, 'disbanded' => true, 'maxMembers' => FxDb::teamMaxMembers()]);
}

/** 路由分发：GET 看我的战队，POST 按 ?r=team/<action> 走具体动作。 */
function team_dispatch($action = '') {
    $method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
    if ($action === '') {
        $uid = require_auth();
        if ($method === 'GET') team_payload($uid);
        if ($method === 'POST' || $method === 'PUT') team_create();
        fail(405, 'method not allowed');
    }
    if ($method !== 'POST' && $method !== 'PUT') fail(405, 'method not allowed');
    switch ($action) {
        case 'join':     team_join();     break;
        case 'leave':    team_leave();    break;
        case 'kick':     team_kick();     break;
        case 'rename':   team_rename();   break;
        case 'transfer': team_transfer(); break;
        case 'disband':  team_disband();  break;
        default:         fail(404, 'not found');
    }
}
