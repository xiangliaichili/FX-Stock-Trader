/* Validate the Electron shell's loopback server without launching a GUI window. */
'use strict';
const path = require('path');
const Module = require('module');

const DIST = path.resolve(__dirname, '../dist/windows/FX-PROTOCOL-win32-x64');
process.resourcesPath = path.join(DIST, 'resources');

let loadedURL = '';
const fakeElectron = {
  app: {
    isPackaged: true,
    getPath: () => DIST,
    whenReady: () => Promise.resolve(),
    on() {},
    quit() {}
  },
  BrowserWindow: class {
    constructor() { this.webContents = { setWindowOpenHandler() {} }; }
    once() {}
    loadURL(url) { loadedURL = url; return Promise.resolve(); }
    show() {}
  },
  Menu: { setApplicationMenu() {} },
  dialog: { showSaveDialogSync: () => null },
  session: { defaultSession: { on() {} } },
  shell: { openExternal() {} }
};
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.apply(this, arguments);
};

async function main() {
  require('../platforms/windows/main.js');
  for (let i = 0; i < 40 && !loadedURL; i++) await new Promise(r => setTimeout(r, 100));
  if (!loadedURL) throw new Error('shell did not start the loopback server');
  console.log('SHELL URL:', loadedURL);

  const checks = [
    ['/', { headers: {} }, r => r.status === 200 && r.headers.get('content-type').includes('text/html')],
    ['/game.js', { headers: {} }, r => r.status === 200 && r.headers.get('content-type').includes('javascript')],
    ['/style.css', { headers: {} }, r => r.status === 200],
    ['/audio/bgm-1.mp3', { headers: { Range: 'bytes=0-1023' } },
      r => r.status === 206 && /^bytes 0-1023\//.test(r.headers.get('content-range') || '')],
    ['/%2e%2e%2fpackage.json', { headers: {} }, r => r.status === 403 || r.status === 404]
  ];
  let failed = 0;
  for (const [p, opts, ok] of checks) {
    try {
      const r = await fetch(loadedURL.replace(/\/$/, '') + p, opts);
      const pass = ok(r);
      console.log((pass ? 'OK  ' : 'FAIL'), r.status, p,
        r.headers.get('content-type') || '', r.headers.get('content-range') || '');
      if (!pass) failed++;
      await r.arrayBuffer();
    } catch (e) {
      console.log('FAIL', p, e.message);
      failed++;
    }
  }
  if (failed) { console.error('WIN SHELL FAILED:', failed); process.exit(1); }
  console.log('WIN SHELL SMOKE PASSED');
  process.exit(0);
}
main().catch(e => { console.error('WIN SHELL ERROR:', e.message); process.exit(1); });
