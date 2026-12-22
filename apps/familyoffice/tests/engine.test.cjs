// Fachliche Tests des Rechenkerns: node --test tests/engine.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/engine.js');
const nah = (x, y, e = 0.5) => assert.ok(Math.abs(x - y) <= e, `${x} != ${y}`);

const million = { phase: 'leben', alter: 60, cash: 1000000, ausgaben: 4000, einkommen: 2000, rente: 0, horizont: '15', crash: 'nachkauf', verlust: 50 };

test('Bilanz: Netto = Vermögen minus Schulden', () => {
  const b = F.bilanz(F.normalize({ cash: 50000, eigenheim: 400000, dEigen: 150000 }));
  assert.deepEqual([b.brutto, b.schulden, b.netto], [450000, 150000, 300000]);
});

test('Wer vom Vermögen lebt, sichert zehn Jahre Lücke ab', () => {
  const r = F.analyse(million).z.reserve;
  assert.equal(r.soll, 2000 * 12 * 10);
  assert.equal(r.cashSoll, 2000 * 12 * 3);
});

test('Spätere Pension verkleinert die Zehn-Jahres-Lücke', () => {
  const r = F.analyse({ ...million, rente: 2000, renteAb: 65 }).z.reserve;
  assert.equal(r.soll, 2000 * 12 * 5);
});

test('Berufstätige: Notgroschen nach Einkommenssicherheit, Übergang ab zehn Jahren vorher', () => {
  const s = { alter: 40, ab: 65, ausgaben: 3000, cash: 1e6 };
  assert.equal(F.analyse({ ...s, sicher: 'sicher' }).z.reserve.soll, 18000);
  assert.equal(F.analyse({ ...s, sicher: 'unsicher' }).z.reserve.soll, 36000);
  const u = F.analyse({ ...s, alter: 60, sicher: 'sicher', budget: 3000, rente: 2000 }).z.reserve;
  assert.equal(u.soll, 18000 + 120000 * 0.5);
});

test('Aktienquote ist die kleinste Grenze, auf 5 % abgerundet', () => {
  const z = F.analyse({ ...million, verlust: 22 }).z; // 22 / 50 = 44 %
  assert.equal(z.quote, 40);
  assert.equal(z.engste, 'verlust');
  assert.equal(F.analyse({ ...million, crash: 'alles' }).z.quote, 20);
  assert.equal(F.analyse({ ...million, horizont: '0' }).z.quote, 0);
  assert.equal(F.analyse(million).z.quote, 60); // Schutzphase
});

test('Verlust im Crash überschreitet nie die genannte Toleranz', () => {
  for (let v = 0; v <= 50; v += 1) assert.ok(F.analyse({ ...million, phase: 'aufbau', ab: 90, verlust: v }).z.quote / 2 <= v + 1e-9);
});

test('Zielbeträge ergeben zusammen genau das liquide Vermögen nach Tilgung', () => {
  for (const cash of [0, 500, 20000, 300000, 5e6]) for (const phase of ['aufbau', 'erhalt', 'leben']) for (const dKonsum of [0, 30000]) {
    const z = F.analyse({ cash, phase, dKonsum, ausgaben: 3000, einkommen: 1000, gross: 10000, alter: 58, verlust: 50, crash: 'nachkauf', horizont: '15' }).z;
    const t = Object.values(z.ziel);
    nah(t.reduce((a, b) => a + b, 0) + z.tilgung, cash, 0.01);
    assert.ok(t.every((x) => x >= -0.01), JSON.stringify(z.ziel));
  }
});

test('Teure Kredite werden zuerst getilgt, drei Monatsausgaben bleiben', () => {
  assert.equal(F.analyse({ cash: 50000, ausgaben: 3000, dKonsum: 20000 }).z.tilgung, 20000);
  assert.equal(F.analyse({ cash: 10000, ausgaben: 3000, dKonsum: 20000 }).z.tilgung, 1000);
});

test('Nettorendite: Bargeld verliert real, Aktien gewinnen real', () => {
  nah(F.netto('cash', 0, 'at', F.ANNAHMEN), -0.5, 1e-9);
  const n = (1.04 * 1.02 - 1) * 100 - 0.2;
  nah(F.netto('aktien', 0.2, 'at', F.ANNAHMEN), n * (1 - 0.275 * 0.7) - 2, 1e-9);
});

