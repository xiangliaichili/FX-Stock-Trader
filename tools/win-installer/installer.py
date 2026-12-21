# -*- coding: utf-8 -*-
"""Self-contained Windows installer for FX PROTOCOL.

The Electron portable build is embedded as payload.zip inside a PyInstaller
one-file executable. Installs to %LOCALAPPDATA%\\FX Protocol by default,
creates desktop / start-menu shortcuts, writes a standard HKCU uninstall entry
and drops a working Uninstall.exe.

  Setup.exe [/S] [/D=<install dir>]
  Uninstall.exe /uninstall
"""
import io
import os
import pathlib
import shutil
import subprocess
import sys
import zipfile

APPNAME = 'FX PROTOCOL'
VERSION = '1.0.0'
EXE_NAME = 'FX PROTOCOL.exe'
APP_KEY = r'Software\FXProtocol'
UNINSTALL_KEY = r'Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol'


def log(msg):
    print(msg, flush=True)


def payload_path():
    base = pathlib.Path(getattr(sys, '_MEIPASS', str(pathlib.Path(__file__).resolve().parent)))
    p = base / 'payload.zip'
    if not p.exists():
        p = pathlib.Path(os.environ.get('FX_PAYLOAD', str(p)))
    if not p.exists():
        raise RuntimeError('installer payload missing')
    return p


def default_dir():
    return pathlib.Path(os.environ.get('LOCALAPPDATA', str(pathlib.Path.home()))) / 'FX Protocol'


def parse_args():
    args = sys.argv[1:]
    silent = any(a.lower() in ('/s', '-s', '--silent') for a in args)
    uninstall = any(a.lower() in ('/uninstall', '-u', '--uninstall') for a in args)
    target = None
    for a in args:
        low = a.lower()
        if low.startswith('/d=') or low.startswith('--dir='):
            target = a.split('=', 1)[1].strip('"')
    return silent, uninstall, target


def powershell(script):
    fd, name = None, None
    import tempfile
    with tempfile.NamedTemporaryFile('w', suffix='.ps1', delete=False,
                                     encoding='utf-8-sig') as f:
        f.write(script)
        name = f.name
    try:
        r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                            '-File', name], capture_output=True, text=True)
        if r.returncode != 0:
            log('[warn] powershell: ' + (r.stderr or r.stdout)[:300])
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass


def shortcuts(installdir, remove=False):
    exe = str(installdir / EXE_NAME)
    icon = str(installdir / 'resources' / 'app' / 'icons' / 'fx.ico')
    if remove:
        powershell('''
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $desktop 'FX PROTOCOL.lnk')
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $programs 'FX PROTOCOL\\FX PROTOCOL.lnk')
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $programs 'FX PROTOCOL\\卸载 FX PROTOCOL.lnk')
Remove-Item -Force -Recurse -ErrorAction SilentlyContinue (Join-Path $programs 'FX PROTOCOL')
''')
        return
    ps = '''
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')
$folder = Join-Path $programs 'FX PROTOCOL'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$exe = '%s'
$icon = '%s'
$s1 = $ws.CreateShortcut((Join-Path $desktop 'FX PROTOCOL.lnk'))
$s1.TargetPath = $exe
$s1.WorkingDirectory = '%s'
$s1.IconLocation = $icon
$s1.Save()
$s2 = $ws.CreateShortcut((Join-Path $folder 'FX PROTOCOL.lnk'))
$s2.TargetPath = $exe
$s2.WorkingDirectory = '%s'
$s2.IconLocation = $icon
$s2.Save()
$s3 = $ws.CreateShortcut((Join-Path $folder '卸载 FX PROTOCOL.lnk'))
$s3.TargetPath = '%s'
$s3.WorkingDirectory = '%s'
$s3.Save()
''' % (exe, icon, str(installdir), str(installdir),
       str(installdir / 'Uninstall.exe'), str(installdir))
    powershell(ps)


