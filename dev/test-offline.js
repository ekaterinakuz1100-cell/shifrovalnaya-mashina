/* Проверка запуска с file:// (офлайн, без сервера) и работы localStorage. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9336;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, `.chrome-test-file-${Date.now()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitJson(url, tries = 80) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(250); }
  throw new Error('CDP unavailable');
}
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.p = new Map(); ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && this.p.has(m.id)) { const { res, rej } = this.p.get(m.id); this.p.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } }); }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => { this.p.set(id, { res, rej }); setTimeout(() => { if (this.p.has(id)) { this.p.delete(id); rej(new Error('timeout ' + method)); } }, 15000); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
}

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label);
};

(async () => {
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    await waitJson(`http://127.0.0.1:${PORT}/json/version`);
    const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
    ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));'
    });

    const fileUrl = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');
    await cdp.send('Page.navigate', { url: fileUrl });
    await sleep(1200);

    check('file:// page loads', await cdp.eval(`document.querySelector('#screen-start').classList.contains('active')`));
    check('levels loaded', (await cdp.eval(`typeof LEVELS === 'object' && LEVELS.length`)) === 15);
    check('css applied', (await cdp.eval(`getComputedStyle(document.body).backgroundColor`)) !== 'rgba(0, 0, 0, 0)',
      await cdp.eval(`getComputedStyle(document.body).backgroundColor`));
    check('no errors on load', (await cdp.eval(`window.__errs.length`)) === 0, JSON.stringify(await cdp.eval(`window.__errs`)));

    // Проходим уровень и проверяем сохранение при file://
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(400);
    await cdp.eval(`(() => {
      const cells=[...document.querySelectorAll('.cell')];
      'АРБУЗ'.split('').forEach((c,i)=>{cells[i].value=c;cells[i].dispatchEvent(new Event('input',{bubbles:true}));});
      document.querySelector('#btnCheck').click();
    })()`);
    await sleep(400);
    check('level solvable via file://', await cdp.eval(`!document.querySelector('#successOverlay').classList.contains('hidden')`));
    const stored = await cdp.eval(`(() => { try { return localStorage.getItem('cipher-machine-progress-v1'); } catch (e) { return 'ERROR: ' + e.message; } })()`);
    check('localStorage works on file://', typeof stored === 'string' && stored.includes('"solved":true'), String(stored).slice(0, 60));

    await cdp.send('Page.reload');
    await sleep(1000);
    check('progress survives reload', (await cdp.eval(`document.querySelector('#startStats').textContent`)).includes('1/10'),
      await cdp.eval(`document.querySelector('#startStats').textContent`));
    check('no errors after reload', (await cdp.eval(`window.__errs.length`)) === 0);
  } catch (err) {
    console.error('TEST ERROR:', err);
    errors.push('crash');
  } finally {
    try { ws && ws.close(); } catch {}
    chrome.kill();
    await sleep(1200);
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
    console.log(errors.length ? `\n${errors.length} FAILURE(S)` : '\nALL CHECKS PASSED');
    process.exit(errors.length ? 1 : 0);
  }
})();
