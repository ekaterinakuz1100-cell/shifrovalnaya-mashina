/* Визуальный аудит: цвета хардкора, геометрия карточек, клавиатуры, подписи. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8127;
const CDP_PORT = 9338;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, `.chrome-test-style-${Date.now()}`);
const SHOTS = path.join(__dirname, 'shots', 'style');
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
  async shot(name) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64')); }
}

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label + (extra ? ' — ' + extra : ''));
};

const parseColor = (c) => {
  const value = String(c || '').trim();
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) return h.split('').map((x) => parseInt(x + x, 16));
    return [h.slice(0, 2), h.slice(2, 4), h.slice(4, 6)].map((x) => parseInt(x, 16));
  }
  return (value.match(/[\d.]+/g) || []).map(Number);
};
const isOrange = (c) => {
  const [r, g, b] = parseColor(c);
  // Тёплый оттенок: красный доминирует, синий заметно ниже.
  return r >= 180 && r > g && g >= b && r - b >= 40;
};
const isGreen = (c) => {
  const [r, g, b] = parseColor(c);
  return g > 150 && g > r && b < g;
};
/** Мягкий тёплый оттенок — для приглушённых рамок и фонов. */
const isWarm = (c) => {
  const [r, g, b] = parseColor(c);
  return r > g && g >= b && r - b >= 15;
};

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
    await cdp.eval(`localStorage.clear()`);
    await cdp.send('Page.reload');
    await sleep(900);

    /* ---------- Подпись автора ---------- */
    const foot = await cdp.eval(`(() => {
      const el = document.querySelector('.start-foot');
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { text: el.textContent.trim(), color: s.color, bg: s.backgroundColor, border: s.borderTopColor,
               radius: s.borderRadius, padding: s.padding, size: parseFloat(s.fontSize),
               inViewport: r.bottom <= window.innerHeight + 1, width: Math.round(r.width) };
    })()`);
    check('signature text exact',
      foot.text === 'Выполнено студенткой КМПО РАНХиГС, группы 412ИС-23, Кузнецовой Екатериной', foot.text);
    check('signature has chip styling', foot.radius === '999px' && parseFloat(foot.padding) > 5, `${foot.radius} / ${foot.padding}`);
    check('signature readable size', foot.size >= 10, String(foot.size));
    check('signature visible without scroll', foot.inViewport, String(foot.inViewport));
    await cdp.shot('01-start-signature.png');

    /* ---------- Карточки алфавита ---------- */
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const cards = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const list = [...document.querySelectorAll('#refBody .ref-card')];
      const sample = list[0];
      const big = sample.querySelector('.ref-card-big');
      const small = sample.querySelector('.ref-card-small');
      const bigS = getComputedStyle(big);
      const smallS = getComputedStyle(small);
      const bigR = big.getBoundingClientRect();
      const smallR = small.getBoundingClientRect();
      const cardR = sample.getBoundingClientRect();
      const gap = list.length > 1 ? list[1].getBoundingClientRect().left - list[0].getBoundingClientRect().right : 0;
      return {
        count: list.length,
        bigSize: parseFloat(bigS.fontSize),
        smallSize: parseFloat(smallS.fontSize),
        ratio: parseFloat(bigS.fontSize) / parseFloat(smallS.fontSize),
        smallInTopRight: (smallR.right > bigR.right - 2) && (smallR.top < bigR.top + 2),
        smallInsideCard: smallR.right <= cardR.right + 1 && smallR.top >= cardR.top - 1,
        gap: Math.round(gap),
        cardHeight: Math.round(cardR.height),
        all32: list.length === 32,
        letters: list.slice(0, 4).map(c => c.querySelector('.ref-card-big').textContent).join(''),
        numbers: list.slice(0, 4).map(c => c.querySelector('.ref-card-small').textContent).join(',')
      };
    })()`);
    check('32 alphabet cards', cards.all32, String(cards.count));
    check('cards: letter 2x larger than counter', cards.ratio >= 1.8, `ratio=${cards.ratio.toFixed(2)}`);
    check('cards: counter top-right', cards.smallInTopRight, JSON.stringify({ inside: cards.smallInsideCard }));
    check('cards: counter fits inside', cards.smallInsideCard);
    check('cards: grid gap', cards.gap >= 4, String(cards.gap));
    check('cards: readable height', cards.cardHeight >= 44, String(cards.cardHeight));
    check('cards: letters АБВГ', cards.letters === 'АБВГ', cards.letters);
    check('cards: numbers 1,2,3,4', cards.numbers === '1,2,3,4', cards.numbers);
    await cdp.shot('02-alphabet-cards.png');

    /* ---------- Английский алфавит (Base64) ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 10, bestMs: i < 10 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const b64 = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const list = [...document.querySelectorAll('#refBody .ref-card')];
      return {
        count: list.length,
        first: list[0].querySelector('.ref-card-big').textContent + '/' + list[0].querySelector('.ref-card-small').textContent,
        last: list[list.length - 1].querySelector('.ref-card-big').textContent + '/' + list[list.length - 1].querySelector('.ref-card-small').textContent,
        hasPlus: list.some(c => c.querySelector('.ref-card-big').textContent === '+'),
        hasSlash: list.some(c => c.querySelector('.ref-card-big').textContent === '/'),
        latin: list.filter(c => /^[A-Za-z]$/.test(c.querySelector('.ref-card-big').textContent)).length
      };
    })()`);
    check('base64 has 64 cards', b64.count === 64, String(b64.count));
    check('base64 first A/0', b64.first === 'A/0', b64.first);
    check('base64 last //63', b64.last === '//63', b64.last);
    check('base64 includes + and /', b64.hasPlus && b64.hasSlash);
    check('base64 has 52 latin letters', b64.latin === 52, String(b64.latin));
    await cdp.shot('03-base64-alphabet.png');

    /* ---------- Клавиатура ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 5, bestMs: i < 5 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const kbd = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const wrap = document.querySelector('#refBody .kbd-wrap');
      const frame = document.querySelector('#refBody .kbd-frame');
      const rows = [...document.querySelectorAll('#refBody .kbd-row')];
      const keys = [...document.querySelectorAll('#refBody .kbd-key')];
      const keyStyle = getComputedStyle(keys[0]);
      const rowLefts = rows.map(r => Math.round(r.getBoundingClientRect().left + parseFloat(getComputedStyle(r).paddingLeft)));
      const rowTops = rows.map(r => Math.round(r.getBoundingClientRect().top));
      const frameR = frame.getBoundingClientRect();
      const lastKey = keys[keys.length - 1].getBoundingClientRect();
      return {
        hasWrap: !!wrap,
        frameBorder: getComputedStyle(frame).borderTopWidth,
        frameBg: getComputedStyle(frame).backgroundImage,
        keyBg: keyStyle.backgroundImage,
        keyBorder: keyStyle.borderBottomWidth,
        keyShadow: keyStyle.boxShadow !== 'none',
        keyW: Math.round(keys[0].getBoundingClientRect().width),
        keyH: Math.round(keys[0].getBoundingClientRect().height),
        rows: rows.length,
        rowLengths: rows.map(r => r.querySelectorAll('.kbd-key').length),
        offsets: rowLefts.map(l => l - rowLefts[0]),
        rowSpacing: rowTops[1] - rowTops[0],
        insideFrame: lastKey.right <= frameR.right + 1 && lastKey.bottom <= frameR.bottom + 1,
        caption: document.querySelector('#refBody .kbd-caption').textContent.replace(/\\s+/g,' ').trim()
      };
    })()`);
    check('keyboard wrapper present', kbd.hasWrap);
    check('keyboard frame styled', kbd.frameBorder !== '0px' && kbd.frameBg.includes('gradient'), kbd.frameBg.slice(0, 40));
    check('keys look 3d', kbd.keyBorder === '2px' && kbd.keyShadow, `border=${kbd.keyBorder}`);
    check('keyboard rows 12/11/9', kbd.rowLengths.join('/') === '12/11/9', kbd.rowLengths.join('/'));
    check('keyboard staggered offsets', kbd.offsets[1] > 0 && kbd.offsets[2] > kbd.offsets[1], JSON.stringify(kbd.offsets));
    check('keyboard rows separated', kbd.rowSpacing >= 26, String(kbd.rowSpacing));
    check('keys inside frame', kbd.insideFrame);
    check('keyboard caption explains shift', kbd.caption.includes('слева') && kbd.caption.includes('справа'), kbd.caption);
    await cdp.shot('04-keyboard.png');

    /* ---------- Двоичная справка ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 7, bestMs: i < 7 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const bin = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const cells = [...document.querySelectorAll('#refBody .bit-cell')];
      const ex = document.querySelector('#refBody .bits-example');
      return {
        cells: cells.length,
        weights: cells.map(c => c.querySelector('.bit-weight').textContent).join(' '),
        bits: cells.map(c => c.querySelector('.bit-value').textContent).join(''),
        weightColor: getComputedStyle(cells[0].querySelector('.bit-weight')).color,
        calc: document.querySelector('#refBody .bits-calc').textContent.trim(),
        letter: document.querySelector('#refBody .bits-letter').textContent,
        letterColor: getComputedStyle(document.querySelector('#refBody .bits-letter')).color,
        exBg: getComputedStyle(ex).backgroundColor,
        cards: [...document.querySelectorAll('#refBody .ref-card')].length,
        steps: [...document.querySelectorAll('#refBody .ref-steps li')].map(li => li.textContent.trim())
      };
    })()`);
    check('bits: 8 cells with weights', bin.cells === 8 && bin.weights === '128 64 32 16 8 4 2 1', bin.weights);
    check('bits: example bits row', bin.bits === '11000001', bin.bits);
    check('bits: calculation shown', bin.calc === '128 + 64 + 1 = 193', bin.calc);
    check('bits: letter result', bin.letter === 'Б', bin.letter);
    check('bits: 32 byte cards', bin.cards === 32, String(bin.cards));
    check('bits: step instructions', bin.steps.length === 3 && bin.steps[0].includes('веса'), JSON.stringify(bin.steps[0]));
    await cdp.shot('05-binary-reference.png');

    /* ---------- Морзе и RLE ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 12, bestMs: i < 12 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const morse = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const cards = [...document.querySelectorAll('#refBody .ref-card')];
      const find = ch => {
        const c = cards.find(x => x.querySelector('.ref-card-big').textContent === ch);
        return c ? c.querySelector('.ref-card-small').textContent : null;
      };
      return { count: cards.length, s: find('С'), i: find('И'), g: find('Г'), n: find('Н'), a: find('А'), l: find('Л') };
    })()`);
    check('morse: 32 cards', morse.count === 32, String(morse.count));
    check('morse: С = ···', morse.s === '···', morse.s);
    check('morse: И = ··', morse.i === '··', morse.i);
    check('morse: Г = --·', morse.g === '--·', morse.g);
    check('morse: Л = ·-··', morse.l === '·-··', morse.l);
    await cdp.shot('06-morse-reference.png');

    /* ---------- Оранжевый хардкор ---------- */
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 11, bestMs: i < 11 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(800);
    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(600);
    const hard = await cdp.eval(`(() => {
      const cs = getComputedStyle(document.body);
      const cell = document.querySelector('.cell');
      const label = document.querySelector('#levelTheme');
      const badge = getComputedStyle(label);
      const btn = getComputedStyle(document.querySelector('#btnCheck'));
      const cipher = getComputedStyle(document.querySelector('#cipherText'));
      const panel = getComputedStyle(document.querySelector('.main-panel'));
      return {
        hardMode: document.body.classList.contains('hard-mode'),
        green: cs.getPropertyValue('--green').trim(),
        cyan: cs.getPropertyValue('--cyan').trim(),
        bgImage: cs.backgroundImage.slice(0, 60),
        badgeColor: badge.color,
        badgeBorder: badge.borderTopColor,
        btnBg: btn.backgroundImage,
        cipherColor: cipher.color,
        panelBorder: panel.borderTopColor,
        cellBorder: getComputedStyle(cell).borderTopColor,
        bodyBg: cs.backgroundColor
      };
    })()`);
    check('hard-mode active', hard.hardMode);
    check('hard-mode green -> orange', isOrange(hard.green), hard.green);
    check('hard-mode cyan -> amber', isOrange(hard.cyan), hard.cyan);
    check('hard badge orange', isOrange(hard.badgeColor), hard.badgeColor);
    check('hard button orange gradient', hard.btnBg.includes('255') && /rgb\(255, (176|154|122)/.test(hard.btnBg), hard.btnBg.slice(0, 60));
    check('hard cipher warm color', isOrange(hard.cipherColor), hard.cipherColor);
    check('hard panel border warm', isWarm(hard.panelBorder), hard.panelBorder);
    await cdp.shot('07-hardcore-orange.png');

    /* Возврат к обычному уровню снимает оранжевый режим */
    await cdp.eval(`document.querySelector('#btnLevelRoadmap').click()`);
    await sleep(700);
    await cdp.eval(`document.querySelectorAll('#roadmapNodes .node')[0].click()`);
    await sleep(600);
    const normal = await cdp.eval(`(() => ({
      hardMode: document.body.classList.contains('hard-mode'),
      green: getComputedStyle(document.body).getPropertyValue('--green').trim()
    }))()`);
    check('normal level resets colors', !normal.hardMode && isGreen(normal.green), normal.green);
    await cdp.shot('08-back-to-normal.png');

    /* ---------- Карта: хардкор-секция ---------- */
    await cdp.eval(`document.querySelector('#btnLevelRoadmap').click()`);
    await sleep(800);
    const map = await cdp.eval(`(() => {
      const bonus = [...document.querySelectorAll('#roadmapNodesBonus .node')];
      const first = bonus[0];
      const num = first.querySelector('.node-num');
      const sep = document.querySelector('.bonus-sep');
      const sepStyle = getComputedStyle(sep);
      const svgFill = document.querySelector('#roadmapMapHard .route-fill');
      return {
        count: bonus.length,
        allHardClass: bonus.every(n => n.classList.contains('node-hard')),
        numColor: getComputedStyle(num).color,
        borderColor: getComputedStyle(first).borderTopColor,
        sepBorder: sepStyle.borderTopColor,
        sepBg: sepStyle.backgroundImage,
        titleColor: getComputedStyle(document.querySelector('.bonus-title')).color,
        fillStroke: getComputedStyle(svgFill).stroke,
        solvedBonus: bonus.filter(n => n.classList.contains('node-solved')).length,
        lockedBonus: bonus.filter(n => n.classList.contains('node-locked')).length,
        currentBonus: bonus.filter(n => n.classList.contains('node-current')).length,
        mainSolved: document.querySelectorAll('#roadmapNodes .node-solved').length
      };
    })()`);
    check('bonus nodes count 5', map.count === 5, String(map.count));
    check('bonus nodes hard styled', map.allHardClass);
    check('bonus node number orange', isOrange(map.numColor), map.numColor);
    check('bonus separator orange', isOrange(map.sepBorder), map.sepBorder);
    check('bonus title orange', isOrange(map.titleColor), map.titleColor);
    check('bonus route orange stroke', map.fillStroke.includes('255') || map.fillStroke.includes('url'), map.fillStroke);
    check('bonus progress synced', map.solvedBonus === 1 && map.lockedBonus === 3 &&
      map.currentBonus === 1, `solved=${map.solvedBonus} locked=${map.lockedBonus} current=${map.currentBonus}`);
    await cdp.shot('09-roadmap-hardcore.png');

    /* ---------- Мобильный вид ---------- */
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
    await sleep(400);
    await cdp.eval(`localStorage.setItem('cipher-machine-progress-v1', JSON.stringify({
      version: 2, levels: Array.from({length:15}, (_, i) => ({ solved: i < 10, bestMs: i < 10 ? 40000 : null, hints: [] }))
    }))`);
    await cdp.send('Page.reload');
    await sleep(900);
    const mobileFoot = await cdp.eval(`(() => {
      const el = document.querySelector('.start-foot');
      const r = el.getBoundingClientRect();
      return { width: Math.round(r.width), viewport: window.innerWidth,
               overflow: document.documentElement.scrollWidth - window.innerWidth,
               lines: Math.round(r.height / parseFloat(getComputedStyle(el).lineHeight)) };
    })()`);
    check('mobile signature fits', mobileFoot.width <= mobileFoot.viewport && mobileFoot.overflow <= 1,
      JSON.stringify(mobileFoot));
    await cdp.shot('10-mobile-signature.png');

    await cdp.eval(`document.querySelector('#btnPlay').click()`);
    await sleep(500);
    const mobileRef = await cdp.eval(`(() => {
      document.querySelector('#refBox').open = true;
      const cards = [...document.querySelectorAll('#refBody .ref-card')];
      const r = cards[0].getBoundingClientRect();
      return { count: cards.length, cardW: Math.round(r.width), cardH: Math.round(r.height),
               overflow: document.documentElement.scrollWidth - window.innerWidth,
               columns: new Set(cards.map(c => Math.round(c.getBoundingClientRect().left))).size };
    })()`);
    check('mobile cards grid', mobileRef.count === 64, String(mobileRef.count));
    check('mobile cards readable', mobileRef.cardW >= 36 && mobileRef.cardH >= 40, JSON.stringify(mobileRef));
    check('mobile no overflow with reference', mobileRef.overflow <= 1, String(mobileRef.overflow));
    await cdp.shot('11-mobile-reference.png');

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
