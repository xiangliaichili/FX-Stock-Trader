<?php
/**
 * F/X PROTOCOL —— PHP 后端配置
 * 与 Node 版 server/config.js 等价，适配「只有 PHP/静态」的宝塔共享主机。
 *
 * ★ 上线前必改：jwt_secret。请填一段随机 32 字节十六进制串（勿用默认值）。
 *   生成方式（本机任意终端）：php -r "echo bin2hex(random_bytes(32));"
 */

return [
    // ★ JWT 签名密钥（必改）。默认占位值仅用于本地试跑，生产务必替换。
    'jwt_secret' => 'CHANGE_ME_RANDOM_32_HEX',
    'jwt_expire_days' => 30,

    // 是否开放公开注册。生产环境建议 false（改用 WorkBuddy 或手动建号）。
    'allow_register' => true,

    // 数据库：默认 SQLite（零配置，适合共享主机）。也可改用 MySQL：
    //   'db' => [
    //     'driver'   => 'mysql',
    //     'host'     => '127.0.0.1',
    //     'port'     => 3306,
    //     'database' => 'fx',
    //     'username' => 'root',
    //     'password' => '',
    //     'charset'  => 'utf8mb4',
    //   ],
    'db' => [
        'driver' => 'sqlite',
        // 用「点文件 + 随机名」存放：nginx 默认屏蔽点文件且目录列表 403，避免数据库被直链下载。
        // 部署时建议把 .fxdata.db 改成 .fxdata_<随机串>.db。
        'sqlite_path' => __DIR__ . '/data/.fxdata.db',
    ],

    // ------------------------------------------------------------------
    // WorkBuddy 单点登录（OAuth 2.1 授权码流程）
    //
    // 三个端点已内置为官方默认值，正常不用改：
    //   授权页   GET  https://www.workbuddy.cn/openapi/v2/authorize
    //   换令牌   POST https://www.workbuddy.cn/openapi/v2/token
    //   用户资料 GET  https://www.workbuddy.cn/openapi/v2/user/profile
    //
    // ★ 需要填的只有 client_id / client_secret —— 在 https://open.workbuddy.cn
    //   创建第三方应用后获得（Secret 只显示一次，请立即保存）。
    //   两者都非空才会开启 WorkBuddy 登录按钮；缺一个就自动隐藏。
    // ------------------------------------------------------------------
    'workbuddy' => [
        'base'          => getenv('WORKBUDDY_BASE') ?: 'https://www.workbuddy.cn',
        'authorize_url' => getenv('WORKBUDDY_AUTHORIZE_URL') ?: '',   // 留空则用 base + /openapi/v2/authorize
        'token_url'     => getenv('WORKBUDDY_TOKEN_URL') ?: '',       // 留空则用 base + /openapi/v2/token
        'userinfo_url'  => getenv('WORKBUDDY_USERINFO_URL') ?: '',    // 留空则用 base + /openapi/v2/user/profile
        'client_id'     => getenv('WORKBUDDY_CLIENT_ID') ?: '',
        'client_secret' => getenv('WORKBUDDY_CLIENT_SECRET') ?: '',
        'scope'         => getenv('WORKBUDDY_SCOPE') ?: 'user.profile.readable',
        // 回调地址：留空则按当前请求自动推导为 <站点源>/api/wb-callback.php。
        // 若填写，必须与开放平台登记的「OAuth 回调地址」完全一致。
        'redirect_uri'  => getenv('WORKBUDDY_REDIRECT_URI') ?: '',
        // 允许登录后跳回的前端源，逗号分隔；同源部署留空即可。
        'app_origin'    => getenv('APP_ORIGIN') ?: '',
    ],

    // 允许跨域来源（同源部署填 '*' 即可；独立前端填其域名，逗号分隔）。
    'cors_origin' => '*',

    // 接口版本号（/api/config 展示用）。
    'app_version' => '1.0.0',
];
