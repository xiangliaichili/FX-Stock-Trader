/* F/X PROTOCOL — Windows desktop shell (Electron)
   Serves the shared app/ over loopback HTTP so localStorage, IndexedDB,
   service worker, Blob downloads and <audio> behave exactly like the web build. */
'use strict';
const { app, BrowserWindow, Menu, dialog, session, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'app')
  : path.resolve(__dirname, '../../app');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg'
};

function startServer() {
  const server = http.createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
    catch (e) { res.writeHead(400).end(); return; }
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const file = path.resolve(ROOT, '.' + pathname);
    if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404).end('Not found'); return; }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes' };
      // <audio> seeks via Range requests; honor them for mp3.
      const range = req.headers.range;
      if (range && /\.mp3$/i.test(file)) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        if (m) {
          const start = m[1] ? parseInt(m[1], 10) : 0;
          const end = m[2] ? parseInt(m[2], 10) : st.size - 1;
          if (start >= st.size || end < start) {
            res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end();
            return;
          }
          headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
          headers['Content-Length'] = end - start + 1;
          res.writeHead(206, headers);
          fs.createReadStream(file, { start, end }).pipe(res);
          return;
        }
      }
      headers['Content-Length'] = st.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

let win = null;
async function boot() {
  const port = await startServer();
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1440, height: 900,
    minWidth: 900, minHeight: 600,
    backgroundColor: '#070a10',
    title: 'F/X PROTOCOL — 模拟外汇交易终端',
    icon: path.join(ROOT, 'icons', 'fx.ico'),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false   // keep the tick loop running when unfocused
    }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // CSV / 结算单导出：交给系统「另存为」对话框
  session.defaultSession.on('will-download', (e, item) => {
    const target = dialog.showSaveDialogSync({
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), item.getFilename())
    });
    if (target) item.setSavePath(target); else item.cancel();
  });
  await win.loadURL(`http://127.0.0.1:${port}/`);
}

app.whenReady().then(boot).catch(err => {
  console.error(err);
  app.quit();
});
app.on('window-all-closed', () => app.quit());
