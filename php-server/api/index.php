<?php
/**
 * F/X PROTOCOL —— PHP 前端控制器（Front Controller）
 *
 * 路由来源（按优先级）：
 *   1) $_GET['r']（查询式，最稳妥，推荐）：  /api/index.php?r=auth/login
 *   2) $_SERVER['PATH_INFO']（路径式，需服务器支持）： /api/index.php/auth/login
 * 随后按路由分发到对应 handler，统一输出 JSON 与 CORS 头。
 *
 * 契约与 Node 版 server 完全一致，前端 app/cloud.js 只需把 API_BASE 指向本文件，
 * 会自动改用查询式寻址。
 */

// 生产环境不把 PHP 警告/通知直接吐给客户端（避免污染 JSON）
ini_set('display_errors', '0');
error_reporting(E_ALL);

$CONFIG = require __DIR__ . '/config.php';
$GLOBALS['CONFIG'] = $CONFIG;

require_once __DIR__ . '/lib/util.php';
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/regions.php';
require_once __DIR__ . '/lib/auth.php';
require_once __DIR__ . '/lib/teams.php';
require_once __DIR__ . '/lib/data.php';

// 统一 CORS（含 OPTIONS 预检直接 204 结束）
cors();

// 解析路由
$route = '';
if (isset($_GET['r']) && $_GET['r'] !== '') {
    $route = (string)$_GET['r'];
} elseif (!empty($_SERVER['PATH_INFO'])) {
    $route = (string)$_SERVER['PATH_INFO'];
}
$route = trim($route, '/');

try {
    switch ($route) {
        // 公开：配置
        case 'config':
            ok([
                'wbEnabled'     => wb_ready(),
                'allowRegister' => (bool)$CONFIG['allow_register'],
                'apiVersion'    => isset($CONFIG['app_version']) ? $CONFIG['app_version'] : '1.0.0',
            ]);
            break;

        // 鉴权
        case 'auth/register':           auth_register();           break;
        case 'auth/check':              auth_check();              break;   // 实时查重用户名
        case 'auth/login':              auth_login();              break;
        case 'auth/workbuddy':          auth_workbuddy();          break;
        case 'auth/workbuddy/status':   auth_workbuddy_status();   break;
        case 'auth/workbuddy/start':    auth_workbuddy_start();    break;
        case 'auth/workbuddy/exchange': auth_workbuddy_exchange(); break;
        case 'auth/me':                 auth_me();                 break;
        case 'auth/region':             auth_region();             break;

        // 业务数据
        case 'data/save':     data_save();     break;
        case 'data/records':  data_records();  break;
        case 'data/ledger':   data_ledger();   break;
        case 'data/settings': data_settings(); break;
        case 'records/detail': data_user_records(); break;   // 公开：某用户逐局明细
        case 'team/members':   data_team_members();  break;   // 公开：某战队成员（用于排行榜跨队详情）
        case 'champion':       data_champion();       break;   // 公开：某日排名第一公示

        // 排行榜（公开可读，带 Bearer 时附带我的排名）
        case 'leaderboard':   data_leaderboard(); break;

        // 战队操盘房（需登录）：队长建房 -> 成员加入一起操盘 + 实时聊天
        case 'team/room/create':      data_team_room_create();      break;
        case 'team/room/info':       data_team_room_info();       break;
        case 'team/room/update':     data_team_room_update();     break;
        case 'team/room/chat':       data_team_room_chat();       break;
        case 'team/room/chat/send':  data_team_room_chat_send();  break;
        case 'team/room/heartbeat':  data_team_room_heartbeat();  break;

        // 战队（需登录）：一人一队、最多 10 人
        case 'team':              team_dispatch('');          break;
        case 'team/join':         team_dispatch('join');      break;
        case 'team/leave':        team_dispatch('leave');     break;
        case 'team/kick':         team_dispatch('kick');      break;
        case 'team/rename':       team_dispatch('rename');    break;
        case 'team/transfer':     team_dispatch('transfer');  break;
        case 'team/disband':      team_dispatch('disband');   break;

        default:
            fail(404, 'not found');
    }
} catch (Throwable $e) {
    // 数据库不可写 / PDO 异常等，统一转成 JSON 500，避免暴露 HTML 报错
    fail(500, 'internal error: ' . $e->getMessage());
}
