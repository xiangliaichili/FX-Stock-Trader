<?php
/**
 * F/X PROTOCOL —— 测试数据清理脚本（一次性）。
 *
 * 用法（宝塔面板 → 文件管理）：
 *   1. 把本文件上传到站点 api/ 目录（如 /api/cleanup_tmp.php）。
 *   2. 浏览器直接访问 https://你的域名/api/cleanup_tmp.php 。
 *   3. 脚本执行后会【自动删除自身】，无需手动清理。
 *
 * 作用：删除所有 username 以 tm% 或 dbg% 开头的测试账号，
 *       以及它们对应的 records / team_members / teams（按名称或归属人匹配）。
 *       真实用户（如 quweixin）不受影响。
 *
 * ⚠️ 仅用于开发/联调后清理，生产慎用。脚本执行前请确认前缀不会误伤真实数据。
 */
$cfg = require __DIR__ . '/config.php';
header('Content-Type: text/plain; charset=utf-8');
function out($s) { echo $s . "\n"; }
try {
    $pdo = new PDO('sqlite:' . $cfg['db']['sqlite_path']);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pat = ['tm%', 'dbg%'];
    $st = $pdo->prepare("DELETE FROM records WHERE user_id IN (SELECT id FROM users WHERE username LIKE ? OR username LIKE ?)");
    $st->execute($pat); out("records deleted: " . $st->rowCount());
    $st = $pdo->prepare("DELETE FROM team_members WHERE user_id IN (SELECT id FROM users WHERE username LIKE ? OR username LIKE ?)");
    $st->execute($pat); out("team_members(user) deleted: " . $st->rowCount());
    $st = $pdo->prepare("DELETE FROM teams WHERE name LIKE ? OR name LIKE ? OR owner_uid IN (SELECT id FROM users WHERE username LIKE ? OR username LIKE ?)");
    $st->execute([$pat[0], $pat[1], $pat[0], $pat[1]]); out("teams deleted: " . $st->rowCount());
    $st = $pdo->prepare("DELETE FROM team_members WHERE team_id NOT IN (SELECT id FROM teams)");
    $st->execute(); out("team_members(orphan) deleted: " . $st->rowCount());
    $st = $pdo->prepare("DELETE FROM users WHERE username LIKE ? OR username LIKE ?");
    $st->execute($pat); out("users deleted: " . $st->rowCount());
    $c = $pdo->query("SELECT COUNT(*) FROM users WHERE username LIKE 'tm%' OR username LIKE 'dbg%'")->fetchColumn();
    out("remaining test users: " . $c);
    out("CLEANUP_OK");
} catch (Throwable $e) {
    out("CLEANUP_ERR: " . $e->getMessage());
}
@unlink(__FILE__);
