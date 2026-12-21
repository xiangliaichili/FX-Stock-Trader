"""Compress built-in BGM for WeChat mini-program package limits.

Constraints (WeChat + WorkBuddy preview compiler):
  - every single file < 2 MiB
  - one subpackage total < 2 MiB
Source audio (app/audio) is kept untouched for PWA / desktop / native shells.
"""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = ROOT / 'app' / 'audio'
DST = ROOT / 'miniprogram' / 'audioPkg'
LIMIT_FILE = 2 * 1024 * 1024
LIMIT_PKG = int(1.95 * 1024 * 1024)  # headroom for manifest / pages

try:
    import imageio_ffmpeg
    FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
except Exception as e:
    print('ffmpeg unavailable:', e)
    sys.exit(1)

# (bitrate kbps, sample rate Hz); tried from best quality downwards
PROFILES = [
    ('64k', 32000),
    ('56k', 32000),
    ('48k', 32000),
    ('40k', 32000),
    ('32k', 24000),
]

NAMES = ['bgm-1.mp3', 'bgm-2.mp3']


def transcode(profile):
    br, sr = profile
    out = []
    tmp = ROOT / '_ref' / 'bgm-tmp'
    tmp.mkdir(parents=True, exist_ok=True)
    for name in NAMES:
        target = tmp / name
        cmd = [FFMPEG, '-y', '-loglevel', 'error', '-i', str(SRC / name),
               '-vn', '-ac', '1', '-ar', str(sr),
               '-codec:a', 'libmp3lame', '-b:a', br,
               '-write_xing', '0', '-id3v2_version', '0',
               str(target)]
        subprocess.run(cmd, check=True)
        out.append(target.read_bytes())
    return out


def main():
    chosen = None
    for profile in PROFILES:
        blobs = transcode(profile)
        sizes = [len(b) for b in blobs]
        total = sum(sizes)
        print('profile %s/%sHz -> %s (total %.2f MiB)' % (
            profile[0], profile[1],
            ', '.join('%.2f MiB' % (s / 1024 / 1024) for s in sizes),
            total / 1024 / 1024))
        if all(s < LIMIT_FILE for s in sizes) and total < LIMIT_PKG:
            chosen = (profile, blobs)
            break
    if not chosen:
        print('FAILED: no profile fits package limits')
        sys.exit(1)
    profile, blobs = chosen
    DST.mkdir(parents=True, exist_ok=True)
    for name, blob in zip(NAMES, blobs):
        (DST / name).write_bytes(blob)
    print('OK profile %s/%sHz' % profile)
    print('written:', ', '.join('%s=%d bytes' % (n, (DST / n).stat().st_size) for n in NAMES))
    print('subpackage total: %d bytes' % sum(f.stat().st_size for f in DST.rglob('*') if f.is_file()))


if __name__ == '__main__':
    main()
