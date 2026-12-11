/* Аудит адаптивной верстки: переполнения, наложения, обрезка текста. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8125;
const CDP_PORT = 9335;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(ROOT, `.chrome-test-l-${Date.now()}`);
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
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
  async shot(name) { const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64')); }
  async viewport(width, height, mobile) { await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }); }
}

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label);
};

const AUDIT = `(() => {
  const vw = window.innerWidth;
  const issues = [];
  const overflow = document.documentElement.scrollWidth - vw;

  const nodes = [...document.querySelectorAll('.node')];
  const rects = nodes.map(n => n.getBoundingClientRect());
  let overlaps = 0;
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    if (Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 &&
        Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1) overlaps++;
  }

  const clipped = [...document.querySelectorAll('.node-title, .cr-title, .btn, .node .theme-badge')]
    .filter(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
    .map(el => el.className + ':' + el.textContent.trim().slice(0, 20));

  const outside = [...document.querySelectorAll('.screen.active .panel, .screen.active .btn, .screen.active .cell, .screen.active .node, .screen.active .cipher-token')]
    .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > vw + 1); })
    .map(el => el.className.split(' ')[0]);

  const tiny = [...document.querySelectorAll('.screen.active .cell')]
    .filter(el => el.getBoundingClientRect().width < 28).length;

  return { overflow, overlaps, clipped, outside, tiny,
           vw, screen: document.querySelector('.screen.active')?.id,
           bodyH: document.body.scrollHeight };
})()`;

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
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
    await cdp.eval(`localStorage.clear()`);
    await cdp.send('Page.reload');
    await sleep(900);

    const sizes = [
      { w: 1440, h: 900, name: 'desktop-1440', mobile: false },
      { w: 1280, h: 800, name: 'desktop-1280', mobile: false },
      { w: 1024, h: 768, name: 'laptop-1024', mobile: false },
      { w: 768, h: 1024, name: 'tablet-768', mobile: true },
      { w: 414, h: 896, name: 'phone-414', mobile: true },
      { w: 360, h: 780, name: 'phone-360', mobile: true }
    ];

    for (const size of sizes) {
      await cdp.viewport(size.w, size.h, size.mobile);
      await sleep(350);

      // Старт
      await cdp.eval(`document.querySelector('#screen-start').classList.contains('active') || document.querySelector('#btnRoadmapBack').click()`);
      await sleep(300);
      const start = await cdp.eval(AUDIT);
      check(`${size.name} start: no horizontal overflow`, start.overflow <= 1, `overflow=${start.overflow}`);
      check(`${size.name} start: buttons inside`, start.outside.length === 0, start.outside.join(','));
      await cdp.shot(`${size.name}-start.png`);

      // Карта
      await cdp.eval(`document.querySelector('#btnRoadmapStart').click()`);
      await sleep(600);
      const road = await cdp.eval(AUDIT);
      check(`${size.name} roadmap: no overflow`, road.overflow <= 1, `overflow=${road.overflow}`);
      check(`${size.name} roadmap: no node overlap`, road.overlaps === 0, String(road.overlaps));
      check(`${size.name} roadmap: no clipped labels`, road.clipped.length === 0, road.clipped.join(' | '));
      check(`${size.name} roadmap: nodes inside`, road.outside.length === 0, road.outside.join(','));
      const mapInfo = await cdp.eval(`(() => {
        const m = document.querySelector('#roadmapMap');
        const nodes = [...document.querySelectorAll('.node')].map(n => n.getBoundingClientRect());
        const wrap = document.querySelector('.roadmap-panel').getBoundingClientRect();
        return { mapH: Math.round(m.getBoundingClientRect().height),
                 lastBottom: Math.round(Math.max(...nodes.map(r => r.bottom)) - wrap.top),
                 wrapH: Math.round(wrap.height),
                 dir: getComputedStyle(document.querySelector('#roadmapNodes')).flexDirection };
      })()`);
      check(`${size.name} roadmap: nodes fit panel`, mapInfo.lastBottom <= mapInfo.wrapH + 1,
        JSON.stringify(mapInfo));
      await cdp.shot(`${size.name}-roadmap.png`);

      // Уровень 1
      await cdp.eval(`document.querySelectorAll('.node')[0].click()`);
      await sleep(500);
      await cdp.eval(`(() => { const p = document.querySelector('#nodePopover'); if (!p.classList.contains('hidden')) document.querySelector('#popAction').click(); })()`);
      await sleep(500);
      const level = await cdp.eval(AUDIT);
      check(`${size.name} level: no overflow`, level.overflow <= 1, `overflow=${level.overflow}`);
      check(`${size.name} level: cells inside`, level.outside.filter(c => c === 'cell').length === 0, level.outside.join(','));
      check(`${size.name} level: cells not tiny`, level.tiny === 0, String(level.tiny));
      check(`${size.name} level: no clipped text`, level.clipped.length === 0, level.clipped.join(' | '));
      await cdp.shot(`${size.name}-level.png`);

      // Середина игры: уровень 10 с блоками
      await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
        version: 2,
        levels: Array.from({length:15}, (_, i) => ({ solved: i < 9, bestMs: i < 9 ? 65000 : null, hints: i % 3 === 0 ? [15] : [] })),
        updatedAt: Date.now()
      }))`);
      await cdp.send('Page.reload');
      await sleep(900);
      await cdp.eval(`document.querySelector('#btnPlay').click()`);
      await sleep(600);
      const lvl10 = await cdp.eval(AUDIT);
      check(`${size.name} level10: no overflow`, lvl10.overflow <= 1, `overflow=${lvl10.overflow}`);
      check(`${size.name} level10: tokens inside`, lvl10.outside.filter(c => c === 'cipher-token').length === 0, lvl10.outside.join(','));
      const tokenRows = await cdp.eval(`(() => {
        const t = [...document.querySelectorAll('.cipher-token')];
        return new Set(t.map(x => Math.round(x.getBoundingClientRect().top))).size;
      })()`);
      console.log(`       ${size.name} level10 token rows: ${tokenRows}`);
      await cdp.shot(`${size.name}-level10.png`);

      // Хардкорный уровень с оранжевой темой
      await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
        version: 2,
        levels: Array.from({length:15}, (_, i) => ({ solved: i < 13, bestMs: i < 13 ? 50000 : null, hints: [] })),
        updatedAt: Date.now()
      }))`);
      await cdp.send('Page.reload');
      await sleep(900);
      await cdp.eval(`document.querySelector('#btnPlay').click()`);
      await sleep(600);
      const hardLevel = await cdp.eval(AUDIT);
      check(`${size.name} hardcore: no overflow`, hardLevel.overflow <= 1, `overflow=${hardLevel.overflow}`);
      check(`${size.name} hardcore: no clipped text`, hardLevel.clipped.length === 0, hardLevel.clipped.join(' | '));
      check(`${size.name} hardcore: orange mode`, await cdp.eval(`document.body.classList.contains('hard-mode')`));
      await cdp.shot(`${size.name}-hardcore.png`);

      // Завершение (все 15 уровней)
      await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
        version: 2,
        levels: Array.from({length:15}, (_, i) => ({ solved: true, bestMs: 60000 + i * 5000, hints: i % 2 ? [15] : [] })),
        updatedAt: Date.now()
      }))`);
      await cdp.send('Page.reload');
      await sleep(900);
      await cdp.eval(`document.querySelector('#btnRoadmapStart').click()`);
      await sleep(500);
      await cdp.eval(`document.querySelector('#btnRoadmapContinue').click()`);
      await sleep(700);
      const done = await cdp.eval(AUDIT);
      check(`${size.name} complete: no overflow`, done.overflow <= 1, `overflow=${done.overflow}`);
      check(`${size.name} complete: no clipped text`, done.clipped.length === 0, done.clipped.join(' | '));
      check(`${size.name} complete screen shown`, done.screen === 'screen-complete', done.screen);
      await cdp.shot(`${size.name}-complete.png`);

      // Сброс в чистое состояние
      await cdp.eval(`localStorage.clear()`);
      await cdp.send('Page.reload');
      await sleep(800);
    }

    check('no JS errors', (await cdp.eval(`window.__errs ? window.__errs.length : 0`)) === 0);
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
