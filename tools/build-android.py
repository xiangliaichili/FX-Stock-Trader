"""Build a real, installable Android APK from the shared H5 app.

Everything is staged under an ASCII-only path (Windows Android toolchain fails
on non-ASCII paths), then compiled with a local Gradle + Android SDK.
"""
import hashlib
import os
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
BUILD_ROOT = pathlib.Path(os.environ.get(
    'FXBUILD_ROOT', r'C:\Users\lenovo\fxbuild'))
SDK = BUILD_ROOT / 'android-sdk'
GRADLE = BUILD_ROOT / 'gradle-8.9' / 'bin' / 'gradle.bat'
PROJECT = ROOT / 'platforms' / 'android'
APP_SRC = ROOT / 'app'
STAGE = BUILD_ROOT / 'FXProtocol'
ASSETS = PROJECT / 'app' / 'src' / 'main' / 'assets' / 'www'
DIST = ROOT / 'dist' / 'android'


def step(msg):
    print('[*]', msg, flush=True)


def copy_tree(src, dst):
    # Incremental copy: never mass-delete a directory (sandbox bulk-delete guard).
    dst.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src, dst, dirs_exist_ok=True)


def prepare_sources():
    step('sync H5 assets')
    copy_tree(APP_SRC, ASSETS)
    shutil.copy2(PROJECT / 'bridge.js', ASSETS / 'fx-android-bridge.js')
    html = ASSETS / 'index.html'
    text = html.read_text(encoding='utf-8')
    tag = '<script src="fx-android-bridge.js"></script>'
    if tag not in text:
        text = text.replace('<script src="game.js"></script>',
                            '<script src="game.js"></script>\n' + tag)
        html.write_text(text, encoding='utf-8')

    icon_dir = PROJECT / 'app' / 'src' / 'main' / 'res' / 'mipmap-xxxhdpi'
    icon_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(APP_SRC / 'icons' / 'icon-192.png', icon_dir / 'ic_launcher.png')


def stage_project():
    step('stage project at %s' % STAGE)
    copy_tree(PROJECT, STAGE)
    # stale generated outputs from earlier attempts are ignored by Gradle
    local = STAGE / 'local.properties'
    local.write_text('sdk.dir=%s\n' % str(SDK).replace('\\', '/'), encoding='ascii')
    # gradle.properties is ASCII-only; make sure no BOM/CRLF surprises
    return STAGE


def build_apk():
    if not GRADLE.exists():
        print('FAILED: gradle not found at', GRADLE)
        sys.exit(1)
    if not (SDK / 'platforms' / 'android-34' / 'android.jar').exists():
        print('FAILED: android-34 platform missing; run sdkmanager first')
        sys.exit(1)

    env = os.environ.copy()
    env['ANDROID_HOME'] = str(SDK)
    env['ANDROID_SDK_ROOT'] = str(SDK)
    # Windows javapath shim is not a JDK home; resolve a real JDK instead.
    candidates = [
        pathlib.Path(r'C:\Program Files\Java\jdk-17'),
        pathlib.Path(r'C:\Program Files\Eclipse Adoptium\jdk-17'),
    ]
    jdk = next((p for p in candidates if (p / 'bin' / 'javac.exe').exists()), None)
    if jdk:
        env['JAVA_HOME'] = str(jdk)
    else:
        java = shutil.which('java')
        if java:
            p = pathlib.Path(java).resolve().parent.parent
            if (p / 'bin' / 'javac.exe').exists():
                env['JAVA_HOME'] = str(p)
    env.pop('JAVA_HOME', None) if not (
        pathlib.Path(env.get('JAVA_HOME', '')) / 'bin' / 'javac.exe').exists() else None
    print('[*] JAVA_HOME =', env.get('JAVA_HOME', '(unset)'), flush=True)

    cmd = ['cmd', '/c', str(GRADLE), '--no-daemon', '--console=plain',
           ':app:assembleDebug']
    step('gradle assembleDebug')
    log = ROOT / '_ref' / 'android-build.log'
    with log.open('w', encoding='utf-8', errors='replace') as fh:
        proc = subprocess.run(cmd, cwd=str(STAGE), env=env, stdout=fh,
                              stderr=subprocess.STDOUT, text=True)
    tail = '\n'.join(log.read_text(encoding='utf-8', errors='replace').splitlines()[-30:])
    print(tail)
    if proc.returncode != 0:
        print('FAILED: gradle exit %s, full log: %s' % (proc.returncode, log))
        sys.exit(1)

    apk = STAGE / 'app' / 'build' / 'outputs' / 'apk' / 'debug' / 'app-debug.apk'
    if not apk.exists():
        print('FAILED: apk not produced')
        sys.exit(1)
    DIST.mkdir(parents=True, exist_ok=True)
    out = DIST / 'FX-PROTOCOL-Android.apk'
    shutil.copy2(apk, out)
    return out


def verify(out):
    signer = SDK / 'build-tools' / '34.0.0' / 'apksigner.bat'
    if signer.exists():
        r = subprocess.run(['cmd', '/c', str(signer), 'verify', '--print-certs', str(out)],
                           capture_output=True, text=True)
        print('[apksigner]', 'OK' if r.returncode == 0 else 'FAILED')
        print((r.stdout + r.stderr).strip()[:500])
        if r.returncode != 0:
            sys.exit(1)
    data = out.read_bytes()
    print('APK:', out)
    print('size: %.2f MB' % (len(data) / 1024 / 1024))
    print('sha256:', hashlib.sha256(data).hexdigest())


if __name__ == '__main__':
    prepare_sources()
    stage_project()
    result = build_apk()
    verify(result)
    print('ANDROID BUILD OK')
