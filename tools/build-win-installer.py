"""Compile a real NSIS Setup.exe for the Windows Electron build."""
import os
import pathlib
import shutil
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
BUILD_ROOT = pathlib.Path(os.environ.get(
    'FXBUILD_ROOT', r'C:\Users\lenovo\fxbuild'))
NSIS_ZIP = ROOT / '.env' / 'downloads' / 'nsis.zip'
NSIS_DIR = BUILD_ROOT / 'nsis'
STAGE = BUILD_ROOT / 'nsis-stage'
PAYLOAD_SRC = ROOT / 'dist' / 'windows' / 'FX-PROTOCOL-win32-x64'
DIST = ROOT / 'dist' / 'windows'

NSI = r'''Unicode true
!define APPNAME "FX PROTOCOL"
!define APPVERSION "1.0.0"
Name "${APPNAME} ${APPVERSION}"
OutFile "FX-PROTOCOL-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\FX Protocol"
InstallDirRegKey HKCU "Software\FXProtocol" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
Icon "fx.ico"
UninstallIcon "fx.ico"
ShowInstDetails show
ShowUninstDetails show

Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install" SEC01
  SetOutPath "$INSTDIR"
  File /r "payload\*.*"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\FX PROTOCOL.exe" "" "$INSTDIR\resources\app\icons\fx.ico" 0
  CreateShortCut "$SMPROGRAMS\${APPNAME}\卸载 ${APPNAME}.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\FX PROTOCOL.exe" "" "$INSTDIR\resources\app\icons\fx.ico" 0

  WriteRegStr HKCU "Software\FXProtocol" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "DisplayName" "${APPNAME} ${APPVERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "Publisher" "FX Protocol Sim"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "DisplayIcon" "$INSTDIR\FX PROTOCOL.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\卸载 ${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\${APPNAME}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\FXProtocol"
  DeleteRegKey HKCU "Software\FXProtocol"
SectionEnd
'''


def find_makensis():
    for p in NSIS_DIR.rglob('makensis.exe'):
        return p
    return None


def main():
    if not PAYLOAD_SRC.exists():
        print('FAILED: portable build missing:', PAYLOAD_SRC)
        sys.exit(1)
    if not NSIS_ZIP.exists():
        print('FAILED: nsis.zip missing:', NSIS_ZIP)
        sys.exit(1)

    exe = find_makensis()
    if not exe:
        print('[*] extracting NSIS')
        with zipfile.ZipFile(NSIS_ZIP) as z:
            z.extractall(NSIS_DIR)
        exe = find_makensis()
    if not exe:
        print('FAILED: makensis.exe not found in archive')
        sys.exit(1)
    print('[*] makensis:', exe)

    if STAGE.exists():
        shutil.rmtree(STAGE)
    STAGE.mkdir(parents=True)
    print('[*] staging payload')
    shutil.copytree(PAYLOAD_SRC, STAGE / 'payload')
    shutil.copy2(ROOT / 'app' / 'icons' / 'fx.ico', STAGE / 'fx.ico')
    (STAGE / 'installer.nsi').write_text(NSI, encoding='utf-8')

    print('[*] compiling installer (LZMA, ~130MB payload)')
    r = subprocess.run([str(exe), '/V2', 'installer.nsi'],
                       cwd=str(STAGE), capture_output=True, text=True)
    out_lines = (r.stdout + r.stderr).splitlines()
    print('\n'.join(out_lines[-25:]))
    built = STAGE / 'FX-PROTOCOL-Setup-x64.exe'
    if r.returncode != 0 or not built.exists():
        print('FAILED: makensis exit', r.returncode)
        sys.exit(1)

    DIST.mkdir(parents=True, exist_ok=True)
    target = DIST / 'FX-PROTOCOL-Setup-x64.exe'
    shutil.copy2(built, target)
    print('SETUP:', target)
    print('size: %.2f MB' % (target.stat().st_size / 1024 / 1024))
    print('WINDOWS INSTALLER OK')


if __name__ == '__main__':
    main()
