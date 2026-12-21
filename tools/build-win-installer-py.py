"""Build a single-file Setup.exe when NSIS is unavailable.

PyInstaller embeds a compressed payload.zip (the Electron portable build) into
the installer executable. The result installs/uninstalls like a normal Windows
app: shortcuts, HKCU uninstall registry entry, and a working Uninstall.exe.
"""
import os
import pathlib
import shutil
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
BUILD_ROOT = pathlib.Path(os.environ.get(
    'FXBUILD_ROOT', r'C:\Users\lenovo\fxbuild'))
PORTABLE = ROOT / 'dist' / 'windows' / 'FX-PROTOCOL-win32-x64'
STAGE = BUILD_ROOT / 'setup-stage'
DIST = ROOT / 'dist' / 'windows'
OUT = DIST / 'FX-PROTOCOL-Setup-x64.exe'


def main():
    if not PORTABLE.exists():
        print('FAILED: portable build missing:', PORTABLE)
        sys.exit(1)
    if STAGE.exists():
        shutil.rmtree(STAGE)
    STAGE.mkdir(parents=True)

    payload = STAGE / 'payload.zip'
    print('[*] packing payload')
    with zipfile.ZipFile(payload, 'w', compression=zipfile.ZIP_DEFLATED,
                         compresslevel=6) as z:
        for f in PORTABLE.rglob('*'):
            if f.is_file():
                z.write(f, str(f.relative_to(PORTABLE)))
    print('    payload %.2f MB' % (payload.stat().st_size / 1024 / 1024))

    print('[*] compiling installer (PyInstaller one-file)')
    cmd = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean',
           '--onefile', '--console', '--name', 'FXSetup',
           '--distpath', str(STAGE / 'dist'),
           '--workpath', str(STAGE / 'build'),
           '--specpath', str(STAGE),
           '--add-data', '%s;.' % payload,
           str(ROOT / 'tools' / 'win-installer' / 'installer.py')]
    r = subprocess.run(cmd, cwd=str(STAGE), capture_output=True, text=True)
    if r.returncode != 0:
        print((r.stdout + r.stderr)[-3000:])
        print('FAILED: PyInstaller exit', r.returncode)
        sys.exit(1)

    built = STAGE / 'dist' / 'FXSetup.exe'
    if not built.exists():
        print('FAILED: setup executable not produced')
        sys.exit(1)
    DIST.mkdir(parents=True, exist_ok=True)
    shutil.copy2(built, OUT)
    print('SETUP:', OUT)
    print('size: %.2f MB' % (OUT.stat().st_size / 1024 / 1024))
    print('WINDOWS SETUP BUILD OK')


if __name__ == '__main__':
    main()
