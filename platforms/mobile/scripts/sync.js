/* Copy the shared web app into Capacitor's www/ and inject the native bridge.
   Uses explicit recursion instead of fs.cpSync (unstable on some Node/Windows builds). */
'use strict';
const fs = require('fs');
const path = require('path');

const src = path.resolve(__dirname, '../../../app');   // <project>/app
const out = path.resolve(__dirname, '../www');          // platforms/mobile/www
const project = path.resolve(__dirname, '../../..');

function removeTree(p) {
  if (!p.startsWith(project + path.sep) || !fs.existsSync(p)) return;
  for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
    const f = path.join(p, ent.name);
    if (ent.isDirectory()) removeTree(f);
    else fs.unlinkSync(f);
  }
  fs.rmdirSync(p);
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, ent.name);
    const d = path.join(to, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

removeTree(out);
copyTree(src, out);

const html = path.join(out, 'index.html');
let text = fs.readFileSync(html, 'utf8');
if (!text.includes('native-bridge.js')) {
  text = text.replace('</body>', '<script src="native-bridge.js"></script>\n</body>');
  fs.writeFileSync(html, text, 'utf8');
}
fs.copyFileSync(path.resolve(__dirname, '../native-bridge.js'), path.join(out, 'native-bridge.js'));

console.log('[FX] www/ synced from app/ (' + fs.readdirSync(out).length + ' entries)');
