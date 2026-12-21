#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
package-php.py —— 打一个可上传到宝塔共享主机的整包

把 app/ 的全部前端资源（index.html / game.js / style.css / sw.js / manifest.webmanifest /
cloud.config.js / cloud.js / pwa.css / audio / icons ...）与 php-server/api/ 文件夹合并，
输出到 dist-php/fx-php.zip。

zip 内的站点根目录结构：
    index.html
    game.js
    style.css
    sw.js
    manifest.webmanifest
    cloud.config.js
    cloud.js
    pwa.css
    audio/...
    icons/...
    api/index.php, api/config.php, api/lib/..., api/data/.htaccess, api/.htaccess ...

用法：
    python tools/package-php.py
    python tools/package-php.py --out dist-php/custom.zip
"""

import argparse
import os
import re
import sys
import zipfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
APP_DIR = os.path.join(PROJECT_ROOT, "app")
API_DIR = os.path.join(PROJECT_ROOT, "php-server", "api")
DEFAULT_OUT = os.path.join(PROJECT_ROOT, "dist-php", "fx-php.zip")

# 需要排除的目录名
EXCLUDE_DIRS = {"node_modules", ".git", "__pycache__", ".idea", ".vscode"}
# 需要排除的文件名 / 后缀（云同步无关的临时文件、数据库、环境文件）
EXCLUDE_FILES = {".DS_Store", ".env"}
EXCLUDE_EXTS = {".db", ".db-journal", ".log", ".tmp", ".map"}


def log(msg=""):
    print(msg)


def die(msg):
    print("[\x1b[31m错误\x1b[0m] " + msg, file=sys.stderr)
    sys.exit(1)


def is_excluded_file(name):
    if name in EXCLUDE_FILES:
        return True
    low = name.lower()
    for ext in EXCLUDE_EXTS:
        if low.endswith(ext):
            return True
    return False


def collect_app_files():
    """返回 [(绝对路径, arcname)]，arcname 为相对 app/ 的路径。"""
    items = []
    if not os.path.isdir(APP_DIR):
        die("找不到 app/ 目录：%s" % APP_DIR)
    for root, dirs, files in os.walk(APP_DIR):
        # 原地过滤目录，避免进入被排除目录
        dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS]
        for f in files:
            if is_excluded_file(f):
                continue
            abs_path = os.path.join(root, f)
            rel = os.path.relpath(abs_path, APP_DIR).replace(os.sep, "/")
            items.append((abs_path, rel))
    return items


def collect_api_files():
    """返回 [(绝对路径, 'api/xxx')]。"""
    items = []
    if not os.path.isdir(API_DIR):
        die("找不到 php-server/api/ 目录：%s" % API_DIR)
    for root, dirs, files in os.walk(API_DIR):
        dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS]
        for f in files:
            if is_excluded_file(f):
                continue
            abs_path = os.path.join(root, f)
            rel = os.path.relpath(abs_path, API_DIR).replace(os.sep, "/")
            items.append((abs_path, "api/" + rel))
    return items


def main():
    parser = argparse.ArgumentParser(
        description="生成可上传到宝塔共享主机的 PHP 整包 (app + api)",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default=DEFAULT_OUT, help="输出 zip 路径（默认 dist-php/fx-php.zip）")
    args = parser.parse_args()

    log("=== F/X PROTOCOL —— PHP 整包打包 ===")
    log("app 目录：%s" % APP_DIR)
    log("api 目录：%s" % API_DIR)

    app_items = collect_app_files()
    api_items = collect_api_files()
    all_items = app_items + api_items

    if not app_items:
        die("app/ 下没有可打包的文件。")
    if not api_items:
        die("php-server/api/ 下没有可打包的文件。")

    out_path = os.path.abspath(args.out)
    out_dir = os.path.dirname(out_path)
    if out_dir and not os.path.isdir(out_dir):
        os.makedirs(out_dir, exist_ok=True)

    # 写 zip（覆盖旧的）
    # 注意：包内的 cloud.config.js 要改写 API_BASE 为 PHP 查询式入口，
    # 否则解压后前端会以为"没有云端"（源码里的默认值是空字符串，适合 Node 同源部署）。
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as z:
        for abs_path, arcname in all_items:
            if arcname == "cloud.config.js":
                with open(abs_path, "r", encoding="utf-8") as f:
                    txt = f.read()
                txt = re.sub(r"^(\s*API_BASE\s*:\s*)'[^']*'", r"\1'/api/index.php'", txt, count=1, flags=re.M)
                z.writestr(arcname, txt.encode("utf-8"))
            else:
                z.write(abs_path, arcname)

    # 统计
    size = os.path.getsize(out_path)
    with zipfile.ZipFile(out_path, "r") as z:
        entries = z.namelist()

    log("")
    log("✅ 已生成：%s" % out_path)
    log("   大小：%.2f KB (%d 字节)" % (size / 1024.0, size))
    log("   条目数：%d" % len(entries))

    # 顶层结构预览
    tops = set()
    for name in entries:
        top = name.split("/")[0]
        if top:
            tops.add(top + ("/" if "/" in name else ""))
    log("   顶层结构：")
    for t in sorted(tops):
        log("     - " + t)

    # 关键校验
    required = ["index.html", "game.js", "cloud.config.js", "api/index.php", "api/config.php"]
    missing = [r for r in required if r not in entries]
    if missing:
        log("   \x1b[33m[警告] 缺少关键条目：%s\x1b[0m" % ", ".join(missing))
    else:
        log("   关键条目齐全：index.html / api/index.php / api/config.php 等均在。")

    log("")
    log("   包内 cloud.config.js 的 API_BASE 已写成 '/api/index.php'（PHP 模式开箱可用）。")
    log("")
    log("下一步：把本 zip 上传到宝塔站点根目录并解压，确保 index.html 与 api/ 在同一层；")
    log("        然后按 php-server/README-php.md 确认 api/config.php 的 jwt_secret。")


if __name__ == "__main__":
    main()
