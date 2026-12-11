/* Статическая проверка разметки: дубли id, «висячие» id, внешние ссылки. */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const duplicates = ids.filter((value, index) => ids.indexOf(value) !== index);

const used = new Set([...js.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]));

// id, которые создаются динамически в JS, и id-цели из aria-labelledby / SVG-градиента.
const dynamicIds = new Set([...js.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));
const ariaTargets = new Set([
  ...[...html.matchAll(/aria-labelledby="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)),
  ...[...html.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]),
  ...[...css.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1])
]);

const missing = [...used].filter((id) => !ids.includes(id) && !dynamicIds.has(id));
const unreferenced = ids.filter(
  (id) =>
    !used.has(id) &&
    !js.includes(id) &&
    !ariaTargets.has(id) &&
    !(id.startsWith('screen-') && js.includes('screen-${'))
);

const refs = [...html.matchAll(/<(?:script|link|img)[^>]*(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
const external = refs.filter((url) => /^(?:https?:)?\/\//.test(url));

// Проверяем, что все классы из JS/CSS-селекторов существуют хотя бы в одном месте.
const classesInHtml = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
const classesInJs = new Set(
  [...js.matchAll(/classList\.(?:add|toggle|remove)\('([A-Za-z0-9_-]+)'/g)].map((m) => m[1])
);
const classesInCss = new Set([...css.matchAll(/\.([A-Za-z][A-Za-z0-9_-]*)/g)].map((m) => m[1]));
const jsOnly = [...classesInJs].filter((c) => !classesInHtml.has(c) && !classesInCss.has(c));

const errors = [];
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) errors.push(label);
};

check('no duplicate ids', duplicates.length === 0, duplicates.join(','));
check('all referenced ids exist', missing.length === 0, missing.join(','));
check('no unreferenced ids', unreferenced.length === 0, unreferenced.join(','));
check('no external resources', external.length === 0, external.join(','));
check('no orphan classes in JS', jsOnly.length === 0, jsOnly.join(','));
check('html has 4 screens', (html.match(/class="screen /g) || []).length === 4,
  String((html.match(/class="screen /g) || []).length));
check('no inline event handlers', !/\son(click|load|error)=/i.test(html));
check('lang is ru', /<html lang="ru">/.test(html));
check('viewport meta', /name="viewport"/.test(html));
check('buttons have type', !/<button(?![^>]*type=)/.test(html));
check('level count in config', (fs.readFileSync(path.join(ROOT, 'levels.js'), 'utf8').match(/^\s{4}id: \d+,$/gm) || []).length === 15);
check('hardcore section in html', /roadmapMapHard|roadmapNodesBonus/.test(html));
check('reference container present', /id="refBody"/.test(html));
check('brute force button present', /id="btnBrute"/.test(html));
check('author signature present', /КМПО РАНХиГС/.test(html));

console.log(errors.length ? `\n${errors.length} FAILURE(S)` : '\nALL CHECKS PASSED');
process.exit(errors.length ? 1 : 0);
