#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
setup-env.py —— 非系统盘（绝不 C 盘）SDK 自动下载工具

读取 tools/env.config.json，把所需的构建 SDK（NSIS / Gradle / Android SDK /
微信开发者工具）下载或解压到「非系统盘」的根目录（默认 D:/fx-sdk）。

设计要点
========
1. 目标根目录优先级：环境变量 FX_SDK_HOME > 默认 D:/fx-sdk（若 D 盘存在）。
2. ★ 硬性约束：最终根目录一旦落在 C: 盘，立即报错退出，绝不写入系统盘。
3. 每个 SDK 先用 env.config.json 里的 local（本地缓存相对路径）若已存在则优先
   解压/复制，否则从 url 下载（带进度条）再解压。
4. 用 marker（解压后应存在的特征文件/目录）判断是否已安装，已安装则跳过。
5. .zip 用 zipfile 解压；.exe（NSIS/微信开发者工具）默认只复制到 dest 并提示
   用户手动安装（可谨慎尝试静默 /S，本脚本默认不自动运行安装程序）。

用法
====
  python tools/setup-env.py                # 执行下载/解压
  python tools/setup-env.py --check        # 只报告 缺/全，不下载
  python tools/setup-env.py --dry-run      # 只打印将做什么
  python tools/setup-env.py --list         # 列出配置的 SDK
  python tools/setup-env.py --target E:/fx-sdk   # 覆盖根目录（必须非 C 盘）
