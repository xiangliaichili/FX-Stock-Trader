/* Headless Chrome CDP smoke test: lobby -> enter market -> buy -> read live state -> screenshot. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9223;
const URL = process.env.SMOKE_URL || 'http://127.0.0.1:8765/';
const OUT = process.env.SMOKE_OUT || path.resolve('_ref/shot-market.png');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-smoke-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
  '--mute-audio', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', 'about:blank'
], { stdio: 'ignore' });

async function waitEndpoint() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`);
      if (r.ok) return (await r.json()).find(t => t.type === 'page');
    } catch (e) { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('Chrome DevTools endpoint did not start');
}

let ws, seq = 0;
const waiting = new Map();
function send(method, params = {}) {
  return new Promise(resolve => {
    const id = ++seq;
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
  return r.result?.result?.value;
}

try {
  const target = await waitEndpoint();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: URL });
  await sleep(1600);

  await evaluate(`document.getElementById('btnEnter').click()`);
  await sleep(500);
  await evaluate(`var a=document.getElementById('introSkip'); if(a) a.click();
                  var b=document.getElementById('gClose'); if(b) b.click(); 1`);
  await sleep(900);
  await evaluate(`document.getElementById('btnBuy').click()`);
  await sleep(1400);

  const state = await evaluate(`JSON.stringify({
    phase: typeof S !== 'undefined' && S ? S.phase : 'no-state',
    equity: document.getElementById('s-equity').textContent,
    free: document.getElementById('s-free').textContent,
    positions: document.getElementById('posCount').textContent,
    float: document.getElementById('s-float').textContent,
    news: document.getElementById('newsList').children.length,
    tabs: document.getElementById('symbolTabs').children.length,
    chartPx: (function(){var c=document.getElementById('chart');return c.width+'x'+c.height})(),
    lobbyVisible: document.getElementById('lobby').classList.contains('show')
  })`);
  console.log('SMOKE STATE:', state);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'));
  console.log('SCREENSHOT:', OUT);
  const s = JSON.parse(state);
  if (s.phase !== 'live' || s.positions === '0' || s.lobbyVisible) {
    console.error('SMOKE FAILED: trading loop did not reach expected state');
    process.exitCode = 1;
  } else {
    console.log('SMOKE PASSED');
  }
} catch (e) {
  console.error('SMOKE ERROR:', e.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch (e) {}
  chrome.kill();
}
