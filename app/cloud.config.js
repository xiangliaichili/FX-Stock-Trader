// ★ 用户只需修改这一处：云端服务地址。留空 '' 则完全走本地（无云端）。
// 同源部署（server 托管前端）留空；独立前端填完整地址如 'https://fx-cloud.example.com/api'
// PHP 虚拟主机（宝塔共享主机等，无 Node 常驻进程）：填 API_BASE: 'https://你的域名/api/index.php'
//   —— 该模式会自动改用查询式寻址（api/index.php?r=auth/login），无需额外配置。
//
// 关于 WorkBuddy 登录：三个端点（authorize / token / userinfo）已内置官方默认值，
// 不在这里配。只有 client_id / client_secret 需要填，且必须填在服务端
// （Node: server/.env；PHP: php-server/api/config.php），绝不要写进这个前端文件。
// 服务端一旦配好，前端按钮会自动出现；没配则自动隐藏。
window.CLOUD_CONFIG = {
  API_BASE: '',     // ← 填这里（Node：后端 /api 前缀；PHP：.../api/index.php）
  WB_LOGIN: true    // 是否允许显示 WorkBuddy 登录入口（最终以后端状态为准）
};
