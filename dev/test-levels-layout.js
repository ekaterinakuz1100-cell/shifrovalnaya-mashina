/* Проверка всех 10 уровней на узких экранах: шифртекст не рвётся и не вылезает. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8126;
const CDP_PORT = 9337;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, `.chrome-test-lv-${Date.now()}`);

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
  async shot(name) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(__dirname, 'shots', name), Buffer.from(r.data, 'base64')); }
}

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label);
};

(async () => {
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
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

    for (const size of [{ w: 360, h: 780 }, { w: 414, h: 896 }, { w: 768, h: 1024 }, { w: 1280, h: 900 }]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: size.w < 900 });

      for (let level = 0; level < 15; level += 1) {
        const progress = {
          version: 2,
          levels: Array.from({ length: 15 }, (_, i) => ({
            solved: i < level,
            bestMs: i < level ? 45000 : null,
            hints: []
          })),
          updatedAt: Date.now()
        };
        await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', ${JSON.stringify(JSON.stringify(progress))})`);
        await cdp.send('Page.reload');
        await sleep(500);
        await cdp.eval(`document.querySelector('#btnPlay').click()`);
        await sleep(350);

        const info = await cdp.eval(`(() => {
          const box = document.querySelector('#cipherText');
          const tokens = [...box.querySelectorAll('.cipher-token')];
          const texts = tokens.length ? tokens.map(t => t.textContent) : [box.textContent];
          const rect = box.getBoundingClientRect();
          const rows = tokens.length
            ? new Set(tokens.map(t => Math.round(t.getBoundingClientRect().top))).size
            : 1;
          const overflowX = box.scrollWidth - box.clientWidth;
          const cells = [...document.querySelectorAll('.cell')];
          const cellsOverflow = cells.some(c => { const r = c.getBoundingClientRect(); return r.left < -1 || r.right > window.innerWidth + 1; });
          return {
            level: document.querySelector('#levelCounter').textContent.trim(),
            tokens: tokens.length, rows, overflowX, cellsOverflow,
            fontSize: getComputedStyle(box).fontSize,
            boxW: Math.round(rect.width),
            pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
            title: document.querySelector('#levelName').textContent,
            cipher: texts.join(' ').slice(0, 48),
            cellsCount: cells.length,
            expected: LEVELS[${level}].length,
            hardMode: document.body.classList.contains('hard-mode'),
            hardCipher: box.classList.contains('cipher-hard')
          };
        })()`);

        const tag = `${size.w}px L${level + 1}`;
        check(`${tag} opened`, info.level.includes(String(level + 1).padStart(2, '0')), info.level);
        check(`${tag} cipher no horizontal scroll`, info.overflowX <= 1, `${info.cipher} (${info.overflowX}px)`);
        check(`${tag} cells fit`, !info.cellsOverflow);
        check(`${tag} page no overflow`, info.pageOverflow <= 1, String(info.pageOverflow));
        check(`${tag} cell count matches`, info.cellsCount === info.expected, `${info.cellsCount}/${info.expected}`);
        check(`${tag} theme matches`, info.hardMode === (level >= 10) && info.hardCipher === (level >= 10),
          `hard-mode=${info.hardMode}, cipher-hard=${info.hardCipher}`);
        if (size.w === 360) {
          console.log(`       L${level + 1} "${info.title}": rows=${info.rows} font=${info.fontSize} width=${info.boxW} tokens=${info.tokens}`);
        }
        if (size.w === 360 && (level === 4 || level === 12 || level === 14)) {
          await cdp.shot(`narrow-level${level + 1}.png`);
        }
      }
      await cdp.eval(`localStorage.clear()`);
    }
  } catch (err) {
    console.error('TEST ERROR:', err);
    errors.push('crash');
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
