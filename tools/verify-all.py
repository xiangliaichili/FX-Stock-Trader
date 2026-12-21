"""End-to-end verification for every delivered platform."""
import hashlib
import json
import pathlib
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
SDK = pathlib.Path(r'C:\Users\lenovo\fxbuild\android-sdk')
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS  ' if ok else 'FAIL  ') + name + (('  | ' + detail) if detail else ''),
          flush=True)


def run(cmd, cwd=None):
    return subprocess.run(cmd, cwd=str(cwd or ROOT), capture_output=True,
                          text=True, errors='replace')


def main():
    # 1. JS syntax
    js = ([ROOT / 'app' / 'game.js', ROOT / 'app' / 'sw.js']
          + list((ROOT / 'miniprogram').rglob('*.js'))
          + list((ROOT / 'platforms' / 'android' / 'app' / 'src' / 'main' / 'assets' / 'www').rglob('*.js')))
    bad = []
    for f in js:
        if '.workbuddy' in f.parts or not f.exists():
            continue
        if run(['node', '--check', str(f)]).returncode != 0:
            bad.append(str(f.relative_to(ROOT)))
    check('JS syntax (%d files)' % len(js), not bad, ', '.join(bad[:3]))

    # 2. mini program native validation
    r = run([sys.executable, 'tools/validate-mp.py'])
    check('mini program native validation', r.returncode == 0,
          r.stdout.strip().splitlines()[-1] if r.stdout.strip() else r.stderr[:120])

    # 3. mini program engine
    r = run(['node', 'tools/test-mp-engine.js'])
    check('mini program engine (market/trade/story/save)', r.returncode == 0,
          r.stdout.strip().splitlines()[-1] if r.stdout.strip() else r.stderr[:120])

    # 4. Windows shell resource server
    r = run(['node', 'tools/test-win-shell.js'])
    check('Windows shell resource server', r.returncode == 0,
          r.stdout.strip().splitlines()[-1] if r.stdout.strip() else r.stderr[:120])

    # 5. package limits
    mp = ROOT / 'miniprogram' / 'audioPkg'
    files = [f for f in mp.rglob('*') if f.is_file()]
    total = sum(f.stat().st_size for f in files)
    biggest = max(f.stat().st_size for f in files)
    check('mini program audio limits (<2MB file & subpackage)',
          total < 2 * 1024 * 1024 and biggest < 2 * 1024 * 1024,
          'subpackage %.2f MB, biggest %.2f MB' %
          (total / 1024 / 1024, biggest / 1024 / 1024))

    # 6. deliverables
    expect = {
        'Windows setup exe': ROOT / 'dist' / 'windows' / 'FX-PROTOCOL-Setup-x64.exe',
        'Windows portable zip': ROOT / 'dist' / 'windows' / 'FX-PROTOCOL-Windows-x64-Portable.zip',
        'Android APK': ROOT / 'dist' / 'android' / 'FX-PROTOCOL-Android.apk',
        'iOS Xcode project': ROOT / 'dist' / 'ios' / 'FX-PROTOCOL-iOS-Xcode.zip',
        'HarmonyOS project': ROOT / 'dist' / 'harmony' / 'FX-PROTOCOL-HarmonyOS-Project.zip',
        'Mini program project': ROOT / 'dist' / 'miniprogram' / 'FX-PROTOCOL-MiniProgram.zip',
        'PWA offline bundle': ROOT / 'dist' / 'pwa' / 'FX-PROTOCOL-PWA.zip',
    }
    for name, p in expect.items():
        check(name, p.exists() and p.stat().st_size > 1024,
              '%.2f MB' % (p.stat().st_size / 1024 / 1024) if p.exists() else 'missing')

    setup = expect['Windows setup exe']
    if setup.exists():
        head = setup.read_bytes()[:2]
        check('Windows setup is a PE executable', head == b'MZ', str(head))

    portable = expect['Windows portable zip']
    if portable.exists():
        with zipfile.ZipFile(portable) as z:
            names = z.namelist()
        check('Windows portable zip contains app + runtime',
              any(n.endswith('FX PROTOCOL.exe') for n in names)
              and any(n.endswith('resources/app/game.js') for n in names),
              '%d entries' % len(names))

    apk = expect['Android APK']
    if apk.exists():
        with zipfile.ZipFile(apk) as z:
            names = z.namelist()
        ok = ('AndroidManifest.xml' in names and 'classes.dex' in names
              and any(n.endswith('assets/www/index.html') for n in names)
              and 'META-INF/CERT.RSA' in names)
        check('Android APK structure (manifest/dex/assets/signature)', ok,
              '%d entries, %.2f MB' % (len(names), apk.stat().st_size / 1024 / 1024))
        signer = SDK / 'build-tools' / '34.0.0' / 'apksigner.bat'
        if signer.exists():
            r = run(['cmd', '/c', str(signer), 'verify', str(apk)])
            check('Android APK signature verifies', r.returncode == 0,
                  (r.stdout + r.stderr).strip()[:120])

    # 7. environment installed
    env = {
        'Android SDK (platform 34 + build-tools)': SDK / 'platforms' / 'android-34' / 'android.jar',
        'Gradle 8.9': pathlib.Path(r'C:\Users\lenovo\fxbuild\gradle-8.9\bin\gradle.bat'),
        'WeChat DevTools CLI': pathlib.Path(r'C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat'),
        'JDK 17': pathlib.Path(r'C:\Program Files\Java\jdk-17\bin\javac.exe'),
        'ffmpeg (imageio)': None,
    }
    try:
        import imageio_ffmpeg
        env['ffmpeg (imageio)'] = pathlib.Path(imageio_ffmpeg.get_ffmpeg_exe())
    except Exception:
        pass
    for name, p in env.items():
        check('env: ' + name, bool(p and p.exists()))

    manifest = ROOT / 'dist' / 'manifest.json'
    if manifest.exists():
        data = json.loads(manifest.read_text(encoding='utf-8'))
        check('dist manifest lists all deliverables', len(data['items']) >= 7,
              '%d items' % len(data['items']))

    failed = [n for n, ok, _ in results if not ok]
    print('\nSUMMARY: %d/%d passed' % (len(results) - len(failed), len(results)))
    if failed:
        print('FAILED:', *failed, sep='\n  - ')
        sys.exit(1)
    print('ALL VERIFICATIONS PASSED')


if __name__ == '__main__':
    main()
