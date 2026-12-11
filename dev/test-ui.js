/* Сквозной прогон: 10 основных + 5 хардкорных уровней, справка, оранжевый режим. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8123;
const CDP_PORT = 9333;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, 'shots', 'ui');
const PROFILE = path.join(__dirname, `.chrome-test-${Date.now()}`);
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png'
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const filePath = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForJson(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try { const res = await fetch(url); if (res.ok) return await res.json(); } catch {}
    await sleep(250);
  }
  throw new Error('CDP not available: ' + url);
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
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
      }, 20000);
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error('JS error: ' + JSON.stringify(res.exceptionDetails));
    return res.result.value;
  }
  async shot(name) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(res.data, 'base64'));
  }
}

const errors = [];
const check = (label, cond, extra = '') => {
  const ok = Boolean(cond);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) errors.push(label + (extra ? ' — ' + extra : ''));
};

const answerLevel = (id) => `(() => {
  const cells = [...document.querySelectorAll('.cell')];
  const ans = LEVELS[${id} - 1].answer;
  ans.split('').forEach((ch, i) => {
    cells[i].value = ch;
    cells[i].dispatchEvent(new Event('input', { bubbles: true }));
  });
  document.querySelector('#btnCheck').click();
})()`;

(async () => {
  await new Promise((resolve) => server.listen(PORT, resolve));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore' });

  let ws;
  try {
    await waitForJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const list = await waitForJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));addEventListener("unhandledrejection",e=>window.__errs.push(String(e.reason)));' +
              'window.__offset=0;window.__realNow=Date.now;Date.now=()=>window.__realNow()+window.__offset;'
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await sleep(900);
    await cdp.eval(`localStorage.clear()`);
    await cdp.send('Page.reload');
    await sleep(900);

    /* ---------------- Старт ---------------- */
    check('start screen active', await cdp.eval(`document.querySelector('#screen-start').classList.contains('active')`));
    const foot = await cdp.eval(`document.querySelector('.start-foot').textContent.trim()`);
    check('author signature', foot.includes('КМПО РАНХиГС') && foot.includes('412ИС-23') && foot.includes('Кузнецовой Екатериной'), foot);
    const footStyle = await cdp.eval(`(() => {
      const el = document.querySelector('.start-foot');
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { border: s.borderTopWidth, radius: s.borderRadius, visible: r.width > 200 && r.bottom < window.innerHeight + 40 };
    })()`);
    check('signature styled', footStyle.border !== '0px' && footStyle.radius !== '0px', JSON.stringify(footStyle));
    await cdp.shot('01-start.png');

    /* ---------------- Карта ---------------- */
    await cdp.eval(`document.querySelector('#btnRoadmapStart').click()`);
    await sleep(800);
    const road = await cdp.eval(`(() => {
      const main = [...document.querySelectorAll('#roadmapNodes .node')];
      const bonus = [...document.querySelectorAll('#roadmapNodesBonus .node')];
      return {
        main: main.length, bonus: bonus.length,
        mainClasses: main.map(n => n.className),
        bonusClasses: bonus.map(n => n.className),
        bonusHard: bonus.every(n => n.classList.contains('node-hard')),
        bonusLocked: bonus.filter(n => n.classList.contains('node-locked')).length,
        bonusPanel: document.querySelector('#roadmapMapHard').className,
        note: document.querySelector('#bonusNote').textContent.trim(),
        sep: document.querySelector('.bonus-sep').textContent.replace(/\\s+/g, ' ').trim(),
        titles: bonus.map(n => n.querySelector('.node-title').textContent),
        dMain: (document.querySelector('#roadmapMap .route-base').getAttribute('d') || '').length,
        dBonus: (document.querySelector('#roadmapMapHard .route-base').getAttribute('d') || '').length,
        fillBonus: document.querySelector('#roadmapMapHard .route-fill').style.strokeDashoffset
      };
    })()`);
    check('main group has 10 nodes', road.main === 10, String(road.main));
    check('hardcore group has 5 nodes', road.bonus === 5, String(road.bonus));
    check('hardcore nodes styled', road.bonusHard, JSON.stringify(road.bonusClasses.slice(0, 2)));
    check('hardcore locked initially', road.bonusLocked === 5, String(road.bonusLocked));
    check('hardcore panel dimmed', road.bonusPanel.includes('is-locked-hard'), road.bonusPanel);
    check('hardcore separator visible', road.sep.includes('Повышенная сложность'), road.sep);
    check('hardcore note', road.note.includes('после 10'), road.note);
    check('bonus route drawn', road.dBonus > 20, String(road.dBonus));
    console.log('       hardcore:', road.titles.join(' | '));
    await cdp.shot('02-roadmap-locked.png');

    /* ---------------- Уровень 1 и справка ---------------- */
    await cdp.eval(`document.querySelectorAll('#roadmapNodes .node')[0].click()`);
    await sleep(500);

    const ref1 = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const cards = [...document.querySelectorAll('#refBody .ref-card')];
      const first = cards[0];
      if (!first) return null;
      const big = first.querySelector('.ref-card-big');
      const small = first.querySelector('.ref-card-small');
      const br = big.getBoundingClientRect();
      const sr = small.getBoundingClientRect();
      return {
        count: cards.length,
        firstBig: big.textContent, firstSmall: small.textContent,
        lastBig: cards[cards.length - 1].querySelector('.ref-card-big').textContent,
        smallIsTopRight: sr.top < br.top + 4 && sr.right > br.right - 4,
        smallSmaller: parseFloat(getComputedStyle(small).fontSize) < parseFloat(getComputedStyle(big).fontSize),
        sections: document.querySelectorAll('#refBody .ref-section').length,
        noteExists: !!document.querySelector('#refBody .ref-note')
      };
    })()`);
    check('alphabet cards rendered', ref1 && ref1.count === 32, ref1 && String(ref1.count));
    check('first card А / 1', ref1.firstBig === 'А' && ref1.firstSmall === '1', ref1 && `${ref1.firstBig}/${ref1.firstSmall}`);
    check('last card Я', ref1.lastBig === 'Я', ref1 && ref1.lastBig);
    check('counter in top-right', ref1.smallIsTopRight);
    check('counter smaller than letter', ref1.smallSmaller);
    check('level 1 note block', ref1.noteExists);
    await cdp.shot('03-ref-caesar.png');

    /* Двоичный уровень — таблица весов и байтов */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 7, bestMs: i < 7 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(400);
    // Открываем уровень 8 (индекс 7) напрямую через карту
    await cdp.eval(`document.querySelector('#btnLevelRoadmap').click()`);
    await sleep(600);
    await cdp.eval(`document.querySelectorAll('#roadmapNodes .node')[7].click()`);
    await sleep(400);
    const ref8 = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      return {
        level: document.querySelector('#levelName').textContent,
        bits: document.querySelectorAll('#refBody .bit-cell').length,
        weights: [...document.querySelectorAll('#refBody .bit-weight')].map(e => e.textContent),
        example: document.querySelector('#refBody .bits-calc')?.textContent,
        letter: document.querySelector('#refBody .bits-letter')?.textContent,
        binaryCards: [...document.querySelectorAll('#refBody .ref-card-small')].filter(e => /^[01]{8}$/.test(e.textContent)).length,
        steps: document.querySelectorAll('#refBody .ref-steps li').length
      };
    })()`);
    check('binary level opened', ref8.level === 'Двоичный код', ref8.level);
    check('binary: 8 weight cells', ref8.bits === 8, String(ref8.bits));
    check('binary: weights row', ref8.weights.join(',') === '128,64,32,16,8,4,2,1', ref8.weights.join(','));
    check('binary: example calculation', ref8.example && ref8.example.includes('193'), ref8.example);
    check('binary: example letter', ref8.letter === 'Б', ref8.letter);
    check('binary: 32 byte cards', ref8.binaryCards === 32, String(ref8.binaryCards));
    check('binary: instruction steps', ref8.steps >= 2, String(ref8.steps));
    await cdp.shot('04-ref-binary.png');

    /* QWERTY — клавиатура */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 5, bestMs: i < 5 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(400);
    const refKey = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const rows = [...document.querySelectorAll('#refBody .kbd-row')];
      const keys = [...document.querySelectorAll('#refBody .kbd-key')];
      if (!rows.length || !keys.length) return { rows: 0, keys: 0 };
      const r0 = rows[0].getBoundingClientRect();
      const r1 = rows[1].getBoundingClientRect();
      const k0 = keys[0].getBoundingClientRect();
      return {
        level: document.querySelector('#levelName').textContent,
        rows: rows.length,
        keys: keys.length,
        row0: keys.slice(0, 12).map(k => k.textContent).join(''),
        row2: keys.slice(23).map(k => k.textContent).join(''),
        keyStyle: getComputedStyle(keys[0]).borderBottomWidth,
        keyW: Math.round(k0.width), keyH: Math.round(k0.height),
        distinctRows: Math.round(r1.bottom - r0.bottom) > 20,
        caption: document.querySelector('#refBody .kbd-caption')?.textContent.replace(/\\s+/g,' ').trim()
      };
    })()`);
    check('keyboard level opened', refKey.level === 'QWERTY-сдвиг', refKey.level);
    check('keyboard rows', refKey.rows === 3, String(refKey.rows));
    // 32 буквы без Ё: 12 + 11 + 9 клавиш
    check('keyboard has 32 keys', refKey.keys === 32, String(refKey.keys));
    check('keyboard row content', refKey.row0 === 'ЙЦУКЕНГШЩЗХЪ', refKey.row0);
    check('keyboard bottom row', refKey.row2 === 'ЯЧСМИТЬБЮ', refKey.row2);
    check('keyboard key look', refKey.keyStyle === '2px' && refKey.keyH >= 24, JSON.stringify({ h: refKey.keyH, border: refKey.keyStyle }));
    check('keyboard rows stacked', refKey.distinctRows);
    check('keyboard caption', refKey.caption && refKey.caption.includes('сосед'), refKey.caption);
    await cdp.shot('05-ref-keyboard.png');

    /* ---------------- Проходим основную миссию ---------------- */
    await cdp.eval(`localStorage.clear()`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(400);

    for (let level = 1; level <= 10; level += 1) {
      if (level > 1) {
        await cdp.eval(`(() => {
          const overlay = document.querySelector('#successOverlay');
          if (!overlay.classList.contains('hidden')) document.querySelector('#btnSuccessNext').click();
        })()`);
        await sleep(350);
      }
      const counter = await cdp.eval(`document.querySelector('#levelCounter').textContent.trim()`);
      check(`level ${level} opened`, counter.includes(String(level).padStart(2, '0')), counter);
      await cdp.eval(answerLevel(level));
      await sleep(350);
      const solved = await cdp.eval(`!document.querySelector('#successOverlay').classList.contains('hidden')`);
      check(`level ${level} solved`, solved);
      if (level === 10) {
        const nextLabel = await cdp.eval(`document.querySelector('#btnSuccessNext').textContent.trim()`);
        check('level 10 leads to hardcore', nextLabel.includes('Уровни сложности'), nextLabel);
        await cdp.shot('06-solved-10.png');
      }
    }

    /* ---------------- Экран завершения основной миссии ---------------- */
    await cdp.eval(`document.querySelector('#btnSuccessNext').click()`);
    await sleep(800);
    const completion = await cdp.eval(`(() => ({
      screen: document.querySelector('#screen-complete').classList.contains('active'),
      eyebrow: document.querySelector('#completeEyebrow').textContent.trim(),
      title: document.querySelector('#completeTitle').textContent.replace(/\\s+/g,' ').trim(),
      lead: document.querySelector('#completeLead').textContent.trim(),
      hardBtnHidden: document.querySelector('#btnHardcore').classList.contains('hidden'),
      hardBtnText: document.querySelector('#btnHardcore').textContent.trim(),
      rows: document.querySelectorAll('#completeRows .complete-row:not(.complete-divider)').length,
      hardRows: document.querySelectorAll('#completeRows .complete-row-hard').length,
      stats: document.querySelector('#completeStats').textContent.replace(/\\s+/g,' ').trim()
    }))()`);
    check('main completion screen', completion.screen);
    check('main eyebrow', completion.eyebrow.includes('МИССИЯ'), completion.eyebrow);
    check('main title', completion.title.includes('Основная миссия'), completion.title);
    check('hardcore button visible', !completion.hardBtnHidden, completion.hardBtnText);
    check('all 15 rows listed', completion.rows === 15, String(completion.rows));
    check('hardcore rows styled', completion.hardRows === 5, String(completion.hardRows));
    await cdp.shot('07-completion-main.png');

    /* ---------------- Переход в хардкор ---------------- */
    await cdp.eval(`document.querySelector('#btnHardcore').click()`);
    await sleep(600);
    const hard = await cdp.eval(`(() => ({
      counter: document.querySelector('#levelCounter').textContent.trim(),
      name: document.querySelector('#levelName').textContent,
      hardMode: document.body.classList.contains('hard-mode'),
      theme: document.querySelector('#levelTheme').textContent,
      buttonBg: getComputedStyle(document.querySelector('#btnCheck')).backgroundImage,
      cellBorder: getComputedStyle(document.querySelector('.cell:focus') || document.querySelector('.cell')).borderTopColor,
      note: document.querySelector('#cipherNote').textContent.trim(),
      cipher: document.querySelector('#cipherText').textContent.trim(),
      hardCipherClass: document.querySelector('#cipherText').classList.contains('cipher-hard')
    }))()`);
    check('hardcore level opens', hard.counter.includes('11 / 15'), hard.counter);
    check('hardcore title Base64', hard.name === 'Base64', hard.name);
    check('hard-mode class on body', hard.hardMode);
    check('hardcore theme badge', hard.theme === 'ХАРДКОР', hard.theme);
    check('orange primary button', /rgb\(255, 154|rgb\(255, 176|255, 106, 0/.test(hard.buttonBg) || hard.buttonBg.includes('255'), hard.buttonBg.slice(0, 80));
    check('cipher styled hard', hard.hardCipherClass);
    await cdp.shot('08-hardcore-level11.png');

    /* Справка в оранжевом режиме */
    const ref11 = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const card = document.querySelector('#refBody .ref-card .ref-card-small');
      const steps = document.querySelectorAll('#refBody .ref-steps li').length;
      return { cards: document.querySelectorAll('#refBody .ref-card').length,
               smallColor: getComputedStyle(card).color,
               steps,
               stepColor: steps ? getComputedStyle(document.querySelector('#refBody .ref-steps li')).color : '' };
    })()`);
    check('base64 reference has 64 cards', ref11.cards === 64, String(ref11.cards));
    check('hardcore reference keeps steps', ref11.steps >= 3, String(ref11.steps));
    await cdp.shot('09-hardcore-reference.png');

    /* ---------------- Проходим хардкор 11–15 ---------------- */
    for (let level = 11; level <= 15; level += 1) {
      if (level > 11) {
        await cdp.eval(`(() => {
          const overlay = document.querySelector('#successOverlay');
          if (!overlay.classList.contains('hidden')) document.querySelector('#btnSuccessNext').click();
        })()`);
        await sleep(400);
      }
      const counter = await cdp.eval(`document.querySelector('#levelCounter').textContent.trim()`);
      check(`level ${level} opened`, counter.includes(String(level).padStart(2, '0')), counter);
      const hardMode = await cdp.eval(`document.body.classList.contains('hard-mode')`);
      check(`level ${level} orange theme`, hardMode);

      if (level === 15) {
        // Финальный уровень — через «атаку по словарю»
        const bruteVisible = await cdp.eval(`!document.querySelector('#btnBrute').classList.contains('hidden')`);
        check('brute button on hash level', bruteVisible);
        await cdp.shot('10-hash-level.png');
        await cdp.eval(`document.querySelector('#btnBrute').click()`);
        await sleep(1200);
        const logLines = await cdp.eval(`document.querySelectorAll('#bruteLog .brute-line').length`);
        check('brute log appearing', logLines >= 2, String(logLines));
        await cdp.shot('11-brute-log.png');
        await sleep(3200);
        const bruteDone = await cdp.eval(`!document.querySelector('#successOverlay').classList.contains('hidden')`);
        const bruteTitle = await cdp.eval(`document.querySelector('#successTitle').textContent`);
        check('brute force solves level', bruteDone, bruteTitle);
        check('brute success title', bruteTitle.includes('перебор'), bruteTitle);
      } else {
        await cdp.eval(answerLevel(level));
        await sleep(400);
        const solved = await cdp.eval(`!document.querySelector('#successOverlay').classList.contains('hidden')`);
        check(`level ${level} solved`, solved);
      }
    }

    /* ---------------- Финал ---------------- */
    await cdp.eval(`document.querySelector('#btnSuccessNext').click()`);
    await sleep(900);
    const final = await cdp.eval(`(() => ({
      screen: document.querySelector('#screen-complete').classList.contains('active'),
      eyebrow: document.querySelector('#completeEyebrow').textContent.trim(),
      title: document.querySelector('#completeTitle').textContent.replace(/\\s+/g,' ').trim(),
      lead: document.querySelector('#completeLead').textContent.trim(),
      hardBtnHidden: document.querySelector('#btnHardcore').classList.contains('hidden'),
      stats: document.querySelector('#completeStats').textContent.replace(/\\s+/g,' ').trim(),
      stored: JSON.parse(localStorage.getItem('cipher-machine-progress-v1')).levels.filter(l => l.solved).length
    }))()`);
    check('final screen', final.screen);
    check('final eyebrow', final.eyebrow.includes('МАКСИМУМ'), final.eyebrow);
    check('final title', final.title.includes('15'), final.title);
    check('hardcore button hidden at end', final.hardBtnHidden);
    check('all 15 saved', final.stored === 15, String(final.stored));
    await cdp.shot('12-complete-final.png');

    /* ---------------- Карта после прохождения ---------------- */
    await cdp.eval(`document.querySelector('#btnCompleteRoadmap').click()`);
    await sleep(800);
    const roadFinal = await cdp.eval(`(() => {
      const bonus = [...document.querySelectorAll('#roadmapNodesBonus .node')];
      return {
        solvedBonus: bonus.filter(n => n.classList.contains('node-solved')).length,
        anyLocked: bonus.some(n => n.classList.contains('node-locked')),
        panelLocked: document.querySelector('#roadmapMapHard').classList.contains('is-locked-hard'),
        note: document.querySelector('#bonusNote').textContent.trim(),
        fill: Number(document.querySelector('#roadmapMapHard .route-fill').style.strokeDashoffset),
        total: document.querySelector('#roadmapMapHard .route-fill').getTotalLength(),
        continueBtn: document.querySelector('#btnRoadmapContinue').textContent.trim()
      };
    })()`);
    check('all hardcore nodes solved', roadFinal.solvedBonus === 5, String(roadFinal.solvedBonus));
    check('no locked hardcore nodes', !roadFinal.anyLocked);
    check('hardcore panel undimmed', !roadFinal.panelLocked);
    check('hardcore route fully filled', Math.abs(roadFinal.fill) < 2, `${roadFinal.fill}/${roadFinal.total}`);
    check('hardcore note updated', roadFinal.note.includes('пройдены'), roadFinal.note);
    await cdp.shot('13-roadmap-complete.png');

    /* ---------------- Перезагрузка: прогресс сохранён ---------------- */
    await cdp.send('Page.reload');
    await sleep(900);
    const persisted = await cdp.eval(`(() => ({
      stats: document.querySelector('#startStats').textContent.replace(/\\s+/g,' ').trim(),
      play: document.querySelector('#btnPlay').textContent.trim(),
      hardButton: document.querySelector('#btnPlay').textContent.includes('Пройти')
    }))()`);
    check('progress persists', persisted.stats.includes('5/5') && persisted.stats.includes('10/10'), persisted.stats);
    check('play becomes restart', persisted.play.includes('Пройти'), persisted.play);
    await cdp.shot('14-start-final.png');

    /* ---------------- Хэш показан группами по 8 символов ---------------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2,
      levels: Array.from({length:15}, (_, i) => ({ solved: i < 14, bestMs: i < 14 ? 40000 : null, hints: [] })),
      updatedAt: Date.now()
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const hashView = await cdp.eval(`(() => {
      const tokens = [...document.querySelectorAll('#cipherText .cipher-token')];
      return {
        name: document.querySelector('#levelName').textContent,
        counter: document.querySelector('#levelCounter').textContent.trim(),
        tokens: tokens.length,
        groups: tokens.map(t => t.textContent),
        allEight: tokens.every(t => t.textContent.length === 8),
        full: tokens.map(t => t.textContent).join(''),
        overflow: document.querySelector('#cipherText').scrollWidth - document.querySelector('#cipherText').clientWidth
      };
    })()`);
    check('hash level opened', hashView.name === 'SHA-256 (хэш)', hashView.name);
    check('hash counter 15/15', hashView.counter.includes('15 / 15'), hashView.counter);
    check('hash split into 8 groups', hashView.tokens === 8, String(hashView.tokens));
    check('hash groups of 8 chars', hashView.allEight, hashView.groups.join('|'));
    check('hash total 64 hex', hashView.full.length === 64 && /^[0-9a-f]{64}$/.test(hashView.full), hashView.full.slice(0, 20));
    check('hash block fits', hashView.overflow <= 1, String(hashView.overflow));
    await cdp.shot('15-hash-blocks.png');

    check('no JS errors', (await cdp.eval(`window.__errs.length`)) === 0, JSON.stringify(await cdp.eval(`window.__errs`)));
  } catch (err) {
    console.error('TEST ERROR:', err);
    errors.push('test crashed: ' + err.message);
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
