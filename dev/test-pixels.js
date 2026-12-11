/* Пиксельная проверка: цвета маршрутов и ячеек реально отрисовываются. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8128;
const CDP_PORT = 9339;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, `.chrome-test-px-${Date.now()}`);
const SHOTS = path.join(__dirname, 'shots', 'pixels');
fs.mkdirSync(SHOTS, { recursive: true });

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
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(r.data, 'base64');
    fs.writeFileSync(path.join(SHOTS, name), buf);
    return r.data;
  }
}

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label + (extra ? ' — ' + extra : ''));
};

/** Сэмплирует пиксели из PNG-скриншота средствами самой страницы (canvas). */
async function samplePixels(cdp, points) {
  const data = await cdp.shot('_sample.png');
  return cdp.eval(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,${data}';
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pts = ${JSON.stringify(points)};
    return pts.map(p => {
      const d = ctx.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data;
      return { name: p.name, r: d[0], g: d[1], b: d[2], a: d[3] };
    });
  })()`);
}

const describe = (px) => `rgb(${px.r}, ${px.g}, ${px.b})`;
const orangeish = (px) => px.r > 150 && px.r > px.g && px.g >= px.b - 10 && px.r - px.b > 50;
const greenish = (px) => px.g > 120 && px.g > px.r && px.g > px.b;
const cyan = (px) => px.b > 120 && px.b >= px.g - 20 && px.b > px.r;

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
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));'
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await sleep(900);

    /* ---------- 1. Основной маршрут после 4 пройденных уровней ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 4, bestMs: i < 4 ? 30000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnRoadmapStart').click()`);
    await sleep(900);

    const mainPoints = await cdp.eval(`(() => {
      const nodes = [...document.querySelectorAll('#roadmapNodes .node')];
      const a = nodes[0].getBoundingClientRect();
      const b = nodes[1].getBoundingClientRect();
      const c = nodes[8].getBoundingClientRect();
      const d = nodes[9].getBoundingClientRect();
      return {
        filled: { x: (a.left + a.width/2 + b.left + b.width/2) / 2, y: (a.top + a.height/2 + b.top + b.height/2) / 2 },
        empty: { x: (c.left + c.width/2 + d.left + d.width/2) / 2, y: (c.top + c.height/2 + d.top + d.height/2) / 2 }
      };
    })()`);
    const mainPx = await samplePixels(cdp, [
      { name: 'filled', ...mainPoints.filled },
      { name: 'empty', ...mainPoints.empty }
    ]);
    const filled = mainPx.find((p) => p.name === 'filled');
    const empty = mainPx.find((p) => p.name === 'empty');
    check('main route filled segment colored', greenish(filled) || cyan(filled), describe(filled));
    check('main route empty segment dark', empty.r < 90 && empty.g < 90, describe(empty));

    /* ---------- 2. Хардкорный маршрут оранжевый ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 11, bestMs: i < 11 ? 30000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnRoadmapStart').click()`);
    await sleep(900);
    await cdp.eval(`document.querySelector('#roadmapMapHard').scrollIntoView({ block: 'center' })`);
    await sleep(500);

    const hardPoints = await cdp.eval(`(() => {
      const nodes = [...document.querySelectorAll('#roadmapNodesBonus .node')];
      const a = nodes[0].getBoundingClientRect();
      const b = nodes[1].getBoundingClientRect();
      return { x: (a.left + a.width/2 + b.left + b.width/2) / 2, y: (a.top + a.height/2 + b.top + b.height/2) / 2 };
    })()`);
    const hardPx = await samplePixels(cdp, [{ name: 'hard', ...hardPoints }]);
    check('hardcore route filled orange', orangeish(hardPx[0]), describe(hardPx[0]));

    /* ---------- 3. Оранжевая ячейка на хардкорном уровне ---------- */
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(600);
    await cdp.eval(`(() => {
      const cells = [...document.querySelectorAll('.cell')];
      const ans = LEVELS[10].answer;
      ans.split('').forEach((ch, i) => {
        cells[i].value = ch;
        cells[i].dispatchEvent(new Event('input', { bubbles: true }));
      });
      document.querySelector('#btnCheck').click();
    })()`);
    await sleep(700);
    // Закрываем модалку, чтобы увидеть ячейки
    await cdp.eval(`document.querySelector('#btnSuccessClose').click()`);
    await sleep(400);
    const cellPoint = await cdp.eval(`(() => {
      const cell = document.querySelector('.cell.correct');
      const r = cell.getBoundingClientRect();
      // Берём точку на рамке слева, где нет буквы
      return { x: r.left + 1, y: r.top + r.height / 2, rect: { left: Math.round(r.left), top: Math.round(r.top) } };
    })()`);
    const cellPx = await samplePixels(cdp, [{ name: 'cell', ...cellPoint }]);
    check('hardcore correct cell orange border', orangeish(cellPx[0]), describe(cellPx[0]));

    /* ---------- 4. Обычная зелёная ячейка ---------- */
    await cdp.eval(`localStorage.clear()`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(600);
    await cdp.eval(`(() => {
      const cells = [...document.querySelectorAll('.cell')];
      const ans = LEVELS[0].answer;
      ans.split('').forEach((ch, i) => {
        cells[i].value = ch;
        cells[i].dispatchEvent(new Event('input', { bubbles: true }));
      });
      document.querySelector('#btnCheck').click();
    })()`);
    await sleep(700);
    await cdp.eval(`document.querySelector('#btnSuccessClose').click()`);
    await sleep(400);
    const greenPoint = await cdp.eval(`(() => {
      const cell = document.querySelector('.cell.correct');
      const r = cell.getBoundingClientRect();
      return { x: r.left + 1, y: r.top + r.height / 2 };
    })()`);
    const greenPx = await samplePixels(cdp, [{ name: 'cell', ...greenPoint }]);
    check('normal correct cell green border', greenish(greenPx[0]), describe(greenPx[0]));

    check('no JS errors', (await cdp.eval(`window.__errs.length`)) === 0, JSON.stringify(await cdp.eval(`window.__errs`)));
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
