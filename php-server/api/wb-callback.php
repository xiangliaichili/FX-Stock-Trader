<?php
/**
 * WorkBuddy OAuth 回调入口（独立文件，地址干净，便于在开放平台登记）
 *
 * 登记到开放平台「OAuth 回调地址」的字符串应为：
 *     https://<你的域名>/api/wb-callback.php
 *
 * 本文件不经过 index.php 的 r= 路由，避免回调地址里带查询串导致
 * 与平台登记的字符串无法字节级匹配。
 */

ini_set('display_errors', '0');
error_reporting(E_ALL);

$CONFIG = require __DIR__ . '/config.php';
$GLOBALS['CONFIG'] = $CONFIG;

require_once __DIR__ . '/lib/util.php';
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/regions.php';
require_once __DIR__ . '/lib/auth.php';

// 回调是浏览器整页跳转，不走 CORS 预检
auth_workbuddy_callback();
