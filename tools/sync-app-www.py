#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
sync-app-www.py —— 把网页端（app/）的界面与云同步层同步到各原生端内嵌的 www 目录。

背景：Android / iOS / 手机壳里的页面是 app/ 的一份副本，加了新界面（排行榜、登录浮层）
后必须同步过去，重新构建安装包才看得到。

做的事：
  1. 复制 app/ 的静态资源到各端 www（game.js / style.css / cloud.js / sw.js / icons / audio ...）
  2. 生成各端专用的 cloud.config.js：API_BASE 写成**绝对地址**（App 内是 file:// 页面，
     相对路径 /api 会指向本地文件系统）
  3. index.html 以 app/index.html 为基准，并把该端特有的桥脚本引用补回去
  4. 补网络权限：Android 明文 HTTP（usesCleartextTraffic）+ iOS ATS（NSAllowsArbitraryLoads）

用法：
    python tools/sync-app-www.py
    python tools/sync-app-www.py --api https://你的域名/api/index.php
    python tools/sync-app-www.py --dry-run
"""

import argparse
import os
import shutil
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPT_DIR)
APP = os.path.join(ROOT, "app")

# 目标 www 目录 → 该端特有的桥脚本（None 表示没有）
TARGETS = [
    ("platforms/android/app/src/main/assets/www", "fx-android-bridge.js"),
    ("platforms/ios/FXProtocol/www", None),
    ("platforms/mobile/www", "native-bridge.js"),
]

COPY_FILES = [
    "index.html", "game.js", "style.css", "pwa.css", "sw.js",
    "manifest.webmanifest", "cloud.js",
]
COPY_DIRS = ["icons", "audio"]

CONFIG_TPL = """// 由 tools/sync-app-www.py 生成：App 内是 file:// 页面，必须用绝对地址。
window.CLOUD_CONFIG = {
  API_BASE: '%s',
  WB_LOGIN: true    // 最终以后端 /auth/workbuddy/status 为准
};
"""


def log(msg=""):
    print(msg)


def write_text(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def build_index(extra_script):
    """以 app/index.html 为基准，必要时补回该端的桥脚本引用。"""
    with open(os.path.join(APP, "index.html"), "r", encoding="utf-8") as f:
        html = f.read()
    if extra_script:
        tag = '<script src="%s"></script>' % extra_script
        if tag not in html:
            anchor = '<script src="game.js"></script>'
            if anchor in html:
                html = html.replace(anchor, anchor + "\n" + tag, 1)
            else:
                html = html.replace("</body>", tag + "\n</body>", 1)
    return html


def sync_target(rel_dir, bridge, api_base, dry):
    dst = os.path.join(ROOT, rel_dir)
    if not os.path.isdir(dst):
        log("  跳过（目录不存在）：%s" % rel_dir)
        return False
    log("  → %s" % rel_dir)

    for name in COPY_FILES:
        src = os.path.join(APP, name)
        if not os.path.isfile(src):
            log("    缺少源文件：%s" % name)
            continue
        if name == "index.html":
            if dry:
                continue
            write_text(os.path.join(dst, name), build_index(bridge))
        else:
            if dry:
                continue
            shutil.copy2(src, os.path.join(dst, name))

    for d in COPY_DIRS:
        src = os.path.join(APP, d)
        if not os.path.isdir(src):
            continue
        if dry:
            continue
        for root, _dirs, files in os.walk(src):
            rel = os.path.relpath(root, src)
            out = os.path.join(dst, d) if rel == "." else os.path.join(dst, d, rel)
            os.makedirs(out, exist_ok=True)
            for f in files:
                shutil.copy2(os.path.join(root, f), os.path.join(out, f))

    # 各端专用配置：绝对 API 地址 + 桥脚本引用
    if not dry:
        write_text(os.path.join(dst, "cloud.config.js"), CONFIG_TPL % api_base)
    log("    cloud.config.js → API_BASE = %s" % api_base)
    return True


def patch_android_cleartext(dry):
    p = os.path.join(ROOT, "platforms/android/app/src/main/AndroidManifest.xml")
    if not os.path.isfile(p):
        return
    with open(p, "r", encoding="utf-8") as f:
        s = f.read()
    if "usesCleartextTraffic" in s:
        log("  AndroidManifest：已允许明文 HTTP，跳过")
        return
    s2 = s.replace('<application\n        android:allowBackup="true"',
                   '<application\n        android:usesCleartextTraffic="true"\n        android:allowBackup="true"', 1)
    if s2 == s:
        s2 = s.replace("<application ", '<application android:usesCleartextTraffic="true" ', 1)
    if s2 == s:
        log("  AndroidManifest：未找到 <application> 标签，跳过")
        return
    if not dry:
        write_text(p, s2)
    log("  AndroidManifest：已允许明文 HTTP（云端用 http 时必须）")


def patch_ios_ats(dry):
    p = os.path.join(ROOT, "platforms/ios/FXProtocol/Info.plist")
    if not os.path.isfile(p):
        return
    with open(p, "r", encoding="utf-8") as f:
        s = f.read()
    if "NSAppTransportSecurity" in s:
        log("  Info.plist：已配置 ATS，跳过")
        return
    block = ("\t<key>NSAppTransportSecurity</key>\n"
             "\t<dict>\n"
             "\t\t<key>NSAllowsArbitraryLoads</key>\n"
             "\t\t<true/>\n"
             "\t</dict>\n")
    s2 = s.replace("<dict>\n", "<dict>\n" + block, 1)
    if s2 == s:
        log("  Info.plist：插入失败，跳过")
        return
    if not dry:
        write_text(p, s2)
    log("  Info.plist：已允许非 HTTPS 请求（云端用 http 时必须）")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://154-222-30-146.sslip.io/api/index.php",
                    help="后端接口绝对地址（默认线上地址）")
    ap.add_argument("--dry-run", action="store_true", help="只打印，不写文件")
    args = ap.parse_args()

    log("同步网页端到各原生端 www …")
    for rel, bridge in TARGETS:
        sync_target(rel, bridge, args.api, args.dry_run)

    log("补网络权限 …")
    patch_android_cleartext(args.dry_run)
    patch_ios_ats(args.dry_run)
    log("完成。重新构建安装包后，App 内即带排行榜。")


if __name__ == "__main__":
    sys.exit(main())
