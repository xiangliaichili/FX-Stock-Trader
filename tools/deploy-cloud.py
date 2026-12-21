#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
deploy-cloud.py —— F/X PROTOCOL 云端服务自动部署与配置工具

职责
====
1. 读取 server/.env.example，生成 server/.env（JWT 密钥随机、端口、CORS、可注册、
   WorkBuddy 端点、DB 路径）。若 .env 已存在则保留已有 JWT_SECRET，仅补全缺失项。
2. 生成/更新 app/cloud.config.js（API_BASE = 公开地址的 /api 路径）。
3. 按 --target 执行部署：
   - docker：docker build -t fx-cloud .（在 server/ 目录），再 docker run 挂载数据卷。
   - node：   cd server && npm install --omit=dev && 启动（后台或提示用 pm2）。
4. --init：仅生成两份配置，不启动任何进程。
5. --status：GET <url>/api/config 做健康检查。

用法
====
  python tools/deploy-cloud.py --target docker --url https://fx.example.com
  python tools/deploy-cloud.py --target node   --url https://fx.example.com
  python tools/deploy-cloud.py --init --url https://fx.example.com
  python tools/deploy-cloud.py --status --url https://fx.example.com
  python tools/deploy-cloud.py --target node --url "" --allow-register false
"""

import argparse
import os
import re
import secrets
import shutil
import subprocess
import sys
import urllib.request
import json

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
SERVER_DIR = os.path.join(PROJECT_ROOT, "server")
APP_DIR = os.path.join(PROJECT_ROOT, "app")
ENV_EXAMPLE = os.path.join(SERVER_DIR, ".env.example")
ENV_PATH = os.path.join(SERVER_DIR, ".env")
CLOUD_CONFIG_PATH = os.path.join(APP_DIR, "cloud.config.js")
DEFAULT_DB_PATH = os.path.join(SERVER_DIR, "data", "app.db")


def log(msg=""):
    print(msg)


def warn(msg):
    print("[\x1b[33m提示\x1b[0m] " + msg)


def die(msg):
    print("[\x1b[31m错误\x1b[0m] " + msg, file=sys.stderr)
    sys.exit(1)


def run_cmd(cmd, cwd=None, check=False):
    """运行命令；返回 (returncode, stdout, stderr)。"""
    log("  $ " + " ".join(cmd) + (("   (cwd=%s)" % cwd) if cwd else ""))
    try:
        proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
        out = (proc.stdout or "") + (proc.stderr or "")
        if out.strip():
            for line in out.strip().splitlines():
                log("    " + line)
        return proc.returncode, out, ""
    except FileNotFoundError as e:
        return 127, "", str(e)


def parse_env(text):
    """极简 .env 解析：返回 dict（忽略注释与空行）。"""
    d = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", line)
        if m:
            d[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return d


def derive_origin(url):
    """从公开地址推导出前端来源（scheme://host[:port]）。"""
    if not url:
        return ""
    u = url.strip()
    if not re.match(r"^https?://", u):
        u = "https://" + u
    m = re.match(r"^(https?://[^/]+)", u)
    return m.group(1) if m else u


def build_env(url, allow_register, wb_client_id, wb_client_secret, db_path):
    """生成 server/.env 内容。"""
    # 读取 .env.example 作为模板（保留注释与默认值）
    template = ""
    if os.path.exists(ENV_EXAMPLE):
        with open(ENV_EXAMPLE, "r", encoding="utf-8") as f:
            template = f.read()

    # 若 .env 已存在，优先保留其 JWT_SECRET 与已有值
    existing = {}
    if os.path.exists(ENV_PATH):
        with open(ENV_PATH, "r", encoding="utf-8") as f:
            existing = parse_env(f.read())

    origin = derive_origin(url)
    cors_origin = origin if origin else "*"

    values = {
        "PORT": "3000",
        "JWT_EXPIRES_IN": "30d",
        "DB_PATH": db_path.replace("\\", "/") if db_path else DEFAULT_DB_PATH.replace("\\", "/"),
        "CORS_ORIGIN": cors_origin,
        "ALLOW_REGISTER": "true" if str(allow_register).lower() == "true" else "false",
        # 端点已内置官方默认值，这里只写可选的覆盖项与凭据
        "WORKBUDDY_CLIENT_ID": wb_client_id or "",
        "WORKBUDDY_CLIENT_SECRET": wb_client_secret or "",
        "WORKBUDDY_SCOPE": "user.profile.readable",
        "WORKBUDDY_REDIRECT_URI": (origin.rstrip("/") + "/api/auth/workbuddy/callback") if origin else "",
        "APP_VERSION": "1.0.0",
    }

    # JWT_SECRET：已存在则复用，否则随机生成 32 字节十六进制
    if existing.get("JWT_SECRET"):
        values["JWT_SECRET"] = existing["JWT_SECRET"]
        log("    （沿用已有 JWT_SECRET）")
    else:
        values["JWT_SECRET"] = secrets.token_hex(32)
        log("    （新生成 JWT_SECRET）")

    # 把模板里已知的键替换为新值，保留其余注释/键
    lines = template.splitlines()
    keys_seen = set()
    out_lines = []
    for line in lines:
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if m and m.group(1) in values:
            key = m.group(1)
            keys_seen.add(key)
            # 保留原行注释风格：用 KEY=VALUE 重写
            out_lines.append("%s=%s" % (key, values[key]))
        else:
            out_lines.append(line)

    # 模板里没有的键，追加到末尾
    for k, v in values.items():
        if k not in keys_seen:
            out_lines.append("%s=%s" % (k, v))

    return "\n".join(out_lines).rstrip() + "\n"


