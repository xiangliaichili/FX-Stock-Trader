"""Sync shared H5 into the HarmonyOS ArkTS project and package it.

A signed .hap can only be produced by DevEco Studio / hvigor with a Huawei
signing certificate. When that toolchain is present this script also runs the
real HAP build; otherwise it delivers a ready-to-build project archive.
"""
import hashlib
import os
import pathlib
import shutil
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
PROJ = ROOT / 'platforms' / 'harmony'
APP = ROOT / 'app'
RAW = PROJ / 'entry' / 'src' / 'main' / 'resources' / 'rawfile' / 'app'
DIST = ROOT / 'dist' / 'harmony'


def sync():
    if RAW.exists():
        shutil.rmtree(RAW)
    shutil.copytree(APP, RAW)
    bridge = PROJ / 'harmony-bridge.js'
    if bridge.exists():
        shutil.copy2(bridge, RAW / 'harmony-bridge.js')
        html = RAW / 'index.html'
        text = html.read_text(encoding='utf-8')
        tag = '<script src="harmony-bridge.js"></script>'
        if tag not in text:
            text = text.replace('<script src="game.js"></script>',
                                '<script src="game.js"></script>\n' + tag)
            html.write_text(text, encoding='utf-8')
    media = PROJ / 'entry' / 'src' / 'main' / 'resources' / 'base' / 'media'
    media.mkdir(parents=True, exist_ok=True)
    shutil.copy2(APP / 'icons' / 'icon-192.png', media / 'app_icon.png')
    print('[*] rawfile/app synced:', len(list(RAW.rglob('*'))), 'entries')


def try_hap():
    hvigor = PROJ / 'hvigorw'
    if not hvigor.exists() and not shutil.which('hvigorw'):
        return None
    cmd = ['hvigorw', 'assembleHap', '--mode', 'module', '-p', 'product=default']
    r = subprocess.run(cmd, cwd=str(PROJ), capture_output=True, text=True)
    if r.returncode != 0:
        print('[!] hvigor failed:', (r.stdout + r.stderr)[-500:])
        return None
    haps = list((PROJ / 'entry' / 'build').rglob('*.hap'))
    if not haps:
        return None
    DIST.mkdir(parents=True, exist_ok=True)
    out = DIST / 'FX-PROTOCOL-HarmonyOS-unsigned.hap'
    shutil.copy2(haps[0], out)
    print('[*] HAP:', out)
    return out


def package():
    DIST.mkdir(parents=True, exist_ok=True)
    out = DIST / 'FX-PROTOCOL-HarmonyOS-Project.zip'
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED,
                         compresslevel=6) as z:
        for f in PROJ.rglob('*'):
            if not f.is_file():
                continue
            rel = f.relative_to(PROJ)
            if any(part in ('node_modules', 'oh_modules', 'build', '.cxx')
                   for part in rel.parts):
                continue
            z.write(f, str(rel))
    print('[*] project:', out, '%.2f MB' % (out.stat().st_size / 1024 / 1024))
    return out


if __name__ == '__main__':
    sync()
    hap = try_hap()
    pkg = package()
    print('HARMONY BUILD OK' if hap else 'HARMONY PROJECT READY (HAP needs DevEco signing)')
    print('sha256:', hashlib.sha256(pkg.read_bytes()).hexdigest())
