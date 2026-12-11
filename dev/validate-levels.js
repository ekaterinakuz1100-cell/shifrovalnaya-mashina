const { LEVELS } = require('../levels.js');

const A32 = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const A33 = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const idx32 = ch => A32.indexOf(ch);
const idx33 = ch => A33.indexOf(ch);

const errors = [];
const check = (name, cond, detail = '') => {
  if (!cond) errors.push(`${name}: ${detail}`);
};

LEVELS.forEach(l => {
  check(`level ${l.id} length`, l.answer.length === l.length, `answer=${l.answer} (${l.answer.length}) length=${l.length}`);
  check(`level ${l.id} answer uppercase`, l.answer === l.answer.toUpperCase());
  check(`level ${l.id} no Yo in answer`, !l.answer.includes('Ё'));
  check(`level ${l.id} hints`, !!l.hint15 && !!l.hint25);
});

// 1. Caesar +1 (A32)
{
  const l = LEVELS[0];
  const enc = [...l.answer].map(ch => A32[(idx32(ch) + 1) % 32]).join('');
  check('caesar', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 2. Atbash (A32)
{
  const l = LEVELS[1];
  const enc = [...l.answer].map(ch => A32[31 - idx32(ch)]).join('');
  check('atbash', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 3. ROT16 (A32)
{
  const l = LEVELS[2];
  const enc = [...l.answer].map(ch => A32[(idx32(ch) + 16) % 32]).join('');
  check('rot16', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 4. Anagram
{
  const l = LEVELS[3];
  const sort = s => [...s].sort().join('');
  check('anagram', sort(l.answer) === sort(l.encrypted.replace(/\s/g, '')), 'letters differ');
}

// 5. letter:position pairs
{
  const l = LEVELS[4];
  const pairs = l.encrypted.split(/\s+/).map(p => p.split(':'));
  const arr = Array(l.length).fill('');
  pairs.forEach(([pos, ch]) => { arr[Number(pos) - 1] = ch; });
  check('letter-position', arr.join('') === l.answer, `expected ${arr.join('')}, got ${l.answer}`);
}

// 6. QWERTY right shift
{
  const l = LEVELS[5];
  const rows = ['ЙЦУКЕНГШЩЗХЪ', 'ФЫВАПРОЛДЖЭ', 'ЯЧСМИТЬБЮ'];
  const right = {};
  rows.forEach(row => {
    for (let i = 0; i < row.length - 1; i++) right[row[i]] = row[i + 1];
  });
  const enc = [...l.answer].map(ch => right[ch] || '?').join('');
  check('qwerty', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 7. A1Z26 (A32)
{
  const l = LEVELS[6];
  const enc = [...l.answer].map(ch => idx32(ch) + 1).join(' ');
  check('a1z26', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 8. Binary CP1251
{
  const l = LEVELS[7];
  const enc = [...l.answer].map(ch => {
    const cp = 0xC0 + idx32(ch); // А=0xC0
    return cp.toString(2).padStart(8, '0');
  }).join(' ');
  check('binary cp1251', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 9. Hex UTF-8
{
  const l = LEVELS[8];
  const enc = [...l.answer].map(ch => {
    const cp = 0x410 + idx32(ch);
    const bytes = Buffer.from(String.fromCodePoint(cp), 'utf8');
    return [...bytes].map(b => b.toString(16).toUpperCase().padStart(2, '0')).join('');
  }).join(' ');
  check('hex utf8', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
}

// 10. XOR + A1Z26 (A32)
{
  const l = LEVELS[9];
  const enc = [...l.answer].map(ch => (idx32(ch) + 1) ^ 7).join(' ');
  check('xor', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
  const dec = l.encrypted.split(/\s+/).map(n => A32[(Number(n) ^ 7) - 1]).join('');
  check('xor decode', dec === l.answer, `decoded ${dec}`);
}

// 11. Base64 (UTF-8)
{
  const l = LEVELS[10];
  const enc = Buffer.from(l.answer, 'utf8').toString('base64');
  check('base64', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
  const dec = Buffer.from(l.encrypted, 'base64').toString('utf8');
  check('base64 decode', dec === l.answer, `decoded ${dec}`);
}

// 12. URL-encoding (UTF-8, %XX на каждый байт, буквы разделены пробелом)
{
  const l = LEVELS[11];
  const enc = [...l.answer]
    .map(ch => [...Buffer.from(ch, 'utf8')]
      .map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0'))
      .join(''))
    .join(' ');
  check('url-encoding', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
  const dec = decodeURIComponent(l.encrypted.replace(/\s+/g, ''));
  check('url decode', dec === l.answer, `decoded ${dec}`);
}

// 13. Азбука Морзе
{
  const { MORSE } = require('../levels.js');
  const l = LEVELS[12];
  const enc = [...l.answer].map(ch => MORSE[ch]).join(' ');
  check('morse', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
  const reverse = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
  const dec = l.encrypted.split(/\s+/).map(code => reverse[code]).join('');
  check('morse decode', dec === l.answer, `decoded ${dec}`);
}

// 14. RLE
{
  const l = LEVELS[13];
  const enc = (() => {
    const out = [];
    let i = 0;
    while (i < l.answer.length) {
      let j = i;
      while (j < l.answer.length && l.answer[j] === l.answer[i]) j++;
      out.push(`${j - i}${l.answer[i]}`);
      i = j;
    }
    return out.join(' ');
  })();
  check('rle', enc === l.encrypted, `expected ${enc}, got ${l.encrypted}`);
  const dec = l.encrypted.split(/\s+/)
    .map(pair => pair[1].repeat(Number(pair[0])))
    .join('');
  check('rle decode', dec === l.answer, `decoded ${dec}`);
}

// 15. SHA-256 (необратимый)
{
  const crypto = require('crypto');
  const l = LEVELS[14];
  const digest = crypto.createHash('sha256').update(l.answer, 'utf8').digest('hex');
  const shown = l.encrypted.replace(/\s+/g, '');
  check('sha256', digest === shown, `expected ${digest}, got ${shown}`);
  check('sha256 length', shown.length === 64, String(shown.length));
  check('sha256 shown in groups', l.encrypted.split(/\s+/).every(g => g.length === 8), l.encrypted);
}

// Группы и справка
{
  const hard = LEVELS.filter(l => l.theme === 'hard');
  check('hardcore group size', hard.length === 5, String(hard.length));
  check('main group size', LEVELS.length - hard.length === 10, String(LEVELS.length - hard.length));
  check('unique answers', new Set(LEVELS.map(l => l.answer)).size === LEVELS.length);
  check('unique ciphers', new Set(LEVELS.map(l => l.cipher)).size === LEVELS.length);
  check('ids sequential', LEVELS.every((l, i) => l.id === i + 1));
  check('reference is array', LEVELS.every(l => Array.isArray(l.reference) && l.reference.length > 0));
  check('reference blocks typed', LEVELS.every(l =>
    l.reference.every(b => ['cards', 'keyboard', 'bits', 'chips', 'steps', 'note'].includes(b.type))));
}

if (errors.length) {
  console.error('FAIL\n' + errors.join('\n'));
  process.exit(1);
}
console.log(`OK: all ${LEVELS.length} levels validated`);
LEVELS.forEach(l => console.log(
  `${String(l.id).padStart(2)}. ${l.theme.padEnd(10)} ${l.title.padEnd(18)} ${l.answer.padEnd(10)} <- ${l.encrypted}`
));
