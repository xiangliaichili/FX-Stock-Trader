/* Copy shared app/ into HarmonyOS rawfile, inject the native bridge and app icon. */
'use strict';
const fs = require('fs');
const path = require('path');

const src = path.resolve(__dirname, '../../../app');                 // <project>/app
const raw = path.resolve(__dirname, '../entry/src/main/resources/rawfile/app');
const media = path.resolve(__dirname, '../entry/src/main/resources/base/media');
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

removeTree(raw);
copyTree(src, raw);

const html = path.join(raw, 'index.html');
let text = fs.readFileSync(html, 'utf8');
if (!text.includes('harmony-bridge.js')) {
  text = text.replace('</body>', '<script src="harmony-bridge.js"></script>\n</body>');
  fs.writeFileSync(html, text, 'utf8');
}
fs.copyFileSync(path.resolve(__dirname, '../harmony-bridge.js'), path.join(raw, 'harmony-bridge.js'));

fs.mkdirSync(media, { recursive: true });
fs.copyFileSync(path.join(src, 'icons/icon-512.png'), path.join(media, 'app_icon.png'));

console.log('[FX] HarmonyOS rawfile synced (' + fs.readdirSync(raw).length + ' entries)');