def registry_write(installdir, setup_path):
    import winreg
    size_kb = sum(f.stat().st_size for f in installdir.rglob('*') if f.is_file()) // 1024
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, APP_KEY, 0, winreg.KEY_WRITE) as k:
        winreg.SetValueEx(k, 'InstallDir', 0, winreg.REG_SZ, str(installdir))
        winreg.SetValueEx(k, 'SetupPath', 0, winreg.REG_SZ, str(setup_path))
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY, 0, winreg.KEY_WRITE) as k:
        winreg.SetValueEx(k, 'DisplayName', 0, winreg.REG_SZ, APPNAME + ' ' + VERSION)
        winreg.SetValueEx(k, 'Publisher', 0, winreg.REG_SZ, 'FX Protocol Sim')
        winreg.SetValueEx(k, 'DisplayVersion', 0, winreg.REG_SZ, VERSION)
        winreg.SetValueEx(k, 'DisplayIcon', 0, winreg.REG_SZ, str(installdir / EXE_NAME))
        winreg.SetValueEx(k, 'InstallLocation', 0, winreg.REG_SZ, str(installdir))
        winreg.SetValueEx(k, 'UninstallString', 0, winreg.REG_SZ,
                          '"%s" /uninstall' % (installdir / 'Uninstall.exe'))
        winreg.SetValueEx(k, 'EstimatedSize', 0, winreg.REG_DWORD, size_kb)
        winreg.SetValueEx(k, 'NoModify', 0, winreg.REG_DWORD, 1)
        winreg.SetValueEx(k, 'NoRepair', 0, winreg.REG_DWORD, 1)


def registry_read():
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APP_KEY) as k:
            return pathlib.Path(winreg.QueryValueEx(k, 'InstallDir')[0])
    except OSError:
        return None


def registry_delete():
    import winreg
    for key in (UNINSTALL_KEY, APP_KEY):
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        except OSError:
            pass


def install(silent, target):
    installdir = pathlib.Path(target) if target else default_dir()
    log('FX PROTOCOL Setup ' + VERSION)
    log('Install dir: ' + str(installdir))
    if installdir.exists():
        log('Removing previous installation...')
        shutil.rmtree(installdir, ignore_errors=True)
    installdir.mkdir(parents=True, exist_ok=True)

    log('Extracting files...')
    with zipfile.ZipFile(payload_path()) as z:
        z.extractall(installdir)
    if not (installdir / EXE_NAME).exists():
        raise RuntimeError('payload did not contain ' + EXE_NAME)

    # Uninstall.exe is a copy of this self-contained installer; /uninstall skips payload.
    try:
        shutil.copy2(sys.executable, installdir / 'Uninstall.exe')
    except Exception as e:
        log('[warn] uninstaller copy: %s' % e)

    log('Creating shortcuts...')
    shortcuts(installdir)
    registry_write(installdir, sys.executable)
    log('Installed successfully.')
    if not silent:
        try:
            input('Press Enter to exit...')
        except EOFError:
            pass
    return 0


def self_delete(installdir):
    import tempfile
    self_exe = pathlib.Path(sys.executable)
    with tempfile.NamedTemporaryFile('w', suffix='.cmd', delete=False,
                                     encoding='ascii') as f:
        f.write('@echo off\r\nping -n 3 127.0.0.1 >nul\r\n')
        f.write('set /a n=0\r\n:retry\r\n')
        f.write('del /f /q "%s" >nul 2>&1\r\n' % self_exe)
        f.write('rmdir /s /q "%s" >nul 2>&1\r\n' % installdir)
        f.write('set /a n+=1\r\n')
        f.write('if not exist "%s" goto done\r\n' % installdir)
        f.write('if %%n%% LSS 15 goto retry\r\n:done\r\n')
        f.write('del /f /q "%%~f0" >nul 2>&1\r\n')
        name = f.name
    subprocess.Popen(['cmd', '/c', name], creationflags=0x08000000)


def uninstall(silent, target):
    installdir = pathlib.Path(target) if target else registry_read()
    if not installdir:
        log('No installed copy found.')
        return 1
    log('Uninstalling from: ' + str(installdir))
    shortcuts(installdir, remove=True)
    registry_delete()
    if installdir.exists():
        for f in installdir.rglob('*'):
            if f.is_file() and f.name.lower() != 'uninstall.exe':
                try:
                    f.unlink()
                except OSError:
                    pass
    self_delete(installdir)
    log('Uninstalled.')
    return 0


def main():
    silent, do_uninstall, target = parse_args()
    try:
        return uninstall(silent, target) if do_uninstall else install(silent, target)
    except Exception as e:
        log('ERROR: %s' % e)
        if not silent:
            try:
                input('Press Enter to exit...')
            except EOFError:
                pass
        return 1


if __name__ == '__main__':
    sys.exit(main())
