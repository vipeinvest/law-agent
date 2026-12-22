// Tests der Maßnahmenlogik: node --test tests/plan.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/engine.js');
const C = require('../src/content.js');
const P = require('../src/plan.js');
const plan = (x) => P.massnahmen(F.analyse(x));
const ids = (x) => plan(x).map((m) => m.id);
const alleOk = Object.fromEntries(C.THEMEN.map((t) => [t.id, 'ok']));

test('Achtzehn Themen, eindeutige Kennungen, fünf Gruppen', () => {
  assert.equal(C.THEMEN.length, 18);
  assert.equal(new Set(C.THEMEN.map((t) => t.id)).size, 18);
  assert.deepEqual([...new Set(C.THEMEN.map((t) => t.c))], [0, 1, 2, 3, 4]);
});
test('Reihenfolge: teure Kredite vor Rücklage vor Anlage', () => {
  const i = ids({ cash: 5000, dKonsum: 15000, ausgaben: 3000, einkommen: 3600 });
  assert.equal(i[0], 'tilgung');
  assert.equal(i[1], 'ruecklage');
  assert.ok(!i.includes('anlegen'));
});
test('Gut aufgestellter Haushalt bekommt nur noch Pflege', () => {
  const i = ids({ alter: 40, ab: 65, cash: 30000, maxBank: 30000, weltaktien: 70000, ausgaben: 3000, einkommen: 5000, budget: 3000, rente: 3000, sicher: 'mittel', verlust: 35, crash: 'nachkauf', horizont: '15', kosten: 0.2, themen: alleOk });
  assert.deepEqual(i, ['steuer', 'jahr']);
});
test('Überschüssiges Bargeld: anlegen statt auf den Crash warten', () => {
  assert.ok(ids({ cash: 400000, ausgaben: 3000, einkommen: 5000, themen: alleOk }).includes('anlegen'));
});
test('Zu viele Aktien und Anlegen schließen einander aus', () => {
  for (const verlust of [0, 10, 25, 50]) for (const weltaktien of [0, 1e5, 5e5]) for (const phase of ['aufbau', 'erhalt', 'leben']) {
    const i = ids({ cash: 1e5, weltaktien, verlust, phase, ausgaben: 3000, einkommen: 2500 });
    assert.ok(!(i.includes('senken') && i.includes('anlegen')));
    assert.ok(!(i.includes('ruecklage') && i.includes('anlegen')));
  }
});
test('Nicht Zutreffendes und Erledigtes erscheint nicht', () => {
  const i = ids({ ausgaben: 2000, einkommen: 3000, cash: 20000, themen: { vollmacht: 'ok', wegzug: 'nie' } });
  assert.ok(!i.includes('thema-vollmacht') && !i.includes('thema-wegzug') && !i.includes('thema-ehevertrag') && !i.includes('thema-firma'));
});
test('Kein Text enthält NaN, undefined oder Infinity', () => {
  const faelle = [{}, C.BEISPIEL, { phase: 'leben', ausgaben: 3000 }, { ausgaben: 1 }, { cash: 1e9 }, { dEigen: 1e6 }, { alter: 94, phase: 'leben', ausgaben: 5000, cash: 1e5 }];
  for (const land of ['at', 'de']) for (const f of faelle) {
    const r = F.analyse({ ...f, land }), m = P.massnahmen(r);
    assert.ok(m.length > 0);
    assert.doesNotMatch(JSON.stringify(m) + P.ueberschrift(r, m), /NaN|undefined|Infinity/);
  }
});
test('Beträge im deutschen Format', () => {
  assert.equal(P.euro(1234567), '1.235.000\u00a0€');
  assert.equal(P.euro(999.6), '1.000\u00a0€');
  assert.equal(P.euro(-2500), '−2.500\u00a0€');
  assert.equal(P.prozent(0.25, 2), '0,25\u00a0%');
});
