"""Collect every platform deliverable into dist/ and write a manifest."""
import hashlib
import json
import pathlib
import zipfile
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
SKIP_PARTS = ('node_modules', 'oh_modules', '__pycache__', '.git')


def zip_dir(src, out, extra=None):
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED,
                         compresslevel=6) as z:
        for f in src.rglob('*'):
            if not f.is_file():
                continue
            rel = f.relative_to(src)
            if any(p in SKIP_PARTS or p == 'build' for p in rel.parts):
                continue
            z.write(f, str(rel))
        if extra:
            for file_path, arcname in extra:
                if pathlib.Path(file_path).exists():
                    z.write(file_path, arcname)
    return out


def main():
    jobs = [
        ('iOS Xcode 工程 + 云构建脚本',
         zip_dir(ROOT / 'platforms' / 'ios', DIST / 'ios' / 'FX-PROTOCOL-iOS-Xcode.zip',
                 [(ROOT / '.github' / 'workflows' / 'build-ios.yml',
                   '.github/workflows/build-ios.yml')])),
        ('微信小程序工程包',
         zip_dir(ROOT / 'miniprogram', DIST / 'miniprogram' / 'FX-PROTOCOL-MiniProgram.zip')),
        ('PWA 离线包（四端可安装）',
         zip_dir(ROOT / 'app', DIST / 'pwa' / 'FX-PROTOCOL-PWA.zip')),
        ('鸿蒙工程包',
         DIST / 'harmony' / 'FX-PROTOCOL-HarmonyOS-Project.zip'),
        ('Windows 标准安装程序',
         DIST / 'windows' / 'FX-PROTOCOL-Setup-x64.exe'),
        ('Windows 便携版',
         DIST / 'windows' / 'FX-PROTOCOL-Windows-x64-Portable.zip'),
        ('Android 安装包',
         DIST / 'android' / 'FX-PROTOCOL-Android.apk'),
    ]
    items = []
    for label, p in jobs:
        if not p.exists():
            print('MISSING:', label, p)
            continue
        b = p.read_bytes()
        items.append({
            'name': label,
            'file': str(p.relative_to(ROOT)).replace('\\', '/'),
            'size': len(b),
            'sizeMB': round(len(b) / 1024 / 1024, 2),
            'sha256': hashlib.sha256(b).hexdigest()
        })
        print('%-34s %8.2f MB  %s' % (label, len(b) / 1024 / 1024, p.name))
    manifest = DIST / 'manifest.json'
    manifest.write_text(json.dumps({'items': items}, ensure_ascii=False, indent=2),
                        encoding='utf-8')
    print('\nmanifest:', manifest)
    print('total:', sum(i['size'] for i in items) // 1024 // 1024, 'MB')
    return items


if __name__ == '__main__':
    main()