def write_env(url, allow_register, wb_client_id, wb_client_secret, db_path):
    content = build_env(url, allow_register, wb_client_id, wb_client_secret, db_path)
    with open(ENV_PATH, "w", encoding="utf-8") as f:
        f.write(content)
    log("已生成 server/.env")


def write_cloud_config(url):
    api_base = ""
    if url and url.strip():
        u = url.strip()
        if not re.match(r"^https?://", u):
            u = "https://" + u
        api_base = u.rstrip("/") + "/api"
    content = (
        "// ★ 用户只需修改这一处：云端服务地址。留空 '' 则完全走本地（无云端）。\n"
        "// 同源部署（server 托管前端）可把下面 API_BASE 改成 ''；独立前端填完整地址。\n"
        "// WorkBuddy 端点已内置官方默认值，client_id/client_secret 请填在服务端（server/.env）。\n"
        "window.CLOUD_CONFIG = {\n"
        "  API_BASE: '" + api_base + "',     // ← 云端 /api 前缀地址（同源可留空 ''）\n"
        "  WB_LOGIN: true           // 是否允许显示 WorkBuddy 登录（后端配好凭据才真正出现）\n"
        "};\n"
    )
    with open(CLOUD_CONFIG_PATH, "w", encoding="utf-8") as f:
        f.write(content)
    log("已生成 app/cloud.config.js（API_BASE=%s）" % (api_base or "''（本地模式）"))


def deploy_docker(url):
    if not os.path.exists(os.path.join(SERVER_DIR, "Dockerfile")):
        die("未找到 server/Dockerfile，无法以 docker 方式部署。")
    # 构建（build context = server 目录）
    rc, _, _ = run_cmd(["docker", "build", "-t", "fx-cloud", "-f", "Dockerfile", "."], cwd=SERVER_DIR, check=True)
    if rc != 0:
        die("docker build 失败（返回码 %s）。请确认已安装 Docker 且能访问镜像源。" % rc)
    # 数据卷
    db_host = DEFAULT_DB_PATH
    db_parent = os.path.dirname(db_host)
    os.makedirs(db_parent, exist_ok=True)
    # 清理同名旧容器
    run_cmd(["docker", "rm", "-f", "fx-cloud"])
    rc, _, _ = run_cmd([
        "docker", "run", "-d", "--name", "fx-cloud", "-p", "3000:3000",
        "-v", db_host + ":/app/data", "fx-cloud"
    ], check=True)
    if rc != 0:
        die("docker run 失败（返回码 %s）。" % rc)
    log("\n✅ Docker 容器已启动：fx-cloud  (端口 3000)")
    if url:
        log("   访问地址：%s" % url)
    log("   查看日志：docker logs -f fx-cloud")
    log("   停止：    docker stop fx-cloud")


