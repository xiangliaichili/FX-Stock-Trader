<?php
/**
 * 数据访问层（PDO）。与 Node 版 server/db.js 等价。
 * 支持 SQLite（默认）与 MySQL；建表幂等；行级按 user_id 隔离；外键级联删除。
 *
 * 表结构（索引与 Node 一致）：
 *   users(id, username UNIQUE, pass_hash, wb_uid UNIQUE NULL, created_at, updated_at)
 *   saves(user_id UNIQUE FK, data TEXT, updated_at)
 *   records(user_id FK, ext_id, data, created_at; UNIQUE(user_id, ext_id))
 *   ledgers(user_id FK, ext_id, data, created_at; UNIQUE(user_id, ext_id))
 *   settings(user_id UNIQUE FK, data TEXT, updated_at)
 *   teams(id, name UNIQUE, invite_code UNIQUE, owner_uid FK, created_at, updated_at)
 *   team_members(team_id FK, user_id UNIQUE FK, role, joined_at; PK(team_id,user_id))
 *
 * 战队约束：一个用户同一时间只能属于 1 支战队，每支战队最多 10 人（见 teamMaxMembers）。
 */

class FxDb {
    /** @var PDO|null */
    private static $pdo = null;
    /** @var string sqlite|mysql */
    private static $driver = 'sqlite';

    public static function driver() { return self::$driver; }

    /** 获取（并首次初始化）PDO 连接。 */
    public static function pdo() {
        if (self::$pdo !== null) return self::$pdo;
        $c = isset($GLOBALS['CONFIG']['db']) ? $GLOBALS['CONFIG']['db'] : [];
        self::$driver = isset($c['driver']) ? $c['driver'] : 'sqlite';

        if (self::$driver === 'mysql') {
            $host = isset($c['host']) ? $c['host'] : '127.0.0.1';
            $port = isset($c['port']) ? $c['port'] : 3306;
            $dbname = isset($c['database']) ? $c['database'] : '';
            $charset = isset($c['charset']) ? $c['charset'] : 'utf8mb4';
            $dsn = "mysql:host={$host};port={$port};dbname={$dbname};charset={$charset}";
            $user = isset($c['username']) ? $c['username'] : '';
            $pass = isset($c['password']) ? $c['password'] : '';
            self::$pdo = new PDO($dsn, $user, $pass, [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            ]);
        } else {
            $path = isset($c['sqlite_path']) ? $c['sqlite_path'] : (__DIR__ . '/../data/app.db');
            $dir = dirname($path);
            if (!is_dir($dir)) { @mkdir($dir, 0777, true); }
            // 共享主机上尽力放开写权限（失败也不致命，仅提示）
            @chmod($dir, 0777);
            self::$pdo = new PDO('sqlite:' . $path, null, null, [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            ]);
            self::$pdo->exec('PRAGMA foreign_keys = ON');
        }
        self::init();
        return self::$pdo;
    }

