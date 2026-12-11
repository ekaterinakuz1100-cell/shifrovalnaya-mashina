/* Проверка справки на мобильных: прокрутка клавиатуры и читаемость карточек. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8129;
const CDP_PORT = 9340;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, `.chrome-test-mref-${Date.now()}`);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, tries = 80) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(250); }
  throw new Error('CDP unavailable');
}
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.p = new Map(); ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && this.p.has(m.id)) { const { res, rej } = this.p.get(m.id); this.p.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } }); }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => { this.p.set(id, { res, rej }); setTimeout(() => { if (this.p.has(id)) { this.p.delete(id); rej(new Error('timeout ' + method)); } }, 15000); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
  async shot(name) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(__dirname, 'shots', 'style', name), Buffer.from(r.data, 'base64')); }
}

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label + (extra ? ' — ' + extra : ''));
};

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=360,780', 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    await waitJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const list = await waitJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await sleep(900);

    for (const size of [{ w: 360, h: 780 }, { w: 414, h: 896 }, { w: 768, h: 1024 }]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: size.w < 900 });

      // QWERTY-уровень (индекс 5)
      await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
        version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 5, bestMs: i < 5 ? 30000 : null, hints: [] }))
      }))`);
      await cdp.send('Page.reload');
      await sleep(700);
      await cdp.eval(`document.querySelector('#btnPlay').click()`);
      await sleep(400);
      const kbd = await cdp.eval(`(() => {
        document.querySelector('#refBox').open = true;
        const frame = document.querySelector('#refBody .kbd-frame');
        const wrap = document.querySelector('#refBody .kbd-wrap');
        const keys = [...document.querySelectorAll('#refBody .kbd-key')];
        const r = keys[0].getBoundingClientRect();
        const f = frame.getBoundingClientRect();
        return {
          keyW: Math.round(r.width), keyH: Math.round(r.height),
          frameW: Math.round(f.width), frameScroll: frame.scrollWidth, frameClient: frame.clientWidth,
          scrolls: frame.scrollWidth > frame.clientWidth + 1,
          wrapInside: wrap.getBoundingClientRect().right <= window.innerWidth + 1,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth
        };
      })()`);
      const tag = `${size.w}px`;
      check(`${tag} keyboard keys readable`, kbd.keyW >= 20 && kbd.keyH >= 20, `${kbd.keyW}x${kbd.keyH}`);
      check(`${tag} keyboard scrolls inside frame`, kbd.scrolls ? kbd.frameClient >= 200 : true,
        `scroll=${kbd.frameScroll} client=${kbd.frameClient}`);
      check(`${tag} keyboard wrapper inside viewport`, kbd.wrapInside);
      check(`${tag} no page overflow (keyboard)`, kbd.pageOverflow <= 1, String(kbd.pageOverflow));
      if (size.w === 360) await cdp.shot('12-mobile-keyboard.png');

      // Base64 (индекс 10) — 64 карточки
      await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
        version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 10, bestMs: i < 10 ? 30000 : null, hints: [] }))
      }))`);
      await cdp.send('Page.reload');
      await sleep(700);
      await cdp.eval(`document.querySelector('#btnPlay').click()`);
      await sleep(400);
      const b64 = await cdp.eval(`(() => {
        document.querySelector('#refBox').open = true;
        const cards = [...document.querySelectorAll('#refBody .ref-card')];
        const r = cards[0].getBoundingClientRect();
        const big = cards[0].querySelector('.ref-card-big');
        const small = cards[0].querySelector('.ref-card-small');
        const sr = small.getBoundingClientRect();
        const cr = cards[0].getBoundingClientRect();
        return {
          count: cards.length,
          w: Math.round(r.width), h: Math.round(r.height),
          bigSize: parseFloat(getComputedStyle(big).fontSize),
          smallSize: parseFloat(getComputedStyle(small).fontSize),
          smallInside: sr.right <= cr.right + 1 && sr.top >= cr.top - 1,
          smallVisible: sr.width > 0 && sr.height > 0,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth
        };
      })()`);
      check(`${tag} base64 cards count`, b64.count === 64, String(b64.count));
      check(`${tag} base64 card readable`, b64.w >= 34 && b64.h >= 38, `${b64.w}x${b64.h}`);
      check(`${tag} base64 letter > counter`, b64.bigSize > b64.smallSize * 1.6, `${b64.bigSize}/${b64.smallSize}`);
      check(`${tag} base64 counter inside card`, b64.smallInside && b64.smallVisible);
      check(`${tag} no page overflow (base64)`, b64.pageOverflow <= 1, String(b64.pageOverflow));
      if (size.w === 360) await cdp.shot('13-mobile-base64.png');

      // Двоичный (индекс 7) — таблица весов и 32 карточки
      await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
        version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 7, bestMs: i < 7 ? 30000 : null, hints: [] }))
      }))`);
      await cdp.send('Page.reload');
      await sleep(700);
      await cdp.eval(`document.querySelector('#btnPlay').click()`);
      await sleep(400);
      const bits = await cdp.eval(`(() => {
        document.querySelector('#refBox').open = true;
        const cells = [...document.querySelectorAll('#refBody .bit-cell')];
        const rows = new Set(cells.map(c => Math.round(c.getBoundingClientRect().top))).size;
        return {
          cells: cells.length,
          rows,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          example: document.querySelector('#refBody .bits-example').getBoundingClientRect().right <= window.innerWidth + 1
        };
      })()`);
      check(`${tag} bit weights laid out`, bits.cells === 8 && bits.rows >= 1, `rows=${bits.rows}`);
      check(`${tag} bits example inside viewport`, bits.example);
      check(`${tag} no page overflow (binary)`, bits.pageOverflow <= 1, String(bits.pageOverflow));
      if (size.w === 360) await cdp.shot('14-mobile-binary.png');

      await cdp.eval(`localStorage.clear()`);
    }
  } catch (err) {
    console.error('TEST ERROR:', err);
    errors.push('crash: ' + err.message);
  } finally {
    try { ws && ws.close(); } catch {}
    chrome.kill();
    server.close();
    await sleep(1200);
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
    console.log(errors.length ? `\n${errors.length} FAILURE(S)` : '\nALL CHECKS PASSED');
    process.exit(errors.length ? 1 : 0);
  }
})();
