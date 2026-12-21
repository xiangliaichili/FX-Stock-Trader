"""Static native mini-program validation: JSON, pages, JS syntax, WXML, WXSS, package size."""
import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1] / 'miniprogram'
errors = []
warnings = []


def fail(msg):
    errors.append(msg)


# 1. strict JSON
for p in ROOT.rglob('*.json'):
    if '.workbuddy' in p.parts:
        continue
    try:
        json.loads(p.read_text(encoding='utf-8'))
    except Exception as e:
        fail('JSON %s: %s' % (p.relative_to(ROOT), e))

app = json.loads((ROOT / 'app.json').read_text(encoding='utf-8'))
if app.get('lazyCodeLoading') != 'requiredComponents':
    fail('app.json missing lazyCodeLoading=requiredComponents')
if not app.get('pages'):
    fail('app.json pages is empty')

# 2. every registered page has .js + .wxml
pages = list(app['pages'])
for sp in app.get('subpackages', []):
    pages.extend(sp['root'] + '/' + x for x in sp.get('pages', []))
for page in pages:
    for ext in ('.js', '.wxml'):
        f = ROOT / (page + ext)
        if not f.exists():
            fail('missing %s' % f.relative_to(ROOT))

# 3. JS syntax
for p in ROOT.rglob('*.js'):
    if '.workbuddy' in p.parts:
        continue
    r = subprocess.run(['node', '--check', str(p)], capture_output=True, text=True)
    if r.returncode != 0:
        fail('JS syntax %s: %s' % (p.relative_to(ROOT), r.stderr.strip()[:300]))

# 4. WXML: tag balance + forbidden expressions + browser APIs
TAG = re.compile(r'<(/?)([a-zA-Z][\w-]*)([^>]*?)(/?)>', re.S)
SELF = {'input', 'image', 'icon', 'import', 'include', 'wxs', 'slider', 'switch'}
for p in ROOT.rglob('*.wxml'):
    if '.workbuddy' in p.parts:
        continue
    text = p.read_text(encoding='utf-8')
    stack = []
    for m in TAG.finditer(text):
        closing, tag, attrs, selfclose = m.group(1), m.group(2), m.group(3), m.group(4)
        if selfclose == '/' or tag in SELF:
            continue
        if closing:
            if not stack or stack[-1] != tag:
                fail('WXML %s: unbalanced </%s> (top=%s)' % (p.relative_to(ROOT), tag, stack[-1] if stack else 'none'))
                break
            stack.pop()
        else:
            stack.append(tag)
    if stack:
        fail('WXML %s: unclosed tags %s' % (p.relative_to(ROOT), stack))
    for expr in re.findall(r'\{\{(.*?)\}\}', text, re.S):
        if '=>' in expr or '?.' in expr or '??' in expr:
            fail('WXML %s: forbidden syntax in %s' % (p.relative_to(ROOT), expr[:60]))
        if re.search(r'[A-Za-z_$][\w$]*\s*\(', expr):
            fail('WXML %s: function call in %s' % (p.relative_to(ROOT), expr[:60]))
    for bad in ('<div', '<span', '<button', '<p>', 'document.', 'window.', 'localStorage'):
        if bad in text:
            fail('WXML %s: browser/html construct %s' % (p.relative_to(ROOT), bad))
    for ref in re.findall(r'(?:src|usingComponents|include|import)\s*=\s*"([^"]+)"', text):
        if ref.startswith('http'):
            fail('WXML %s: remote reference %s' % (p.relative_to(ROOT), ref))

# 5. WXSS imports / local url()
for p in ROOT.rglob('*.wxss'):
    text = p.read_text(encoding='utf-8')
    if 'background-image' in text and 'url(' in text:
        fail('WXSS %s: background-image url() is not supported' % p.relative_to(ROOT))
    for ref in re.findall(r'@import\s+["\']([^"\']+)["\']', text):
        if not (p.parent / ref).exists():
            fail('WXSS %s: missing import %s' % (p.relative_to(ROOT), ref))

# 6. package size (WeChat: main <=2MB, EACH subpackage <=2MB, any file <2MB)
LIMIT = 2 * 1024 * 1024
main_files = [f for f in ROOT.rglob('*') if f.is_file()
              and '.workbuddy' not in f.parts and 'audioPkg' not in f.parts]
main_size = sum(f.stat().st_size for f in main_files)
sub_size = sum(f.stat().st_size for f in (ROOT / 'audioPkg').rglob('*') if f.is_file())
print('main package: %.2f MB (%d files)' % (main_size / 1024 / 1024, len(main_files)))
print('audio subpackage: %.2f MB' % (sub_size / 1024 / 1024))
if main_size > LIMIT:
    fail('main package exceeds 2 MB')
if sub_size > LIMIT:
    fail('audio subpackage exceeds 2 MB')
for f in ROOT.rglob('*'):
    if f.is_file() and '.workbuddy' not in f.parts and f.stat().st_size >= LIMIT:
        fail('single file >= 2 MB: %s (%.2f MB)' % (
            f.relative_to(ROOT), f.stat().st_size / 1024 / 1024))

# 7. usingComponents targets
for p in ROOT.rglob('*.json'):
    if '.workbuddy' in p.parts:
        continue
    d = json.loads(p.read_text(encoding='utf-8'))
    for name, ref in (d.get('usingComponents') or {}).items():
        if ref.startswith('/'):
            base = ROOT / ref.lstrip('/')
        else:
            base = p.parent / ref
        if not pathlib.Path(str(base) + '.wxml').exists():
            fail('%s: missing component %s' % (p.relative_to(ROOT), ref))

print('pages:', len(pages), '| json files:', len(list(ROOT.rglob('*.json'))),
      '| js files:', len(list(ROOT.rglob('*.js'))))
if warnings:
    print('WARN:', *warnings, sep='\n  ')
if errors:
    print('FAILED (%d):' % len(errors), *errors, sep='\n  ')
    sys.exit(1)
print('MP NATIVE VALIDATION PASSED')