    /** 幂等建表 + 建索引。 */
    public static function init() {
        $pdo = self::$pdo;
        if ($pdo === null) return;
        if (self::$driver === 'mysql') {
            $pdo->exec("CREATE TABLE IF NOT EXISTS users (
                id INT AUTO_INCREMENT PRIMARY KEY,
                username VARCHAR(190) NOT NULL UNIQUE,
                pass_hash VARCHAR(255) NOT NULL,
                wb_uid VARCHAR(190) NULL UNIQUE,
                created_at BIGINT NOT NULL,
                updated_at BIGINT NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS saves (
                user_id INT NOT NULL PRIMARY KEY,
                data LONGTEXT NOT NULL,
                updated_at BIGINT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS records (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                ext_id VARCHAR(190) NOT NULL,
                data LONGTEXT NOT NULL,
                created_at BIGINT NOT NULL,
                UNIQUE KEY uq_records_user_ext (user_id, ext_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS ledgers (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                ext_id VARCHAR(190) NOT NULL,
                data LONGTEXT NOT NULL,
                created_at BIGINT NOT NULL,
                UNIQUE KEY uq_ledgers_user_ext (user_id, ext_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS settings (
                user_id INT NOT NULL PRIMARY KEY,
                data LONGTEXT NOT NULL,
                updated_at BIGINT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS teams (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(64) NOT NULL UNIQUE,
                invite_code VARCHAR(16) NOT NULL UNIQUE,
                owner_uid INT NOT NULL,
                created_at BIGINT NOT NULL,
                updated_at BIGINT NOT NULL,
                FOREIGN KEY (owner_uid) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS team_members (
                team_id INT NOT NULL,
                user_id INT NOT NULL,
                role VARCHAR(16) NOT NULL DEFAULT 'member',
                joined_at BIGINT NOT NULL,
                PRIMARY KEY (team_id, user_id),
                UNIQUE KEY uq_tm_user (user_id),
                FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS champions (
                date VARCHAR(16) NOT NULL PRIMARY KEY,
                scope VARCHAR(16) NOT NULL,
                metric VARCHAR(16) NOT NULL,
                uid INTEGER NOT NULL,
                name VARCHAR(190) NOT NULL,
                pnl DOUBLE NOT NULL,
                roi DOUBLE NOT NULL,
                best DOUBLE NOT NULL,
                winrate INTEGER NOT NULL,
                n INTEGER NOT NULL,
                updated_at BIGINT NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS rooms (
                id INT AUTO_INCREMENT PRIMARY KEY,
                team_id INT NOT NULL,
                captain_uid INT NOT NULL,
                mode VARCHAR(16) NOT NULL DEFAULT 'split',
                total DOUBLE NOT NULL DEFAULT 0,
                allocations LONGTEXT NOT NULL,
                status VARCHAR(16) NOT NULL DEFAULT 'open',
                created_at BIGINT NOT NULL,
                updated_at BIGINT NOT NULL,
                FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS room_messages (
                id INT AUTO_INCREMENT PRIMARY KEY,
                room_id INT NOT NULL,
                uid INT NOT NULL,
                username VARCHAR(190) NOT NULL DEFAULT '',
                text LONGTEXT NOT NULL,
                created_at BIGINT NOT NULL,
                INDEX idx_rm_room (room_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

            $pdo->exec("CREATE TABLE IF NOT EXISTS room_presence (
                room_id INT NOT NULL,
                uid INT NOT NULL,
                equity DOUBLE NOT NULL DEFAULT 0,
                capital DOUBLE NOT NULL DEFAULT 0,
                updated_at BIGINT NOT NULL,
                PRIMARY KEY (room_id, uid)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
        } else {
            $pdo->exec("CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                pass_hash TEXT NOT NULL,
                wb_uid TEXT UNIQUE,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS saves (
                user_id INTEGER PRIMARY KEY,
                data TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                ext_id TEXT NOT NULL,
                data TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (user_id, ext_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS ledgers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                ext_id TEXT NOT NULL,
                data TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (user_id, ext_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS settings (
                user_id INTEGER PRIMARY KEY,
                data TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS teams (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                invite_code TEXT NOT NULL UNIQUE,
                owner_uid INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (owner_uid) REFERENCES users(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS team_members (
                team_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL UNIQUE,
                role TEXT NOT NULL DEFAULT 'member',
                joined_at INTEGER NOT NULL,
                PRIMARY KEY (team_id, user_id),
                FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE INDEX IF NOT EXISTS idx_tm_team ON team_members(team_id)");
            $pdo->exec("CREATE INDEX IF NOT EXISTS idx_records_user ON records(user_id)");
            $pdo->exec("CREATE INDEX IF NOT EXISTS idx_ledgers_user ON ledgers(user_id)");
            $pdo->exec("CREATE TABLE IF NOT EXISTS champions (
                date TEXT NOT NULL PRIMARY KEY,
                scope TEXT NOT NULL,
                metric TEXT NOT NULL,
                uid INTEGER NOT NULL,
                name TEXT NOT NULL,
                pnl REAL NOT NULL,
                roi REAL NOT NULL,
                best REAL NOT NULL,
                winrate INTEGER NOT NULL,
                n INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )");

            $pdo->exec("CREATE TABLE IF NOT EXISTS rooms (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                team_id INTEGER NOT NULL,
                captain_uid INTEGER NOT NULL,
                mode TEXT NOT NULL DEFAULT 'split',
                total REAL NOT NULL DEFAULT 0,
                allocations TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
            )");
            $pdo->exec("CREATE TABLE IF NOT EXISTS room_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                room_id INTEGER NOT NULL,
                uid INTEGER NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                text TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )");
            $pdo->exec("CREATE INDEX IF NOT EXISTS idx_rm_room ON room_messages(room_id)");
            $pdo->exec("CREATE TABLE IF NOT EXISTS room_presence (
                room_id INTEGER NOT NULL,
                uid INTEGER NOT NULL,
                equity REAL NOT NULL DEFAULT 0,
                capital REAL NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (room_id, uid)
            )");
        }
        self::ensureRegionColumn();
    }

    /**
     * 增量迁移：users 表补 region 列（老库无此列）。
     * 已有列时 ALTER 会抛异常，直接忽略即可。
     */
    private static function ensureRegionColumn() {
        $pdo = self::$pdo;
        if ($pdo === null) return;
        try {
            if (self::$driver === 'mysql') {
                $pdo->exec("ALTER TABLE users ADD COLUMN region VARCHAR(16) NOT NULL DEFAULT ''");
            } else {
                $pdo->exec("ALTER TABLE users ADD COLUMN region TEXT NOT NULL DEFAULT ''");
            }
        } catch (Exception $e) {
            // 列已存在：正常路径
        }
        try {
            $pdo->exec("CREATE INDEX IF NOT EXISTS idx_users_region ON users(region)");
        } catch (Exception $e) {
            // MySQL 不支持 IF NOT EXISTS 时忽略
        }
    }

    /** 从一行记录推导稳定唯一的 ext_id（用于幂等去重）。 */
    private static function deriveExt($row) {
        if (!is_array($row)) return null;
        if (!empty($row['ext_id'])) return (string)$row['ext_id'];
        if (!empty($row['id'])) return (string)$row['id'];
        if (!empty($row['ts'])) return 'ts_' . $row['ts'];
        if (!empty($row['at'])) return 'at_' . $row['at'];
        return null;
    }

    private static function encode($data) {
        return is_string($data) ? $data : json_encode($data, JSON_UNESCAPED_UNICODE);
    }

    /* ---------------- users ---------------- */
    public static function createUser($username, $passHash, $wbUid = null) {
        $pdo = self::pdo();
        $t = now_ms();
        $stmt = $pdo->prepare(
            'INSERT INTO users (username, pass_hash, wb_uid, created_at, updated_at) VALUES (?,?,?,?,?)'
        );
        $stmt->execute([$username, $passHash, $wbUid, $t, $t]);
        return self::getUserById((int)$pdo->lastInsertId());
    }
    public static function getUserByUsername($u) {
        $stmt = self::pdo()->prepare('SELECT * FROM users WHERE username = ?');
        $stmt->execute([$u]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }
    public static function getUserByWbUid($wb) {
        if ($wb === null || $wb === '') return null;
        $stmt = self::pdo()->prepare('SELECT * FROM users WHERE wb_uid = ?');
        $stmt->execute([$wb]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }
    public static function getUserById($id) {
        $stmt = self::pdo()->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$id]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    /** 设置用户归属地区（传空串表示退出地区榜）。 */
    public static function setRegion($userId, $region) {
        $t = now_ms();
        $stmt = self::pdo()->prepare('UPDATE users SET region = ?, updated_at = ? WHERE id = ?');
        $stmt->execute([(string)$region, $t, $userId]);
        return true;
    }

    /* ---------------- 排行榜 ---------------- */

    /**
     * 把 records 表实时聚合成「按用户」的战绩，用户榜与战队榜共用同一口径：
     *   pnl  = Σ(单局最终净值 − 单局入场资金)
     *   roi  = pnl / Σ(单局入场资金) × 100%
     *   best = 单局最高收益率
     *   winrate = Σ单局盈利笔数 / Σ单局总笔数
     *
     * @return array{0:array,1:array} [users(uid=>row), agg(uid=>累计值)]
     */
    private static function userAggregates($asOf = 0) {
        $pdo = self::pdo();
        $asOf = (int)$asOf;

        // 1) 用户映射
        $users = [];
        $stmt = $pdo->query('SELECT id, username, region FROM users');
        while ($u = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $users[(int)$u['id']] = [
                'id'       => (int)$u['id'],
                'username' => (string)$u['username'],
                'region'   => (string)$u['region'],
            ];
        }

        // 2) 逐条累加 records（data 是 JSON，用 PHP 解析，避免依赖 SQLite JSON1 扩展）
        $agg = [];
        $stmt = $pdo->query('SELECT user_id, data FROM records');
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $uid = (int)$r['user_id'];
            if (!isset($users[$uid])) continue;
            $d = json_decode($r['data'], true);
            if (!is_array($d)) continue;

            $cap = isset($d['cap']) ? (float)$d['cap'] : 0.0;
            $eq  = isset($d['equity']) ? (float)$d['equity'] : 0.0;
            $ret = isset($d['ret']) ? (float)$d['ret'] : ($cap > 0 ? ($eq - $cap) / $cap * 100 : 0.0);

            if (!isset($agg[$uid])) {
                $agg[$uid] = ['n' => 0, 'pnl' => 0.0, 'cap' => 0.0, 'best' => null,
                              'trades' => 0, 'wins' => 0, 'lastAt' => 0];
            }
            $agg[$uid]['n']++;
            $agg[$uid]['pnl']    += ($eq - $cap);
            $agg[$uid]['cap']    += $cap;
            $agg[$uid]['trades'] += isset($d['trades']) ? (int)$d['trades'] : 0;
            $agg[$uid]['wins']   += isset($d['wins']) ? (int)$d['wins'] : 0;
            if ($agg[$uid]['best'] === null || $ret > $agg[$uid]['best']) $agg[$uid]['best'] = $ret;
            $ts = isset($d['ts']) ? (int)$d['ts'] : 0;
            if ($asOf > 0 && $ts > $asOf) continue; // 仅统计截至 $asOf 的对战
            if ($ts > $agg[$uid]['lastAt']) $agg[$uid]['lastAt'] = $ts;
        }

        return [$users, $agg];
    }

    /** 当前用户所属战队 id（0=未加入）。 */
    public static function teamIdOfUser($uid) {
        $stmt = self::pdo()->prepare('SELECT team_id FROM team_members WHERE user_id = ?');
        $stmt->execute([(int)$uid]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ? (int)$r['team_id'] : 0;
    }

    /**
     * 用户排行榜（全国 / 地区）。
     *
     * @param string $scope  all | region
     * @param string $region 地区代码（scope=region 时生效）
     * @param string $metric roi | pnl | best
     * @param int    $limit  返回前 N 名
     * @param int    $meUid  当前登录用户 id（0=未登录），用于返回「我的排名」
     * @return array{total:int,rows:array,me:?array}
     */
    public static function leaderboard($scope, $region, $metric, $limit, $meUid = 0) {
        list($users, $agg) = self::userAggregates();

        // 组装行（按 scope 过滤）
        $rows = [];
        foreach ($agg as $uid => $a) {
            if ($a['n'] < 1) continue;
            $u = $users[$uid];
            if ($scope === 'region' && ($region === '' || $u['region'] !== $region)) continue;
            $roi = $a['cap'] > 0 ? $a['pnl'] / $a['cap'] * 100 : 0.0;
            $winrate = $a['trades'] > 0 ? (int)round($a['wins'] / $a['trades'] * 100) : 0;
            $rate = fx_rate($a['n'], $a['pnl'], $roi, ($a['best'] === null ? 0.0 : $a['best']), $winrate, $a['lastAt'], now_ms());
            $rows[] = [
                'kind'       => 'user',
                'uid'        => $uid,
                'username'   => $u['username'],
                'region'     => $u['region'],
                'regionName' => fx_region_name($u['region']),
                'n'          => $a['n'],
                'pnl'        => round($a['pnl'], 2),
                'roi'        => round($roi, 2),
                'best'       => round($a['best'] === null ? 0.0 : $a['best'], 2),
                'winrate'    => $winrate,
                'grade'      => $rate['grade'],
                'score'      => $rate['score'],
                'lastAt'     => $a['lastAt'],
            ];
        }

        // 排序：主指标降序 → 局数多者优先 → 最近活跃者优先
        $key = ($metric === 'pnl') ? 'pnl' : (($metric === 'best') ? 'best' : 'roi');
        usort($rows, function ($x, $y) use ($key) {
            $dx = (float)$x[$key];
            $dy = (float)$y[$key];
            if (abs($dx - $dy) > 0.0001) return ($dx < $dy) ? 1 : -1;
            if ($x['n'] !== $y['n']) return ($x['n'] < $y['n']) ? 1 : -1;
            if ($x['lastAt'] !== $y['lastAt']) return ($x['lastAt'] < $y['lastAt']) ? 1 : -1;
            return 0;
        });

        // 取前 N + 我的排名（可能不在前 N）
        $total = count($rows);
        $out = [];
        $me = null;
        $i = 0;
        foreach ($rows as $row) {
            $i++;
            if ($meUid && (int)$row['uid'] === (int)$meUid) {
                $me = $row;
                $me['rank'] = $i;
            }
            if ($i <= $limit) {
                $row['rank'] = $i;
                $out[] = $row;
            }
        }
        return ['total' => $total, 'rows' => $out, 'me' => $me];
    }

    /**
     * 战队排行榜：把成员的个人战绩按战队求和。
     *   战队 roi = Σ成员 pnl / Σ成员 cap；best = 队内单局最高；局数/胜率按成员合计。
     *   地区归属动态取「队长所在省份」，队长换省份后战队榜随之归入新省份。
     *
     * @return array{total:int,rows:array,me:?array}
     */
    public static function teamLeaderboard($scope, $region, $metric, $limit, $meUid = 0) {
        $pdo = self::pdo();
        list($users, $agg) = self::userAggregates();

        // 1) 战队表
        $teams = [];
        $stmt = $pdo->query('SELECT id, name, owner_uid, created_at FROM teams');
        while ($t = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $tid = (int)$t['id'];
            $ownerUid = (int)$t['owner_uid'];
            $owner = isset($users[$ownerUid]) ? $users[$ownerUid] : ['username' => '—', 'region' => ''];
            $teams[$tid] = [
                'kind'        => 'team',
                'tid'         => $tid,
                'name'        => (string)$t['name'],
                'ownerUid'    => $ownerUid,
                'ownerName'   => $owner['username'],
                'region'      => $owner['region'],
                'regionName'  => fx_region_name($owner['region']),
                'memberCount' => 0,
                'n'           => 0,
                'pnl'         => 0.0,
                'cap'         => 0.0,
                'best'        => null,
                'trades'      => 0,
                'wins'        => 0,
                'lastAt'      => 0,
            ];
        }

        // 2) 成员累加
        $myTeamId = 0;
        $stmt = $pdo->query('SELECT team_id, user_id FROM team_members');
        while ($m = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $tid = (int)$m['team_id'];
            $uid = (int)$m['user_id'];
            if ($meUid && $uid === (int)$meUid) $myTeamId = $tid;
            if (!isset($teams[$tid])) continue;
            $teams[$tid]['memberCount']++;
            if (!isset($agg[$uid])) continue;
            $a = $agg[$uid];
            $teams[$tid]['n']      += $a['n'];
            $teams[$tid]['pnl']    += $a['pnl'];
            $teams[$tid]['cap']    += $a['cap'];
            $teams[$tid]['trades'] += $a['trades'];
            $teams[$tid]['wins']   += $a['wins'];
            if ($a['best'] !== null && ($teams[$tid]['best'] === null || $a['best'] > $teams[$tid]['best'])) {
                $teams[$tid]['best'] = $a['best'];
            }
            if ($a['lastAt'] > $teams[$tid]['lastAt']) $teams[$tid]['lastAt'] = $a['lastAt'];
        }

        // 3) 过滤 + 计算
        $rows = [];
        foreach ($teams as $tid => $t) {
            if ($t['n'] < 1) continue;
            if ($scope === 'region' && ($region === '' || $t['region'] !== $region)) continue;
            $t['roi'] = round($t['cap'] > 0 ? $t['pnl'] / $t['cap'] * 100 : 0.0, 2);
            $t['pnl'] = round($t['pnl'], 2);
            $t['best'] = round($t['best'] === null ? 0.0 : $t['best'], 2);
            $t['winrate'] = $t['trades'] > 0 ? (int)round($t['wins'] / $t['trades'] * 100) : 0;
            $rate = fx_rate($t['n'], $t['pnl'], $t['roi'], $t['best'], $t['winrate'], $t['lastAt'], now_ms());
            $t['grade'] = $rate['grade'];
            $t['score'] = $rate['score'];
            $rows[] = $t;
        }

        // 4) 排序：主指标降序 → 局数多者优先 → 人数多者优先 → 最近活跃者优先
        $key = ($metric === 'pnl') ? 'pnl' : (($metric === 'best') ? 'best' : 'roi');
        usort($rows, function ($x, $y) use ($key) {
            $dx = (float)$x[$key];
            $dy = (float)$y[$key];
            if (abs($dx - $dy) > 0.0001) return ($dx < $dy) ? 1 : -1;
            if ($x['n'] !== $y['n']) return ($x['n'] < $y['n']) ? 1 : -1;
            if ($x['memberCount'] !== $y['memberCount']) return ($x['memberCount'] < $y['memberCount']) ? 1 : -1;
            if ($x['lastAt'] !== $y['lastAt']) return ($x['lastAt'] < $y['lastAt']) ? 1 : -1;
            return 0;
        });

        $total = count($rows);
        $out = [];
        $me = null;
        $i = 0;
        foreach ($rows as $row) {
            $i++;
            if ($myTeamId && (int)$row['tid'] === $myTeamId) {
                $me = $row;
                $me['rank'] = $i;
            }
            if ($i <= $limit) {
                $row['rank'] = $i;
                $out[] = $row;
            }
        }
        return ['total' => $total, 'rows' => $out, 'me' => $me, 'myTeamId' => $myTeamId];
    }

    /* ---------------- saves ---------------- */
    public static function upsertSave($userId, $data, $updatedAt = null) {
        $pdo = self::pdo();
        $t = $updatedAt ? $updatedAt : now_ms();
        $payload = self::encode($data);
        if (self::$driver === 'mysql') {
            $sql = 'INSERT INTO saves (user_id, data, updated_at) VALUES (?,?,?) ' .
                   'ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=VALUES(updated_at)';
        } else {
            // SQLite 旧版本不支持 UPSERT(ON CONFLICT)，改用 INSERT OR REPLACE（user_id 唯一）
            $sql = 'INSERT OR REPLACE INTO saves (user_id, data, updated_at) VALUES (?,?,?)';
        }
        $pdo->prepare($sql)->execute([$userId, $payload, $t]);
        return $t;
    }
    public static function getSave($userId) {
        $stmt = self::pdo()->prepare('SELECT data, updated_at FROM saves WHERE user_id = ?');
        $stmt->execute([$userId]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$r) return null;
        return ['save' => json_decode($r['data'], true), 'updatedAt' => (int)$r['updated_at']];
    }

    /* ---------------- records ---------------- */
    public static function addRecords($userId, $rows) {
        if (!is_array($rows) || count($rows) === 0) return 0;
        $pdo = self::pdo();
        $verb = (self::$driver === 'mysql') ? 'INSERT IGNORE' : 'INSERT OR IGNORE';
        $stmt = $pdo->prepare($verb . ' INTO records (user_id, ext_id, data, created_at) VALUES (?,?,?,?)');
        $n = 0;
        foreach ($rows as $row) {
            $ext = self::deriveExt($row);
            if ($ext === null) continue;
            $stmt->execute([$userId, $ext, self::encode($row), now_ms()]);
            $n += $stmt->rowCount();
        }
        return $n;
    }
    public static function getRecords($userId) {
        $stmt = self::pdo()->prepare('SELECT data FROM records WHERE user_id = ? ORDER BY created_at ASC, id ASC');
        $stmt->execute([$userId]);
        $out = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $out[] = json_decode($r['data'], true);
        }
        return $out;
    }

    /* ---------------- ledgers ---------------- */
    public static function addLedgers($userId, $rows) {
        if (!is_array($rows) || count($rows) === 0) return 0;
        $pdo = self::pdo();
        $verb = (self::$driver === 'mysql') ? 'INSERT IGNORE' : 'INSERT OR IGNORE';
        $stmt = $pdo->prepare($verb . ' INTO ledgers (user_id, ext_id, data, created_at) VALUES (?,?,?,?)');
        $n = 0;
        foreach ($rows as $row) {
            $ext = self::deriveExt($row);
            if ($ext === null) continue;
            $stmt->execute([$userId, $ext, self::encode($row), now_ms()]);
            $n += $stmt->rowCount();
        }
        return $n;
    }
    public static function getLedgers($userId) {
        $stmt = self::pdo()->prepare('SELECT data FROM ledgers WHERE user_id = ? ORDER BY created_at ASC, id ASC');
        $stmt->execute([$userId]);
        $out = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $out[] = json_decode($r['data'], true);
        }
        return $out;
    }

    /* ---------------- settings ---------------- */
    public static function upsertSettings($userId, $data, $updatedAt = null) {
        $pdo = self::pdo();
        $t = $updatedAt ? $updatedAt : now_ms();
        $payload = self::encode($data);
        if (self::$driver === 'mysql') {
            $sql = 'INSERT INTO settings (user_id, data, updated_at) VALUES (?,?,?) ' .
                   'ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at=VALUES(updated_at)';
        } else {
            // SQLite 旧版本不支持 UPSERT(ON CONFLICT)，改用 INSERT OR REPLACE（user_id 唯一）
            $sql = 'INSERT OR REPLACE INTO settings (user_id, data, updated_at) VALUES (?,?,?)';
        }
        $pdo->prepare($sql)->execute([$userId, $payload, $t]);
        return $t;
    }
    public static function getSettings($userId) {
        $stmt = self::pdo()->prepare('SELECT data, updated_at FROM settings WHERE user_id = ?');
        $stmt->execute([$userId]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$r) return null;
        return ['settings' => json_decode($r['data'], true), 'updatedAt' => (int)$r['updated_at']];
    }

    /* ---------------- 战队 ---------------- */

    /** 战队人数上限（前后端共用同一常量口径）。 */
    public static function teamMaxMembers() { return 10; }

    public static function teamGetById($tid) {
        $stmt = self::pdo()->prepare('SELECT * FROM teams WHERE id = ?');
        $stmt->execute([(int)$tid]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    public static function teamGetByCode($code) {
        $stmt = self::pdo()->prepare('SELECT * FROM teams WHERE invite_code = ?');
        $stmt->execute([strtoupper((string)$code)]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    public static function teamGetByName($name) {
        $stmt = self::pdo()->prepare('SELECT * FROM teams WHERE name = ?');
        $stmt->execute([(string)$name]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    /** 用户当前所属战队（未加入返回 null）。 */
    public static function teamGetByUser($uid) {
        $tid = self::teamIdOfUser($uid);
        return $tid > 0 ? self::teamGetById($tid) : null;
    }

    /** 战队成员（队长排最前，其余按加入时间升序）。 */
    public static function teamMembers($tid) {
        $sql = 'SELECT tm.user_id, tm.role, tm.joined_at, u.username, u.region
                FROM team_members tm JOIN users u ON u.id = tm.user_id
                WHERE tm.team_id = ?
                ORDER BY CASE WHEN tm.role = \'owner\' THEN 0 ELSE 1 END, tm.joined_at ASC';
        $stmt = self::pdo()->prepare($sql);
        $stmt->execute([(int)$tid]);
        $out = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $out[] = [
                'uid'      => (int)$r['user_id'],
                'username' => (string)$r['username'],
                'role'     => (string)$r['role'],
                'region'   => (string)$r['region'],
                'joinedAt' => (int)$r['joined_at'],
            ];
        }
        return $out;
    }

    public static function teamCountMembers($tid) {
        $stmt = self::pdo()->prepare('SELECT COUNT(*) AS c FROM team_members WHERE team_id = ?');
        $stmt->execute([(int)$tid]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ? (int)$r['c'] : 0;
    }

    /** 建队：写 teams + 把创建者写成 owner 成员（同一事务）。 */
    public static function teamCreate($name, $code, $ownerUid) {
        $pdo = self::pdo();
        $t = now_ms();
        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare(
                'INSERT INTO teams (name, invite_code, owner_uid, created_at, updated_at) VALUES (?,?,?,?,?)'
            );
            $stmt->execute([(string)$name, strtoupper((string)$code), (int)$ownerUid, $t, $t]);
            $tid = (int)$pdo->lastInsertId();
            $stmt = $pdo->prepare(
                'INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?,?,?,?)'
            );
            $stmt->execute([$tid, (int)$ownerUid, 'owner', $t]);
            $pdo->commit();
        } catch (Exception $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }
        return self::teamGetById($tid);
    }

    public static function teamAddMember($tid, $uid, $role = 'member') {
        $stmt = self::pdo()->prepare(
            'INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?,?,?,?)'
        );
        $stmt->execute([(int)$tid, (int)$uid, (string)$role, now_ms()]);
        return true;
    }

    public static function teamRemoveMember($tid, $uid) {
        $stmt = self::pdo()->prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?');
        $stmt->execute([(int)$tid, (int)$uid]);
        return $stmt->rowCount() > 0;
    }

    public static function teamSetOwner($tid, $uid) {
        $pdo = self::pdo();
        $t = now_ms();
        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE team_members SET role = \'member\' WHERE team_id = ?')
                ->execute([(int)$tid]);
            $pdo->prepare('UPDATE team_members SET role = \'owner\' WHERE team_id = ? AND user_id = ?')
                ->execute([(int)$tid, (int)$uid]);
            $pdo->prepare('UPDATE teams SET owner_uid = ?, updated_at = ? WHERE id = ?')
                ->execute([(int)$uid, $t, (int)$tid]);
            $pdo->commit();
        } catch (Exception $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }
        return true;
    }

    public static function teamRename($tid, $name) {
        self::pdo()->prepare('UPDATE teams SET name = ?, updated_at = ? WHERE id = ?')
            ->execute([(string)$name, now_ms(), (int)$tid]);
        return true;
    }

    public static function teamDelete($tid) {
        // team_members 有 ON DELETE CASCADE；为兼容未开外键的库，先手动清成员
        self::pdo()->prepare('DELETE FROM team_members WHERE team_id = ?')->execute([(int)$tid]);
        self::pdo()->prepare('DELETE FROM teams WHERE id = ?')->execute([(int)$tid]);
        return true;
    }

    /* ---------------- 战队操盘房（rooms） ---------------- */

    /** 一支战队同时只有一个操盘房：按 team_id 取（无则 null）。 */
    public static function roomGetByTeam($tid) {
        $stmt = self::pdo()->prepare('SELECT * FROM rooms WHERE team_id = ? ORDER BY id DESC LIMIT 1');
        $stmt->execute([(int)$tid]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    public static function roomGet($rid) {
        $stmt = self::pdo()->prepare('SELECT * FROM rooms WHERE id = ?');
        $stmt->execute([(int)$rid]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    /**
     * 建房。allocations 为关联数组（uid => 初始资金），以 JSON 文本入库。
     * 返回新建房间的整行（含自增 id）。
     */
    public static function roomCreate($tid, $captainUid, $mode, $total, $allocations, $status = 'open') {
        $pdo = self::pdo();
        $t = now_ms();
        $json = is_array($allocations) ? json_encode($allocations, JSON_UNESCAPED_UNICODE) : '{}';
        $stmt = $pdo->prepare(
            'INSERT INTO rooms (team_id, captain_uid, mode, total, allocations, status, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?)'
        );
        $stmt->execute([(int)$tid, (int)$captainUid, (string)$mode, (float)$total, $json, (string)$status, $t, $t]);
        return self::roomGet((int)$pdo->lastInsertId());
    }

    public static function roomUpdate($rid, $mode, $total, $allocations, $status) {
        $json = is_array($allocations) ? json_encode($allocations, JSON_UNESCAPED_UNICODE) : '{}';
        self::pdo()->prepare(
            'UPDATE rooms SET mode = ?, total = ?, allocations = ?, status = ?, updated_at = ? WHERE id = ?'
        )->execute([(string)$mode, (float)$total, $json, (string)$status, now_ms(), (int)$rid]);
        return self::roomGet($rid);
    }

    public static function roomDelete($rid) {
        $pdo = self::pdo();
        $pdo->prepare('DELETE FROM room_messages WHERE room_id = ?')->execute([(int)$rid]);
        $pdo->prepare('DELETE FROM room_presence WHERE room_id = ?')->execute([(int)$rid]);
        $pdo->prepare('DELETE FROM rooms WHERE id = ?')->execute([(int)$rid]);
        return true;
    }

    /** 发消息，返回新建消息行。 */
    public static function roomMessageAdd($rid, $uid, $username, $text) {
        $pdo = self::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO room_messages (room_id, uid, username, text, created_at) VALUES (?,?,?,?,?)'
        );
        $stmt->execute([(int)$rid, (int)$uid, (string)$username, (string)$text, now_ms()]);
        $id = (int)$pdo->lastInsertId();
        $s2 = $pdo->prepare('SELECT * FROM room_messages WHERE id = ?');
        $s2->execute([$id]);
        return $s2->fetch(PDO::FETCH_ASSOC);
    }

    /** 取消息：sinceId>0 时只取该 id 之后的（增量轮询）；否则取最近 100 条。 */
    public static function roomMessages($rid, $sinceId = 0) {
        $pdo = self::pdo();
        if ($sinceId > 0) {
            $stmt = $pdo->prepare('SELECT * FROM room_messages WHERE room_id = ? AND id > ? ORDER BY id ASC');
            $stmt->execute([(int)$rid, (int)$sinceId]);
        } else {
            $stmt = $pdo->prepare('SELECT * FROM room_messages WHERE room_id = ? ORDER BY id DESC LIMIT 100');
            $stmt->execute([(int)$rid]);
        }
        $out = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $out[] = [
                'id'        => (int)$r['id'],
                'roomId'    => (int)$r['room_id'],
                'uid'       => (int)$r['uid'],
                'username'  => (string)$r['username'],
                'text'      => (string)$r['text'],
                'createdAt' => (int)$r['created_at'],
            ];
        }
        if ($sinceId > 0) return $out;
        return array_reverse($out); // 老→新，便于顺序渲染
    }

    /** 上报心跳：更新成员在该房的实时净值/资金（不存在则插入）。 */
    public static function roomHeartbeat($rid, $uid, $equity, $capital) {
        $pdo = self::pdo();
        $t = now_ms();
        // 兼容旧版 SQLite（不支持 UPSERT 的 ON CONFLICT ... DO UPDATE）：先 UPDATE，0 行再 INSERT。
        $up = $pdo->prepare('UPDATE room_presence SET equity=?, capital=?, updated_at=? WHERE room_id=? AND uid=?');
        $up->execute([(float)$equity, (float)$capital, $t, (int)$rid, (int)$uid]);
        if ($up->rowCount() === 0) {
            $pdo->prepare('INSERT INTO room_presence (room_id, uid, equity, capital, updated_at) VALUES (?,?,?,?,?)')
                ->execute([(int)$rid, (int)$uid, (float)$equity, (float)$capital, $t]);
        }
        return true;
    }

    /** 取房间全部在线心跳（按 updated_at 倒序）。 */
    public static function roomPresence($rid) {
        $stmt = self::pdo()->prepare('SELECT * FROM room_presence WHERE room_id = ? ORDER BY updated_at DESC');
        $stmt->execute([(int)$rid]);
        $out = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $out[(int)$r['uid']] = [
                'uid'       => (int)$r['uid'],
                'equity'    => (float)$r['equity'],
                'capital'   => (float)$r['capital'],
                'updatedAt' => (int)$r['updated_at'],
            ];
        }
        return $out;
    }

    /** 每个用户的战绩摘要（uid => {n,pnl,roi,best,winrate,lastAt}），供战队成员列表使用。 */
    public static function userStats() {
        list($users, $agg) = self::userAggregates();
        $out = [];
        foreach ($agg as $uid => $a) {
            $out[$uid] = [
                'n'       => $a['n'],
                'pnl'     => round($a['pnl'], 2),
                'roi'     => round($a['cap'] > 0 ? $a['pnl'] / $a['cap'] * 100 : 0.0, 2),
                'best'    => round($a['best'] === null ? 0.0 : $a['best'], 2),
                'winrate' => $a['trades'] > 0 ? (int)round($a['wins'] / $a['trades'] * 100) : 0,
                'lastAt'  => $a['lastAt'],
            ];
        }
        return $out;
    }

    /* ---------------- 对战明细 / 冠军 ---------------- */

    /** 取某用户的逐局对战明细（按时间倒序），供排行榜点击查看。 */
    public static function userRecords($uid) {
        $pdo = self::pdo();
        $stmt = $pdo->prepare('SELECT data, created_at FROM records WHERE user_id = ? ORDER BY created_at DESC, id DESC');
        $stmt->execute([(int)$uid]);
        $out = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $d = json_decode($r['data'], true);
            if (!is_array($d)) continue;
            $cap = isset($d['cap']) ? (float)$d['cap'] : 0.0;
            $eq  = isset($d['equity']) ? (float)$d['equity'] : 0.0;
            $ret = isset($d['ret']) ? (float)$d['ret'] : ($cap > 0 ? ($eq - $cap) / $cap * 100 : 0.0);
            $trades = isset($d['trades']) ? (int)$d['trades'] : 0;
            $wins = isset($d['wins']) ? (int)$d['wins'] : 0;
            $win = isset($d['win']) ? (bool)$d['win'] : ($ret >= 0);
            $winrate = $trades > 0 ? (int)round($wins / $trades * 100) : 0;
            $out[] = [
                'ts'      => isset($d['ts']) ? (int)$d['ts'] : (int)$r['created_at'],
                'cap'     => round($cap, 2),
                'equity'  => round($eq, 2),
                'pnl'     => round($eq - $cap, 2),
                'ret'     => round($ret, 2),
                'trades'  => $trades,
                'wins'    => $wins,
                'win'     => $win,
                'winrate' => $winrate,
            ];
        }
        return $out;
    }

    /** 取截至 $asOf 毫秒时间戳、某 scope/metric 下的排名第一（用于「昨日第一」）。 */
    public static function championAsOf($scope, $region, $metric, $asOf) {
        list($users, $agg) = self::userAggregates($asOf);
        $rows = [];
        foreach ($agg as $uid => $a) {
            if ($a['n'] < 1) continue;
            $u = isset($users[$uid]) ? $users[$uid] : null;
            if (!$u) continue;
            if ($scope === 'region' && ($region === '' || $u['region'] !== $region)) continue;
            $roi = $a['cap'] > 0 ? $a['pnl'] / $a['cap'] * 100 : 0.0;
            $rows[] = [
                'uid'      => $uid,
                'username' => $u['username'],
                'region'   => $u['region'],
                'n'        => $a['n'],
                'pnl'      => round($a['pnl'], 2),
                'roi'      => round($roi, 2),
                'best'     => round($a['best'] === null ? 0.0 : $a['best'], 2),
                'winrate'  => $a['trades'] > 0 ? (int)round($a['wins'] / $a['trades'] * 100) : 0,
                'lastAt'   => $a['lastAt'],
            ];
        }
        $key = ($metric === 'pnl') ? 'pnl' : (($metric === 'best') ? 'best' : 'roi');
        usort($rows, function ($x, $y) use ($key) {
            $dx = (float)$x[$key]; $dy = (float)$y[$key];
            if (abs($dx - $dy) > 0.0001) return ($dx < $dy) ? 1 : -1;
            if ($x['n'] !== $y['n']) return ($x['n'] < $y['n']) ? 1 : -1;
            if ($x['lastAt'] !== $y['lastAt']) return ($x['lastAt'] < $y['lastAt']) ? 1 : -1;
            return 0;
        });
        return $rows ? $rows[0] : null;
    }

    public static function getChampion($date) {
        $stmt = self::pdo()->prepare('SELECT * FROM champions WHERE date = ?');
        $stmt->execute([(string)$date]);
        $r = $stmt->fetch(PDO::FETCH_ASSOC);
        return $r ?: null;
    }

    public static function setChampion($date, $row) {
        $pdo = self::pdo();
        $sql = (self::$driver === 'mysql')
            ? 'INSERT INTO champions (date,scope,metric,uid,name,pnl,roi,best,winrate,n,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE scope=VALUES(scope),metric=VALUES(metric),uid=VALUES(uid),name=VALUES(name),pnl=VALUES(pnl),roi=VALUES(roi),best=VALUES(best),winrate=VALUES(winrate),n=VALUES(n),updated_at=VALUES(updated_at)'
            : 'INSERT OR REPLACE INTO champions (date,scope,metric,uid,name,pnl,roi,best,winrate,n,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)';
        $pdo->prepare($sql)->execute([
            (string)$date, $row['scope'], $row['metric'], (int)$row['uid'], $row['name'],
            (float)$row['pnl'], (float)$row['roi'], (float)$row['best'], (int)$row['winrate'], (int)$row['n'], now_ms()
        ]);
        return true;
    }
}
