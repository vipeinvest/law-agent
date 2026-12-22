#!/usr/bin/env node
// Browsertest gegen public/ mit den Sicherheits-Headern aus nginx/. Aufruf: node tests/smoke.cjs [URL]
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { chromium } = require('playwright');
const wurzel = path.join(__dirname, '..'), bilder = path.join(__dirname, 'screenshots');
fs.mkdirSync(bilder, { recursive: true });
const kopf = {};
for (const m of fs.readFileSync(path.join(wurzel, 'nginx/security-headers.conf'), 'utf8').matchAll(/add_header\s+(\S+)\s+"([^"]*)"/g)) kopf[m[1]] = m[2];
assert.ok(kopf['Content-Security-Policy'], 'CSP fehlt in nginx/security-headers.conf');
const typ = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2', svg: 'image/svg+xml', webmanifest: 'application/manifest+json' };
const server = http.createServer((q, a) => {
  const p = path.join(wurzel, 'public', decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!p.startsWith(path.join(wurzel, 'public')) || !fs.existsSync(p)) { a.writeHead(404); return a.end(); }
  a.writeHead(200, { ...kopf, 'Content-Type': typ[p.split('.').pop()] || 'text/plain' }); a.end(fs.readFileSync(p));
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = process.argv[2] || `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const fehler = [];
  const seite = async (o) => {
    const c = await browser.newContext({ locale: 'de-AT', acceptDownloads: true, ...o }), p = await c.newPage();
    p.on('console', (m) => ['error', 'warning'].includes(m.type()) && fehler.push(m.text()));
    p.on('pageerror', (e) => fehler.push(String(e)));
    p.on('request', (r) => { if (!/^(blob|data):/.test(r.url()) && !r.url().startsWith(new URL(url).origin)) fehler.push('fremder Aufruf ' + r.url()); });
    return p;
  };
  const breite = async (p, wo) => {
    const u = await p.evaluate(() => ({ s: document.documentElement.scrollWidth, w: innerWidth, raus: [...document.querySelectorAll('main *')].filter((e) => !e.closest('.sprung,svg') && e.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(e).position !== 'absolute').slice(0, 3).map((e) => e.outerHTML.slice(0, 90)) }));
    assert.ok(u.s <= u.w && !u.raus.length, `${wo}: läuft über ${JSON.stringify(u)}`);
  };
  const ansichten = [['handy', 360, 760, 'light'], ['handy-dunkel', 390, 844, 'dark'], ['tablet', 820, 1180, 'light'], ['desktop', 1440, 900, 'light'], ['desktop-dunkel', 1440, 900, 'dark']];
  for (const [n, width, height, colorScheme] of ansichten) {
    const p = await seite({ viewport: { width, height }, colorScheme });
    for (const h of ['start', 'check-1', 'check-3', 'check-6', 'check-8', 'plan', 'beispiel', 'methode', 'rechtliches']) {
      await p.goto(url + '#' + h); await p.waitForSelector('h1');
      await p.evaluate(() => document.fonts.ready);
      await breite(p, `${n} #${h}`);
      await p.screenshot({ path: path.join(bilder, `${n}-${h}.png`), fullPage: true });
    }
    await p.context().close();
  }

  // Vollständiger Durchlauf auf dem Handy, nur über die Oberfläche
  let p = await seite({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await p.goto(url); await p.click('text=Vermögenscheck beginnen');
  const fuellen = async (w) => { for (const [k, v] of Object.entries(w)) { const l = p.locator(`#f-${k}`); if (await l.count()) await l.fill(String(v)); } };
  const weiter = async () => p.click('.weiter button');
  const titel = [];
  for (let i = 0; i < 8; i++) {
    await p.waitForSelector(`.stufen li:nth-child(${i + 1}) [aria-current]`);
    titel.push(await p.textContent('h1'));
    await fuellen({ alter: 52, zweck: '<img src=x onerror=alert(1)>', cash: '40000', anleihen: '30.000', weltaktien: '200.000 €', eigenheim: '450000', ausgaben: '3500' });
    await weiter();
  }
  assert.equal(new Set(titel).size, 8);
  await p.waitForSelector('.plankopf');
  assert.equal(await p.locator('main img').count(), 0, 'Eingabe wird als HTML ausgeführt');
  assert.match(await p.textContent('blockquote'), /<img/);
  assert.match(await p.textContent('.blatt tfoot'), /720\.000/);
  assert.equal(await p.locator('.zuerst li').count(), 3);
  await p.reload(); await p.waitForSelector('.plankopf');
  assert.match(await p.textContent('.blatt tfoot'), /720\.000/, 'Angaben überleben das Neuladen nicht');

  // Falsche Eingabe hält auf und wird erklärt
  await p.goto(url + '#check-3'); await p.fill('#f-cash', 'abc'); await weiter();
  assert.match(await p.textContent('#f-cash-e'), /Ziffern/);
  assert.match(p.url(), /check-3/);
  await p.fill('#f-cash', '1.234,56'); await p.press('#f-cash', 'Tab');
  assert.equal(await p.inputValue('#f-cash'), '1.234');
  await p.fill('#f-cash', '40000');

  // Annahme ändern, Diagramm mit Tastatur
  await p.goto(url + '#plan'); await p.waitForSelector('#a-entnahme');
  const vorher = await p.textContent('#p-genug');
  await p.fill('#a-entnahme', '2,5'); await p.press('#a-entnahme', 'Tab');
  assert.notEqual(await p.textContent('#p-genug'), vorher);
  await p.focus('#kurve'); await p.keyboard.press('ArrowRight');
  assert.match(await p.textContent('#tipp'), /Mit 66 Jahren/);

  // Sichern, löschen, wieder öffnen
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-tu=export]')]);
  const datei = path.join(bilder, 'sicherung.json'); await dl.saveAs(datei);
  await p.click('#loeschen'); await p.click('dialog button[value=nein]');
  assert.ok(await p.evaluate(() => localStorage.length));
  await p.click('#loeschen'); await p.click('dialog button[value=ja]');
  await p.waitForSelector('.start'); assert.equal(await p.evaluate(() => localStorage.length), 0);
  await p.setInputFiles('#datei', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await p.waitForFunction(() => /keine Sicherung/.test(document.querySelector('#meldung').textContent));
  await p.setInputFiles('#datei', datei); await p.waitForSelector('.plankopf');
  assert.match(await p.textContent('.blatt tfoot'), /720\.000/);

  // Beispiel verändert eigene Daten nicht
  const eigen = await p.evaluate(() => JSON.stringify(localStorage));
  await p.goto(url + '#beispiel'); await p.waitForSelector('.hinweis');
  await p.fill('#a-inflation', '3'); await p.press('#a-inflation', 'Tab');
  assert.equal(await p.evaluate(() => JSON.stringify(localStorage)), eigen);
  await p.pdf({ path: path.join(bilder, 'plan.pdf'), format: 'A4' });
  await p.context().close();

  // Nach dem ersten Besuch auch ohne Netz
  p = await seite({ viewport: { width: 390, height: 844 } });
  await p.goto(url); await p.evaluate(() => navigator.serviceWorker.ready);
  await p.context().setOffline(true); await p.reload(); await p.waitForSelector('.start');
  await p.context().close();

  // Ohne Speicher bleibt die App benutzbar
  p = await seite({ viewport: { width: 1200, height: 800 } });
  await p.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('gesperrt'); } }));
  await p.goto(url + '#check-3'); await p.fill('#f-cash', '5000');
  assert.match(await p.textContent('.blatt tfoot'), /5\.000/);

  assert.deepEqual(fehler, []);
  await browser.close(); server.close();
  console.log('Browsertest bestanden');
})().catch((e) => { console.error(e); process.exit(1); });