test('Verlauf: ohne Rendite reicht das Geld rechnerisch exakt', () => {
  const s = F.normalize({ ...million, cash: 240000, horizont: '0' });
  const a = { ...F.ANNAHMEN, cash: 0, anleihen: 0, inflation: 0, kostenZiel: 0 };
  const v = F.verlauf(s, F.zielstruktur(s, a), a);
  assert.equal(v.basis.leer, 70); // 10 Jahre zu 24.000 €
  assert.ok(v.crash.leer <= 70 && v.vorsichtig.leer <= 70);
});

test('Vorsichtig und Crash sind nie besser als Basis', () => {
  const v = F.analyse({ alter: 40, ab: 60, cash: 50000, weltaktien: 300000, einkommen: 5000, ausgaben: 3500, budget: 3500, rente: 1800, renteAb: 65, horizont: '15', verlust: 40 }).v;
  v.basis.punkte.forEach((p, i) => { assert.ok(v.vorsichtig.punkte[i].wert <= p.wert + 1e-6); assert.ok(v.crash.punkte[i].wert <= p.wert + 1e-6); });
  assert.equal(v.basis.punkte.at(-1).alter, 95);
});

test('Genug: Lücke / Entnahmesatz mit Steueraufschlag', () => {
  const g = F.analyse(million).genug;
  nah(g.bedarf, 24000 / 0.03 / (1 - 0.275 / 2), 1);
  const ohne = F.analyse({ ...million, einkommen: 9000 }).genug;
  assert.equal(ohne.bedarf, 0);
  assert.equal(ohne.quote, Infinity);
});

test('Sechs Risiken reagieren auf ihre Auslöser', () => {
  const r = (x) => Object.fromEntries(F.analyse(x).risiken.map((y) => [y.id, y.stufe]));
  const ruhig = r({ cash: 60000, weltaktien: 300000, anleihen: 50000, anleihenArt: 'kurz', ausgaben: 2500, kosten: 0.2, maxBank: 60000 });
  assert.deepEqual(Object.values(ruhig), Array(6).fill('gruen'));
  assert.equal(r({ cash: 1e5, firma: 9e5 }).klumpen, 'rot');
  assert.equal(r({ cash: 6e5, maxBank: 6e5 }).ausfall, 'rot');
  assert.equal(r({ cash: 1e5, krypto: 1e5 }).wertminderung, 'rot');
  assert.equal(r({ cash: 1e5, dLombard: 1 }).kredit, 'rot');
  assert.equal(r({ cash: 1e3, eigenheim: 1e6, ausgaben: 3000 }).illiquide, 'rot');
  assert.equal(r({ cash: 1e5 }).shortfall, 'rot');
});

test('Kosten: Mehrkosten nur über dem Zielwert', () => {
  assert.equal(F.analyse({ weltaktien: 1e5, kosten: 0.1 }).kosten.in20, 0);
  const k = F.analyse({ weltaktien: 1e5, kosten: 1.7 }).kosten;
  nah(k.mehrProJahr, 1500);
  assert.ok(k.in20 > 30000);
});

test('Dringlichkeit: Kinder ohne Testament zuerst, Erledigtes entfällt', () => {
  const s = F.normalize({ kinder: 2 });
  assert.equal(F.dringlichkeit(s, 'testament'), 3);
  assert.equal(F.dringlichkeit(F.normalize({ kinder: 2, themen: { testament: 'ok' } }), 'testament'), 0);
});

test('Import: kaputte oder fremde Daten ergeben immer einen gültigen Zustand', () => {
  for (const x of [null, 5, 'x', [], { alter: 'abc', cash: -5, land: 'xx', themen: { '<b>': 'ok', testament: 'boom' }, zweck: {} }, { cash: Infinity, alter: 500 }]) {
    const r = F.analyse(x);
    assert.ok(r.s.cash >= 0 && r.s.alter >= 18 && r.s.alter <= 94);
    assert.deepEqual(r.s.themen, {});
    assert.ok(r.v.basis.punkte.every((p) => Number.isFinite(p.wert)));
  }
});
