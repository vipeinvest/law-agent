#!/usr/bin/env node
/* Smoke test for English Explorer.
 *   node tests/smoke.cjs                  # tests public/ with a strict CSP
 *   node tests/smoke.cjs --url https://…   # tests a deployed copy
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const args = process.argv.slice(2);
const opt = (n, d) => (args.indexOf(n) >= 0 ? args[args.indexOf(n) + 1] : d);
const ROOT = path.join(__dirname, '..');
const shots = path.join(ROOT, 'tests', 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'";
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
function serve(dir) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    if (!p || p.endsWith('/')) p += 'index.html';
    const file = path.join(dir, path.normalize(p));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (page) => page.evaluate(() => window.__en.round);

// A stand-in English voice: headless browsers have none, and the checks need to see what would be spoken.
const VOICE = () => {
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  window.speechSynthesis.getVoices = () => [{ lang: 'en-GB', name: 'Daniel', localService: true }];
  window.speechSynthesis.speak = () => {};
  window.speechSynthesis.cancel = () => {};
};

// Solves the open round. wrongFirst: one wrong answer before the right one.
async function solve(page, wrongFirst) {
  const r = await R(page);
  if (r.type === 'intro') return r;
  if (r.type === 'spell' || r.type === 'build') {
    const parts = r.type === 'spell' ? [...r.en].filter((ch) => /[a-z]/i.test(ch)) : r.sentence.split(' ');
    const place = async (order) => {
      for (const text of order) {
        const tiles = page.locator('#stage .tiles .tile:not(.used)');
        const n = await tiles.count();
        for (let i = 0; i < n; i++) if ((await tiles.nth(i).textContent()) === text) { await tiles.nth(i).click(); break; }
      }
    };
    if (wrongFirst && parts.length > 1 && parts[0] !== parts[parts.length - 1]) await place([...parts].reverse());
    await place(parts);
  } else {
    if (wrongFirst) await page.locator(`#stage .choice:not([data-id="${r.id}"])`).first().click();
    await page.locator(`#stage .choice[data-id="${r.id}"]`).click();
  }
  return r;
}
async function runMission(page, onRound) {
  const types = [];
  for (let i = 0; i < 60 && (await page.evaluate(() => window.__en.view)) === 'play'; i++) {
    const r = await solve(page, false);
    types.push(r.type);
    if (onRound) await onRound(r, i);
    await page.click('#btnNext');
  }
  return types;
}

async function dataChecks(page) {
  console.log('\n▶ Inhalte');
  const d = await page.evaluate(() => {
    const all = window.__en.all;
    const units = [...new Set(all.map((w) => w.unit))];
    const dupPic = units.filter((u) => { const p = all.filter((w) => w.unit === u).map((w) => w.pic); return new Set(p).size !== p.length; });
    const en = all.map((w) => w.en.toLowerCase());
    const texts = window.__en.texts();
    return { n: all.length, units: units.length, dupPic, dupWord: en.length - new Set(en).size, bad: all.filter((w) => !w.de || !w.pic || !/\w/.test(w.sentence) || w.sentence.includes('{')).map((w) => w.id), small: units.filter((u) => all.filter((w) => w.unit === u).length < 8), texts: texts.length, keys: new Set(texts.map((t) => t.key)).size, long: all.filter((w) => w.sentence.split(' ').length > 7).length };
  });
  check('12 topics with 100 words', d.units === 12 && d.n === 100, `${d.units} topics, ${d.n} words`);
  check('every word has a picture, a German meaning and a sentence', d.bad.length === 0, d.bad.join(','));
  check('pictures are unique inside each topic, no word appears twice', d.dupPic.length === 0 && d.dupWord === 0, d.dupPic.join(','));
  check('sentences stay short (seven words at most)', d.long === 0);
  check('every text to record has its own file key', d.texts === d.keys && d.texts > 200, `${d.texts} texts`);
}

async function play(browser, base, label, ctxOpts, full) {
  console.log(`\n▶ ${label}`);
  const context = await browser.newContext({ ...ctxOpts, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.addInitScript(VOICE);
  const errors = [];
  const foreign = [];
  const origin = new URL(base).origin;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { const u = r.url(); if (!/^(data|blob):/.test(u) && new URL(u).origin !== origin) foreign.push(u); });
  const tag = label.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const shot = (n) => page.screenshot({ path: path.join(shots, `${tag}-${n}.png`) });
  const resp = await page.goto(base, { waitUntil: 'load' });
  check(`${label}: page loads`, resp.ok());
  await sleep(300);
  await shot('1-home');
  if (full) await dataChecks(page);
  check(`${label}: no horizontal scrolling`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  check(`${label}: twelve topics on the home screen`, (await page.locator('#units .unit').count()) === 12);
  check(`${label}: no "missing voice" notice when an English voice exists`, !(await page.isVisible('#noVoice')));

  // first mission: new words are introduced with sound, then asked
  await page.click('#btnMission');
  const first = await R(page);
  check(`${label}: a mission starts with a new word, spoken aloud`, first.type === 'intro' && (await page.evaluate(() => window.__en.spoken.at(-1))) === first.en, first.en);
  await shot('2-intro');
  await page.click('#btnNext');
  await page.click('#btnNext');
  const r3 = await R(page);
  check(`${label}: then a listening round with four pictures`, r3.type === 'listen' && (await page.locator('#stage .choice').count()) === 4);
  const small = await page.evaluate(() => [...document.querySelectorAll('#stage .choice, #stage .say, #btnHelp')].filter((b) => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height) < 44 || r.right > innerWidth + 0.5; }).length);
  check(`${label}: answer buttons are large and on screen`, small === 0);
  await shot('3-listen');
  // one wrong answer: hint, second try, no penalty beyond a repeat
  await solve(page, true);
  const after = await R(page);
  check(`${label}: a wrong answer gives a second try, then the word with its meaning`, after.solved && after.tries === 2 && /–/.test(await page.textContent('#fb')));
  await page.click('#btnNext');
  const types = await runMission(page);
  check(`${label}: the mission ends with a summary`, (await page.evaluate(() => window.__en.view)) === 'done');
  const st = await page.evaluate(() => ({ n: Object.keys(window.__en.words).length, fresh: Number(document.getElementById('statNew').textContent) }));
  check(`${label}: at most six new words per mission`, st.fresh === 6 && st.n === 6, `${st.fresh} new`);
  check(`${label}: the missed word came back in the same mission`, types.filter((t) => t === 'listen').length >= 6, types.join(','));
  await shot('4-done');

  if (full) {
    // spacing: nothing is due right away, everything is due a day later
    await page.click('#btnDoneHome');
    const due0 = await page.evaluate(() => Object.values(window.__en.words).filter((w) => w[1] <= Date.now()).length);
    await page.evaluate(() => window.__en.advance(86400000 * 1.1));
    await page.click('#btnHome');
    const hero = await page.textContent('#heroText');
    check('words rest after a mission and come back the next day', due0 <= 1 && /warte/.test(hero), hero);
    // keep playing with a day in between until writing rounds appear
    const seenTypes = new Set();
    for (let m = 0; m < 9; m++) {
      await page.click('#btnMission');
      for (const t of await runMission(page)) seenTypes.add(t);
      await page.click('#btnDoneHome');
      await page.evaluate(() => window.__en.advance(86400000 * 8));
    }
    check('later rounds move from listening to reading and writing', ['listen', 'read', 'name', 'hear', 'spell', 'build'].every((t) => seenTypes.has(t)), [...seenTypes].join(','));
    await page.click('.seg[data-level="1"]');
    const t1 = new Set();
    for (let m = 0; m < 3; m++) {
      await page.click('#btnMission');
      for (const t of await runMission(page)) t1.add(t);
      await page.click('#btnDoneHome');
      await page.evaluate(() => window.__en.advance(86400000 * 8));
    }
    check('the lowest level has no writing rounds', !t1.has('spell') && !t1.has('build'), [...t1].join(','));
    await page.click('.seg[data-level="3"]');
    // topic page: word list and chant
    await page.click('#units .unit[data-unit="animals"]');
    const words = await page.locator('#unitWords .word').count();
    await page.click('#btnChant');
    check('a topic page shows its words and a chant that is spoken', words === 8 && (await page.isVisible('#chant')) && /cat/.test(await page.evaluate(() => window.__en.spoken.at(-1))));
    await shot('5-topic');
    await page.click('#btnUnitGo');
    check('a mission can be started for one topic', (await page.evaluate(() => window.__en.view)) === 'play');
    await shot('6-round');
    await runMission(page);
    await page.click('#btnDoneHome');
  }

  await page.reload({ waitUntil: 'load' });
  await sleep(200);
  check(`${label}: progress survives a reload`, (await page.evaluate(() => Object.keys(window.__en.words).length)) >= 6);
  check(`${label}: no JavaScript errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
  check(`${label}: no third-party requests`, foreign.length === 0, foreign.slice(0, 3).join(', '));
  await context.close();
}

async function noVoice(browser, base) {
  console.log('\n▶ Ohne englische Stimme');
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.addInitScript(() => { window.speechSynthesis.getVoices = () => [{ lang: 'de-AT', name: 'Lokal', localService: true }]; });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base, { waitUntil: 'load' });
  await sleep(200);
  check('a notice explains the missing English voice', await page.isVisible('#noVoice'));
  await page.click('#btnMission');
  await page.click('#btnNext');
  await page.click('#btnNext');
  check('listening rounds then show the word to read', (await R(page)).type === 'listen' && (await page.isVisible('#stage .bigword')));
  check('no script errors without a voice', errors.length === 0, errors.join(' | '));
  await context.close();
}

(async () => {
  let server = null;
  let base = opt('--url', null);
  if (!base) {
    server = await serve(path.resolve(opt('--dir', path.join(ROOT, 'public'))));
    base = `http://127.0.0.1:${server.address().port}/`;
  }
  const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
  const runs = [
    ['iPad hochkant', devices['iPad (gen 7)'], true],
    ['iPhone hochkant', devices['iPhone 13'], false],
    ['iPhone quer', devices['iPhone 13 landscape'], false],
    ['Desktop', { viewport: { width: 1280, height: 800 } }, false],
  ];
  for (const [label, ctx, full] of runs) {
    try { await play(browser, base, label, ctx, full); } catch (e) { check(`${label}: run completed`, false, e.message.split('\n')[0]); }
  }
  try { await noVoice(browser, base); } catch (e) { check('no-voice run completed', false, e.message.split('\n')[0]); }
  await browser.close();
  if (server) server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