def deploy_node(url):
    log("进入 server 安装依赖（--omit=dev）…")
    if shutil.which("npm") is None:
        warn("未检测到 npm，请先安装 Node.js 与 npm，然后手动执行：")
        log("    cd server && npm install --omit=dev && node server.js")
        return
    rc, _, _ = run_cmd(["npm", "install", "--omit=dev"], cwd=SERVER_DIR, check=True)
    if rc != 0:
        warn("npm install 失败，请手动在 server 目录执行 `npm install --omit=dev` 后启动。")
        log("    启动：cd server && node server.js")
        return
    log("依赖安装完成。启动服务（后台）…")
    # 后台启动
    try:
        if os.name == "nt":
            subprocess.Popen(
                ["node", "server.js"], cwd=SERVER_DIR,
                creationflags=0x00000008,  # DETACHED_PROCESS
                stdout=open(os.path.join(SERVER_DIR, "server.out.log"), "w"),
                stderr=subprocess.STDOUT)
        else:
            subprocess.Popen(
                ["node", "server.js"], cwd=SERVER_DIR,
                stdout=open(os.path.join(SERVER_DIR, "server.out.log"), "w"),
                stderr=subprocess.STDOUT, start_new_session=True)
        log("✅ 服务已在后台启动（日志：server/server.out.log）")
    except Exception as e:
        warn("后台启动失败：%s；请手动执行：" % e)
        log("    cd server && node server.js")
    log("    生产环境推荐使用 pm2：cd server && npm i -g pm2 && pm2 start server.js")


def do_status(url):
    if not url:
        die("--status 需要 --url 指定服务地址。")
    cfg_url = url.rstrip("/") + "/api/config"
    log("健康检查：GET %s" % cfg_url)
    try:
        req = urllib.request.Request(cfg_url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            body = resp.read().decode("utf-8")
            log("HTTP %s" % resp.status)
            try:
                data = json.loads(body)
                log("返回：" + json.dumps(data, ensure_ascii=False))
            except Exception:
                log("返回（非 JSON）：" + body[:200])
    except Exception as e:
        die("健康检查失败：%s" % e)


def main():
    parser = argparse.ArgumentParser(
        description="F/X PROTOCOL 云端服务自动部署与配置工具",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--target", choices=["docker", "node"], help="部署目标：docker 或 node")
    parser.add_argument("--url", default="", help="服务公开地址，如 https://fx.example.com")
    parser.add_argument("--db-path", default="", help="数据库文件路径（默认 server/data/app.db）")
    parser.add_argument("--allow-register", default="true", help="是否开放公开注册 true/false")
    parser.add_argument("--wb-client-id", default="", help="WorkBuddy 开放平台 Client ID")
    parser.add_argument("--wb-client-secret", default="", help="WorkBuddy 开放平台 Client Secret")
    parser.add_argument("--init", action="store_true", help="仅生成 .env 与 cloud.config.js，不启动")
    parser.add_argument("--status", action="store_true", help="GET /api/config 健康检查")
    args = parser.parse_args()

    log("=== F/X PROTOCOL 部署工具 ===")

    if args.status:
        do_status(args.url)
        return

    # 配置生成阶段
    log("\n[1/3] 生成配置")
    write_env(args.url, args.allow_register, args.wb_client_id, args.wb_client_secret, args.db_path)
    write_cloud_config(args.url)

    if args.init:
        log("\n[init] 仅生成配置，未启动任何进程。")
        log("下一步：把 app/ 静态托管（同源）或单独部署前端，并用 --target 部署后端。")
        return

    if not args.target:
        die("请通过 --target docker|node 指定部署方式（或加 --init 仅生成配置）。")

    log("\n[2/3] 部署（target=%s）" % args.target)
    if args.target == "docker":
        deploy_docker(args.url)
    else:
        deploy_node(args.url)

    log("\n[3/3] 收尾")
    log("手动部署步骤摘要：")
    log("  · 后端：cd server && npm install --omit=dev && node server.js（默认端口 3000）")
    log("  · Docker：docker build -t fx-cloud server/ && docker run -d -p 3000:3000 -v <db>:/app/data fx-cloud")
    log("  · 前端：把 app/ 目录托管到任意静态服务器；同源时 API_BASE 留空，跨域时填入 <url>/api")
    log("  · 客户端唯一需要改的文件：app/cloud.config.js 的 API_BASE")
    log("下一步：")
    log("  1) 打开前端，确认右上角/大厅出现云端账号入口（仅当 API_BASE 非空）")
    log("  2) 注册一个账号，验证进度/战绩/账本/设置能否跨设备同步")
    log("  3) 生产环境建议把 ALLOW_REGISTER 设为 false，改用 WorkBuddy 或手动建号")


if __name__ == "__main__":
    main()
