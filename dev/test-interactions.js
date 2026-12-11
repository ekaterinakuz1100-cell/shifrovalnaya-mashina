/* Интерактивный тест: клавиатура, валидация, вставка, сброс, повторное прохождение. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8124;
const CDP_PORT = 9334;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, `.chrome-test-i-${Date.now()}`);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const filePath = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForJson(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try { const res = await fetch(url); if (res.ok) return await res.json(); } catch {}
    await sleep(250);
  }
  throw new Error('CDP unavailable');
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 15000);
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result.value;
  }
  async key(key, code) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: code || '', text: key.length === 1 ? key : undefined, windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : undefined });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: code || '' });
  }
  async special(key, code) {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: { Enter: 13, Backspace: 8, ArrowLeft: 37, ArrowRight: 39 }[key] || 0 });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
  }
}

const errors = [];
const check = (label, cond, extra = '') => {
  const ok = Boolean(cond);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) errors.push(label + (extra ? ' — ' + extra : ''));
};

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore' });

  let ws;
  try {
    await waitForJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const list = await waitForJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const page = list.find((t) => t.type === 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));addEventListener("unhandledrejection",e=>window.__errs.push(String(e.reason)));window.__offset=0;window.__realNow=Date.now;Date.now=()=>window.__realNow()+window.__offset;'
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await sleep(900);
    await cdp.eval(`localStorage.clear()`);
    await cdp.send('Page.reload');
    await sleep(900);

    // Вход в уровень 1
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(400);

    // --- Клавиатурный ввод ---
    await cdp.eval(`document.querySelectorAll('.cell')[0].focus()`);
    await cdp.key('А', 'KeyF');
    await sleep(120);
    let typed = await cdp.eval(`(() => ({ vals: [...document.querySelectorAll('.cell')].map(c=>c.value), focus: document.activeElement.dataset.index }))()`);
    check('keyboard types letter', typed.vals[0] === 'А', JSON.stringify(typed));
    check('focus advances', typed.focus === '1', typed.focus);

    await cdp.key('Б', 'KeyN');
    await sleep(120);
    typed = await cdp.eval(`[...document.querySelectorAll('.cell')].map(c=>c.value)`);
    check('second letter typed', typed[1] === 'Б', JSON.stringify(typed));

    // Backspace на пустой ячейке стирает предыдущую
    await cdp.special('Backspace', 'Backspace');
    await sleep(120);
    typed = await cdp.eval(`(() => ({ vals: [...document.querySelectorAll('.cell')].map(c=>c.value), focus: document.activeElement.dataset.index }))()`);
    check('backspace clears previous', typed.vals[1] === '', JSON.stringify(typed));
    check('backspace moves focus back', typed.focus === '1', typed.focus);

    // Стрелки
    await cdp.special('ArrowLeft', 'ArrowLeft');
    await sleep(100);
    check('arrow left', (await cdp.eval(`document.activeElement.dataset.index`)) === '0');
    await cdp.special('ArrowRight', 'ArrowRight');
    await sleep(100);
    check('arrow right', (await cdp.eval(`document.activeElement.dataset.index`)) === '1');

    // Латиница и цифры — понятная ошибка
    await cdp.eval(`document.querySelectorAll('.cell')[2].focus()`);
    await cdp.key('Q', 'KeyQ');
    await sleep(150);
    let fb = await cdp.eval(`(() => ({ text: document.querySelector('#feedback').textContent, val: document.querySelectorAll('.cell')[2].value }))()`);
    check('latin rejected with message', fb.text.includes('только русские') && fb.val === '', JSON.stringify(fb));

    await cdp.key('7', 'Digit7');
    await sleep(150);
    fb = await cdp.eval(`(() => ({ text: document.querySelector('#feedback').textContent, val: document.querySelectorAll('.cell')[2].value }))()`);
    check('digits rejected with message', fb.text.includes('только русские') && fb.val === '', JSON.stringify(fb));

    // Ё нормализуется в Е
    await cdp.key('Ё', 'Backquote');
    await sleep(150);
    check('Ё normalizes to Е', (await cdp.eval(`document.querySelectorAll('.cell')[2].value`)) === 'Е',
      await cdp.eval(`document.querySelectorAll('.cell')[2].value`));

    // --- Вставка из буфера ---
    await cdp.eval(`(() => {
      const cell = document.querySelectorAll('.cell')[0];
      cell.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', 'арбуз');
      cell.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await sleep(200);
    const pasted = await cdp.eval(`[...document.querySelectorAll('.cell')].map(c=>c.value).join('')`);
    check('paste fills all cells', pasted === 'АРБУЗ', pasted);

    // --- Проверка по Enter ---
    await cdp.eval(`document.querySelectorAll('.cell')[0].focus()`);
    await cdp.special('Enter', 'Enter');
    await sleep(400);
    const solved = await cdp.eval(`(() => ({
      modal: !document.querySelector('#successOverlay').classList.contains('hidden'),
      best: document.querySelector('#successBest').textContent
    }))()`);
    check('enter submits answer', solved.modal, JSON.stringify(solved));
    const firstBest = solved.best;

    // --- Повторное прохождение: лучшее время сохраняется ---
    await cdp.eval(`document.querySelector('#btnSuccessRoadmap').click()`);
    await sleep(500);
    await cdp.eval(`document.querySelectorAll('.node')[0].click()`);
    await sleep(400);
    const replay = await cdp.eval(`(() => ({
      level: document.querySelector('#levelCounter').textContent,
      checkDisabled: document.querySelector('#btnCheck').disabled,
      nextEnabled: !document.querySelector('#btnNext').disabled
    }))()`);
    check('replay opens solved level', replay.level.includes('01'), JSON.stringify(replay));
    check('replay allows next level', replay.nextEnabled === true, JSON.stringify(replay));

    // Делаем повторное прохождение заведомо медленнее (+65 секунд).
    await cdp.eval(`window.__offset += 65000`);
    await sleep(300);
    await cdp.eval(`(() => {
      const cells = [...document.querySelectorAll('.cell')];
      'АРБУЗ'.split('').forEach((ch,i)=>{ cells[i].value=ch; cells[i].dispatchEvent(new Event('input',{bubbles:true})); });
      document.querySelector('#btnCheck').click();
    })()`);
    await sleep(400);
    const replayBest = await cdp.eval(`(() => ({
      best: document.querySelector('#successBest').textContent,
      time: document.querySelector('#successTime').textContent,
      record: !document.querySelector('#successRecord').classList.contains('hidden'),
      stored: JSON.parse(localStorage.getItem('cipher-machine-progress-v1')).levels[0].bestMs
    }))()`);
    check('best time kept (not worsened)', replayBest.best === firstBest,
      `${firstBest} -> ${replayBest.best}, run ${replayBest.time}`);
    check('slower run recorded', replayBest.time !== firstBest, replayBest.time);
    check('no false "new record"', replayBest.record === false, JSON.stringify(replayBest));

    // --- Заблокированный узел ---
    await cdp.eval(`document.querySelector('#btnSuccessRoadmap').click()`);
    await sleep(500);
    const lockedClick = await cdp.eval(`(() => {
      const node = document.querySelectorAll('.node')[3];
      node.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      return { cls: node.className, popHidden: document.querySelector('#nodePopover').classList.contains('hidden'),
               actionDisabled: document.querySelector('#popAction').disabled,
               actionText: document.querySelector('#popAction').textContent.trim() };
    })()`);
    check('locked node styled', lockedClick.cls.includes('node-locked'), lockedClick.cls);
    check('locked action disabled', lockedClick.actionDisabled === true, JSON.stringify(lockedClick));
    check('locked action label', lockedClick.actionText.includes('Заблокирован'), lockedClick.actionText);

    // --- Возврат «К уровню» с карты, пауза таймера ---
    await cdp.eval(`document.querySelectorAll('.node')[0].click()`);
    await sleep(400);
    await cdp.eval(`window.__offset += 3000`);
    await sleep(700);
    const t1 = await cdp.eval(`document.querySelector('#timerValue').textContent`);
    await cdp.eval(`document.querySelector('#btnLevelRoadmap').click()`);
    await sleep(600);
    check('roadmap from level shows "К уровню"',
      (await cdp.eval(`document.querySelector('#btnRoadmapBack').textContent`)).includes('К уровню'));
    const pausedTimer = await cdp.eval(`document.querySelector('#timerValue').textContent`);
    await cdp.eval(`window.__offset += 10000`);
    await sleep(1400);
    const pausedTimer2 = await cdp.eval(`document.querySelector('#timerValue').textContent`);
    check('timer paused on roadmap', pausedTimer === pausedTimer2 && pausedTimer === t1,
      `${t1} / ${pausedTimer} / ${pausedTimer2}`);

    await cdp.eval(`document.querySelector('#btnRoadmapBack').click()`);
    await sleep(400);
    check('back to same level', (await cdp.eval(`document.querySelector('#levelCounter').textContent`)).includes('01'));
    await cdp.eval(`window.__offset += 2000`);
    await sleep(800);
    const resumed = await cdp.eval(`document.querySelector('#timerValue').textContent`);
    const resumedSec = Number(resumed.split(':')[0]) * 60 + Number(resumed.split(':')[1]);
    // 10 секунд на карте не должны попасть в таймер: иначе было бы ~00:17.
    check('timer resumes without roadmap gap', resumedSec >= 5 && resumedSec <= 10, resumed);

    // --- Сброс прогресса с дорожной карты ---
    await cdp.eval(`document.querySelector('#btnLevelRoadmap').click()`);
    await sleep(500);
    check('reset button visible on roadmap',
      !(await cdp.eval(`document.querySelector('#btnRoadmapReset').classList.contains('hidden')`)));
    await cdp.eval(`document.querySelector('#btnRoadmapReset').click()`);
    await sleep(300);
    check('confirm modal opens', !(await cdp.eval(`document.querySelector('#confirmOverlay').classList.contains('hidden')`)));
    await cdp.eval(`document.querySelector('#btnConfirmCancel').click()`);
    await sleep(200);
    check('cancel keeps progress', (await cdp.eval(`document.querySelector('#roadmapSummary').textContent`)).includes('1/10'));

    await cdp.eval(`document.querySelector('#btnRoadmapReset').click()`);
    await sleep(250);
    await cdp.eval(`document.querySelector('#btnConfirmOk').click()`);
    await sleep(500);
    const reset = await cdp.eval(`(() => ({
      start: document.querySelector('#screen-start').classList.contains('active'),
      stats: document.querySelector('#startStats').textContent,
      stored: JSON.parse(localStorage.getItem('cipher-machine-progress-v1')),
      play: document.querySelector('#btnPlay').textContent
    }))()`);
    check('reset returns to start', reset.start);
    check('reset clears progress', reset.stats.includes('0/10'), reset.stats);
    check('reset clears storage', reset.stored.levels.every(l => !l.solved && l.hints.length === 0));
    check('play resets label', reset.play.includes('Играть'), reset.play);

    // --- Игра заново и переход на уровень 2 ---
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(400);
    await cdp.eval(`(() => {
      const cells=[...document.querySelectorAll('.cell')];
      'АРБУЗ'.split('').forEach((ch,i)=>{cells[i].value=ch;cells[i].dispatchEvent(new Event('input',{bubbles:true}));});
      document.querySelector('#btnCheck').click();
    })()`);
    await sleep(400);
    await cdp.eval(`document.querySelector('#btnSuccessNext').click()`);
    await sleep(500);
    const next = await cdp.eval(`(() => ({
      level: document.querySelector('#levelCounter').textContent,
      cells: document.querySelectorAll('.cell').length,
      cipher: document.querySelector('#cipherText').textContent.trim(),
      rule: document.querySelector('#ruleText').textContent.includes('Атбаш')
    }))()`);
    check('next level opens', next.level.includes('02'), JSON.stringify(next));
    check('level 2 cipher', next.cipher === 'ХТЧЬЯ', next.cipher);
    check('level 2 rule', next.rule);
    check('level 2 has 5 cells', next.cells === 5, String(next.cells));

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
