"""Assemble a ready-to-run Windows portable app from the Electron runtime zip.

Output: dist/windows/FX-PROTOCOL-win32-x64/  (double-click 'FX PROTOCOL.exe')
This avoids electron-builder/npm, which is unavailable in this environment.
"""
import json
import pathlib
import shutil
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
ZIP = ROOT / 'dist/windows/electron-runtime.zip'
OUT = ROOT / 'dist/windows/FX-PROTOCOL-win32-x64'
SRC = ROOT / 'app'
SKIP = {'sw.js'}   # local HTTP shell already serves everything; skip SW caching

if not ZIP.exists():
    raise SystemExit('missing runtime zip: ' + str(ZIP))

if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)
with zipfile.ZipFile(ZIP) as z:
    z.extractall(OUT)

app_dir = OUT / 'resources' / 'app'
if app_dir.exists():
    shutil.rmtree(app_dir)
app_dir.mkdir(parents=True)

for item in SRC.iterdir():
    if item.name in SKIP:
        continue
    dst = app_dir / item.name
    if item.is_dir():
        shutil.copytree(item, dst)
    else:
        shutil.copy2(item, dst)

shutil.copy2(ROOT / 'platforms/windows/main.js', app_dir / 'main.js')
(app_dir / 'package.json').write_text(json.dumps({
    'name': 'fx-protocol',
    'version': '1.0.0',
    'productName': 'F/X PROTOCOL',
    'description': 'F/X PROTOCOL 模拟外汇交易终端',
    'main': 'main.js'
}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

old_exe = OUT / 'electron.exe'
new_exe = OUT / 'FX PROTOCOL.exe'
if old_exe.exists():
    if new_exe.exists():
        new_exe.unlink()
    old_exe.rename(new_exe)

# Ship a compact launcher beside the exe (icon is applied at runtime by BrowserWindow).
launcher = OUT / '启动 F-X PROTOCOL.bat'
launcher.write_text('@echo off\r\nstart "" "%~dp0FX PROTOCOL.exe"\r\n', encoding='ascii')

print('portable app ->', OUT)
print('exe          ->', new_exe)
print('size         ->', round(sum(f.stat().st_size for f in OUT.rglob('*') if f.is_file()) / 1024 / 1024, 1), 'MB')
