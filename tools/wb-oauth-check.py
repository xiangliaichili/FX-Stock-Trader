#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy OAuth 2.1 配置自检工具（只用标准库，无需 pip 安装）

它做四件事：
  1) 读取并解析 server/.env（Node）或 php-server/api/config.php（PHP）里的 WorkBuddy 配置；
  2) 检查四个官方端点是否可达；
  3) 打印「必须原样登记到开放平台」的 OAuth 回调地址（这里写错是 90% 的失败原因）；
  4) 可选：直接问已部署的后端 /auth/workbuddy/status，确认按钮真的会被打开。

⚠️ 说明：client_id / client_secret 是否正确，平台只在「真正走一次授权码流程」时才判定
   （拿假 code 试探会先返回 invalid_grant，与凭据对错无关），所以本脚本不伪造"凭据有效"的结论，
   只保证配置、地址、端点、后端开关这四件事没问题。

用法：
    python tools/wb-oauth-check.py                       # 读 server/.env
    python tools/wb-oauth-check.py --php                 # 读 php-server/api/config.php
    python tools/wb-oauth-check.py --origin http://154-222-30-146.sslip.io
    python tools/wb-oauth-check.py --live http://154-222-30-146.sslip.io   # 顺带问后端状态
"""

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://www.workbuddy.cn"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

C_OK = "\033[32m"
C_WARN = "\033[33m"
C_ERR = "\033[31m"
C_DIM = "\033[2m"
C_END = "\033[0m"


def tint(text, color):
    if os.environ.get("NO_COLOR"):
        return text
    return color + text + C_END


def read_env(path):
    out = {}
    if not os.path.exists(path):
        return out
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k:
                out[k] = v
    return out


def read_php_config(path):
    """从 PHP 配置里抠 workbuddy 段的值（不执行 PHP，纯正则）。"""
    if not os.path.exists(path):
        return {}
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        src = f.read()
    m = re.search(r"'workbuddy'\s*=>\s*\[(.*?)\n\s*\],", src, re.S)
    block = m.group(1) if m else src
    out = {}
    for key in ("base", "client_id", "client_secret", "scope", "redirect_uri",
                "authorize_url", "token_url", "userinfo_url", "app_origin"):
        mm = re.search(
            r"'" + key + r"'\s*=>\s*(?:getenv\('[A-Z_]+'\)\s*\?:\s*)?'([^']*)'", block)
        if mm:
            out[key] = mm.group(1)
    return out


def http(url, method="GET", data=None, headers=None, timeout=20):
    headers = headers or {}
    body = None
    if data is not None:
        body = urllib.parse.urlencode(data).encode()
        headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=body, headers=headers, method=method)

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None

    op = urllib.request.build_opener(NoRedirect)
    try:
        r = op.open(req, timeout=timeout)
        return r.status, dict(r.headers), r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, {}, str(e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--php", action="store_true", help="读取 php-server/api/config.php")
    ap.add_argument("--origin", default="", help="站点对外地址，例如 http://1.2.3.4")
    ap.add_argument("--live", default="", help="已部署的后端地址，用于确认按钮是否真的开启")
    args = ap.parse_args()

    if args.php:
        cfg = read_php_config(os.path.join(ROOT, "php-server", "api", "config.php"))
        cid = cfg.get("client_id", "")
        csec = cfg.get("client_secret", "")
        scope = cfg.get("scope") or "user.profile.readable"
        redirect_uri = cfg.get("redirect_uri", "")
        src_desc = "php-server/api/config.php"
    else:
        cfg = read_env(os.path.join(ROOT, "server", ".env"))
        if not cfg:
            cfg = read_env(os.path.join(ROOT, "server", ".env.example"))
        cid = cfg.get("WORKBUDDY_CLIENT_ID", "")
        csec = cfg.get("WORKBUDDY_CLIENT_SECRET", "")
        scope = cfg.get("WORKBUDDY_SCOPE") or "user.profile.readable"
        redirect_uri = cfg.get("WORKBUDDY_REDIRECT_URI", "")
        src_desc = "server/.env"

    origin = args.origin.rstrip("/") or "http://localhost:3000"
    if not redirect_uri:
        redirect_uri = (origin + "/api/wb-callback.php") if args.php \
            else (origin + "/api/auth/workbuddy/callback")

    print(tint("· 配置来源：", C_DIM) + src_desc)
    print("  client_id     = " + (cid or tint("(空)", C_WARN)))
    print("  client_secret = " + (("已填 %d 位" % len(csec)) if csec else tint("(空)", C_WARN)))
    print("  scope         = " + scope)
    print(tint("  ★ 开放平台要登记的回调地址：", C_WARN) + redirect_uri)
    print("")

    problems = []

    print("[1/3] 检查官方端点连通性 …")
    endpoints = [
        ("授权", BASE + "/openapi/v2/authorize"),
        ("令牌", BASE + "/openapi/v2/token"),
        ("资料", BASE + "/openapi/v2/user/profile"),
    ]
    for name, url in endpoints:
        code, _h, _b = http(url, "GET")
        if code == 0:
            problems.append("%s端点不可达（网络/代理问题）" % name)
            print(tint("  ✗ %s %s 不可达" % (name, url), C_ERR))
        elif code == 404:
            problems.append("%s端点 404（地址可能变更）" % name)
            print(tint("  ✗ %s %s → 404" % (name, url), C_ERR))
        else:
            # 401/405/302 都属正常：说明服务在线且做了鉴权
            print(tint("  ✓ %s端点在线" % name, C_OK) + tint("（HTTP %d）" % code, C_DIM))

    print("[2/3] 检查凭据是否填写 …")
    if not cid or not csec:
        problems.append("client_id / client_secret 未填写")
        print(tint("  ✗ 未填写：前端不会出现 WorkBuddy 按钮", C_ERR))
        print("    获取：https://open.workbuddy.cn → 登录并入驻 → 创建应用（Buddy 应用）")
        print("    创建时把上面那个「回调地址」原样粘贴，scope 勾选 " + scope)
    else:
        print(tint("  ✓ 两个值都已填写", C_OK) + tint("（是否被平台接受，只能靠实际登录一次确认）", C_DIM))

    print("[3/3] 检查已部署后端是否开关已打开 …")
    if args.live:
        live = args.live.rstrip("/")
        st_url = live + "/api/index.php?r=auth/workbuddy/status"
        code, _h, body = http(st_url)
        if code != 200:
            st_url = live + "/api/auth/workbuddy/status"
            code, _h, body = http(st_url)
        try:
            j = json.loads(body)
        except Exception:
            j = None
        if code == 200 and j and j.get("data"):
            d = j["data"]
            if d.get("enabled"):
                print(tint("  ✓ 后端已启用 WorkBuddy 登录", C_OK))
                print("    回调地址 = " + str(d.get("redirectUri")))
                if d.get("redirectUri") and d["redirectUri"] != redirect_uri:
                    print(tint("    ! 与本地配置不一致，请以后端这份为准登记到开放平台", C_WARN))
            else:
                problems.append("后端返回 enabled=false")
                print(tint("  ✗ 后端 enabled=false：凭据没生效，检查是否已重启/上传新配置", C_ERR))
        else:
            problems.append("无法读取后端状态")
            print(tint("  ? 读取失败（HTTP %s）：%s" % (code, (body or "")[:160]), C_WARN))
    else:
        print(tint("  跳过（加 --live https://你的域名 可检查）", C_DIM))

    print("")
    if problems:
        print(tint("发现 %d 个问题：" % len(problems), C_ERR))
        for p in problems:
            print("  - " + p)
        return 1
    print(tint("配置层面全部就绪。", C_OK) +
          " 真正的验证方式：点一次「使用 WorkBuddy 登录」并完成授权。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