"""

import argparse
import json
import os
import sys
import shutil
import zipfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(SCRIPT_DIR, "env.config.json")


def log(msg):
    print(msg)


def die(msg):
    print("[\x1b[31m错误\x1b[0m] " + msg, file=sys.stderr)
    sys.exit(1)


def detect_root(override=None):
    """确定 SDK 根目录；落在 C 盘则直接报错退出。"""
    if override:
        root = os.path.abspath(override)
    else:
        env = os.environ.get("FX_SDK_HOME")
        if env:
            root = os.path.abspath(env)
        else:
            # 优先 D:/fx-sdk；若 D 盘不存在则探测第一个非 C 的固定盘
            d = "D:/fx-sdk"
            if os.path.isdir("D:/") or os.path.isdir("D:\\"):
                root = os.path.abspath(d)
            else:
                found = None
                for letter in "EFGHIJKLMNOPQRSTUVWXYZ":
                    p = letter + ":/fx-sdk"
                    if os.path.isdir(letter + ":/") or os.path.isdir(letter + ":\\"):
                        found = os.path.abspath(p)
                        break
                root = found if found else os.path.abspath("D:/fx-sdk")

    # ★ 严禁写入 C 盘
    if os.name == "nt":
        drive = os.path.splitdrive(root)[0].upper()
        if drive == "C:":
            die("目标路径落在 C: 盘（%s）。严禁向系统盘写入 SDK，请设置 FX_SDK_HOME "
                "或通过 --target 指定一个非 C 盘路径。" % root)
    else:
        # 类 Unix 下避免直接写入根或系统目录
        if root in ("/", "/usr", "/opt", "/System") or root.startswith("/System/"):
            die("目标路径 %s 受保护，禁止写入。请通过 --target 指定一个安全目录。" % root)

    return root


def load_config():
    if not os.path.exists(CONFIG_PATH):
        die("找不到配置文件：%s" % CONFIG_PATH)
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        die("读取配置失败：%s" % e)


def ensure_dir(p):
    if not os.path.isdir(p):
        os.makedirs(p, exist_ok=True)


def marker_exists(root, marker):
    return os.path.exists(os.path.join(root, marker))


def local_path(local):
    """local 是相对 scripts 目录的缓存路径。"""
    return os.path.join(SCRIPT_DIR, local) if local else None


def download_with_progress(url, dest_path):
    """下载文件并显示简单进度条。"""
    import urllib.request

    try:
        req = urllib.request.Request(url, headers={"User-Agent": "fx-setup-env/1.0"})
        with urllib.request.urlopen(req) as resp:
            total = int(resp.headers.get("Content-Length", 0) or 0)
            downloaded = 0
            chunk = 64 * 1024
            with open(dest_path, "wb") as out:
                while True:
                    buf = resp.read(chunk)
                    if not buf:
                        break
                    out.write(buf)
                    downloaded += len(buf)
                    if total:
                        pct = int(downloaded * 50 / total)
                        sys.stdout.write("\r    [%s%s] %d/%d KB" % (
                            "#" * pct, "-" * (50 - pct), downloaded // 1024, total // 1024))
                        sys.stdout.flush()
            sys.stdout.write("\n")
    except Exception as e:
        # 清理半成品
        if os.path.exists(dest_path):
            try:
                os.remove(dest_path)
            except Exception:
                pass
        raise RuntimeError("下载失败：%s" % e)


def extract_zip(zip_path, dest_root):
    """解压 zip 到 dest_root。返回是否成功。"""
    try:
        with zipfile.ZipFile(zip_path, "r") as z:
            z.extractall(dest_root)
        return True
    except Exception as e:
        raise RuntimeError("解压失败：%s" % e)


def install_sdk(sdk, root, check_only, dry_run):
    name = sdk.get("name", "?")
    dest_rel = sdk.get("dest", name)
    dest_abs = os.path.join(root, dest_rel)
    marker = sdk.get("marker", "")
    is_exe = bool(sdk.get("exe", False))
    url = sdk.get("url", "")
    loc = local_path(sdk.get("local", ""))

    log("\n• %s  →  %s" % (name, dest_abs))

    # 已安装？
    if marker_exists(root, marker):
        log("    [已安装] 特征文件存在，跳过。")
        return True

    if check_only:
        log("    [缺失] 未检测到特征文件，需要安装。")
        return False

    if dry_run:
        if loc and os.path.exists(loc):
            log("    [演练] 将解压本地缓存 %s 到 %s" % (loc, dest_abs))
        else:
            log("    [演练] 将从 %s 下载并安装到 %s" % (url or "(无 url)", dest_abs))
        return False

    # 优先本地缓存
    src = loc if (loc and os.path.exists(loc)) else None
    if src:
        log("    使用本地缓存：%s" % src)
    else:
        if not url:
            log("    [跳过] 无 url 且无本地缓存，无法安装（请补充 env.config.json 的 url 或本地缓存）。")
            return False
        ensure_dir(os.path.dirname(dest_abs))
        tmp = dest_abs + ".download.tmp"
        log("    下载中：%s" % url)
        try:
            download_with_progress(url, tmp)
        except Exception as e:
            log("    " + str(e))
            return False
        src = tmp

    try:
        if is_exe:
            # .exe 安装包：只复制，不自动运行（避免不可预期的静默安装）
            ensure_dir(dest_abs)
            target_exe = os.path.join(dest_abs, os.path.basename(src))
            shutil.copyfile(src, target_exe)
            log("    已复制安装包到：%s" % target_exe)
            log("    （请手动运行该安装包完成安装；如需静默安装可尝试在其上执行 /S）")
        else:
            ensure_dir(dest_abs)
            extract_zip(src, dest_abs)
            log("    解压完成。")
    except Exception as e:
        log("    " + str(e))
        return False
    finally:
        # 清理临时下载文件（本地缓存保留）
        if src and src.endswith(".download.tmp") and os.path.exists(src):
            try:
                os.remove(src)
            except Exception:
                pass

    # 再次确认
    if marker_exists(root, marker):
        log("    [完成] 特征文件已就位。")
        return True
    else:
        log("    [待确认] 解压完成但未出现特征文件（%s），可能需要额外步骤，请检查。" % marker)
        return False


def main():
    parser = argparse.ArgumentParser(
        description="非系统盘（绝不 C 盘）SDK 自动下载工具",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="只报告 缺/全，不下载")
    parser.add_argument("--dry-run", action="store_true", help="只打印将做什么，不实际执行")
    parser.add_argument("--list", action="store_true", help="列出配置的 SDK")
    parser.add_argument("--target", default=None, help="覆盖 SDK 根目录（必须非 C 盘）")
    args = parser.parse_args()

    config = load_config()
    root = detect_root(args.target)

    if args.list:
        log("配置的 SDK（根目录：%s）：" % root)
        for s in config.get("sdks", []):
            log("  - %s  (%s)%s" % (
                s.get("name"), s.get("url", "(无)"), "  [exe]" if s.get("exe") else ""))
        return

    log("SDK 根目录：%s" % root)
    if args.check:
        log("模式：仅检查（--check）")
    elif args.dry_run:
        log("模式：演练（--dry-run）")
    else:
        ensure_dir(root)
        log("模式：安装")

    ok_count = 0
    total = 0
    for sdk in config.get("sdks", []):
        total += 1
        if install_sdk(sdk, root, args.check, args.dry_run):
            ok_count += 1

    log("\n==== 汇总 ====")
    log("根目录：%s" % root)
    log("SDK：%d/%d 已就绪" % (ok_count, total))

    # 提示导出 FXBUILD_ROOT
    root_display = root.replace("\\", "/")
    log("\n请在构建前导出根目录环境变量：")
    if os.name == "nt":
        log("    set FXBUILD_ROOT=%s" % root_display)
    else:
        log("    export FXBUILD_ROOT=%s" % root_display)

    if not args.check and not args.dry_run and ok_count < total:
        log("\n提示：部分 SDK 未完全就绪，请根据上方说明手动补全；本工具绝不向 C 盘写入任何内容。")


if __name__ == "__main__":
    main()
