// Rechenkern des Vermögenschecks: reine Funktionen ohne DOM, getestet in tests/engine.test.mjs.
// Alle Beträge in Euro und heutiger Kaufkraft. Einnahmen/Ausgaben im Zustand sind Monatswerte.
(function (root) {
  'use strict';

  const ANNAHMEN = {
    inflation: 2, // % p.a.
    aktien: 4, // reale Rendite vor Kosten und Steuern, % p.a.
    anleihen: 0.5,
    gold: 1,
    cash: 0,
    krypto: 0,
    kostenZiel: 0.2, // % p.a. für ein einfaches ETF-Depot
    entnahme: 3, // % p.a.
    abschlag: 1.5, // Prozentpunkte weniger im vorsichtigen Szenario
    crash: 50, // % Einbruch des Aktienteils
    endalter: 95,
    reserveJahre: 10,
  };

  // Steuersätze auf Zinsen und auf Kursgewinne/Dividenden in %.
  const STEUER = { at: { zinsen: 25, wertpapiere: 27.5 }, de: { zinsen: 26.375, wertpapiere: 26.375 } };

  const LEER = {
    v: 1, land: 'at', alter: 45, haushalt: 'allein', verheiratet: false, kinder: 0, beruf: 'angestellt',
    phase: 'aufbau', zweck: '', ab: 65, budget: 0, rente: 0, renteAb: 65,
    cash: 0, anleihen: 0, weltaktien: 0, einzelaktien: 0, gold: 0, krypto: 0, vorsorge: 0,
    eigenheim: 0, immobilien: 0, firma: 0, sonstiges: 0,
    maxBank: 0, topPosition: 0, anleihenArt: 'unklar',
    dEigen: 0, dImmo: 0, dKonsum: 0, dLombard: 0,
    einkommen: 0, miete: 0, ausgaben: 0, gross: 0, sicher: 'mittel',
    horizont: '10', crash: 'halten', verlust: 20,
    kosten: 0.5, depots: 1,
    themen: {},
    annahmen: {},
  };

  const LIQUID = ['cash', 'anleihen', 'weltaktien', 'einzelaktien', 'gold', 'krypto'];
  const GEBUNDEN = ['vorsorge', 'eigenheim', 'immobilien', 'firma', 'sonstiges'];
  const SCHULDEN = ['dEigen', 'dImmo', 'dKonsum', 'dLombard'];
  const ZAHLEN = [...LIQUID, ...GEBUNDEN, ...SCHULDEN, 'alter', 'kinder', 'ab', 'budget', 'rente', 'renteAb',
    'maxBank', 'topPosition', 'einkommen', 'miete', 'ausgaben', 'gross', 'verlust', 'kosten', 'depots'];
  const WAHL = {
    land: ['at', 'de'], haushalt: ['allein', 'paar'], beruf: ['angestellt', 'selbst', 'unternehmer', 'ruhestand'],
    phase: ['aufbau', 'erhalt', 'leben'], anleihenArt: ['kurz', 'gemischt', 'unklar'], sicher: ['sicher', 'mittel', 'unsicher'],
    horizont: ['0', '3', '5', '10', '15'], crash: ['alles', 'teil', 'halten', 'nachkauf'],
  };
  // Vom Nutzer änderbare Annahmen mit erlaubtem Bereich.
  const ANNAHME_GRENZEN = { entnahme: [1, 5], aktien: [0, 7], inflation: [0, 8], kostenZiel: [0, 2] };

  const sum = (s, keys) => keys.reduce((a, k) => a + s[k], 0);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  // Macht aus beliebigen (auch importierten) Daten einen gültigen Zustand.
  function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const s = { ...LEER, themen: {}, annahmen: {} };
    for (const k of ZAHLEN) {
      const n = Number(r[k]);
      if (r[k] !== undefined && r[k] !== null && Number.isFinite(n)) s[k] = clamp(n, 0, 1e12);
    }
    for (const k of Object.keys(WAHL)) if (WAHL[k].includes(r[k])) s[k] = r[k];
    s.verheiratet = r.verheiratet === true && s.haushalt === 'paar';
    s.zweck = typeof r.zweck === 'string' ? r.zweck.slice(0, 300) : '';
    s.alter = clamp(Math.round(s.alter), 18, 94);
    s.ab = clamp(Math.round(s.ab), 18, 94);
    s.renteAb = clamp(Math.round(s.renteAb), 18, 94);
    s.verlust = clamp(s.verlust, 0, 50);
    s.kosten = clamp(s.kosten, 0, 5);
    if (r.themen && typeof r.themen === 'object') {
      for (const [k, v] of Object.entries(r.themen)) if (/^[a-z]{2,20}$/.test(k) && ['ok', 'alt', 'offen', 'nie'].includes(v)) s.themen[k] = v;
    }
    for (const [k, [a, b]] of Object.entries(ANNAHME_GRENZEN)) {
      const n = Number(r.annahmen && r.annahmen[k]);
      if (r.annahmen && r.annahmen[k] !== undefined && Number.isFinite(n)) s.annahmen[k] = clamp(n, a, b);
    }
    return s;
  }

  function bilanz(s) {
    const liquid = sum(s, LIQUID), gebunden = sum(s, GEBUNDEN), schulden = sum(s, SCHULDEN);
    return { liquid, gebunden, brutto: liquid + gebunden, schulden, netto: liquid + gebunden - schulden };
  }

  // Lücke zwischen Ausgaben und sicheren Einnahmen im Entnahmejahr mit diesem Alter (Euro pro Jahr).
  function luecke(s, alter) {
    const lebt = s.phase === 'leben';
    const aus = lebt ? s.ausgaben : (s.budget || s.ausgaben);
    const ein = s.miete + (lebt ? s.einkommen : 0) + (alter >= s.renteAb ? s.rente : 0);
    return Math.max(0, (aus - ein) * 12);
  }

  const startAlter = (s) => (s.phase === 'leben' ? s.alter : Math.max(s.alter, s.ab));

  function reserve(s, a) {
    const start = startAlter(s), bis = start - s.alter;
    let zehn = 0, drei = 0;
    for (let i = 0; i < a.reserveJahre; i++) {
      const l = luecke(s, start + i);
      zehn += l;
      if (i < 3) drei += l;
    }
    if (s.phase === 'leben') {
      return { art: 'entnahme', monate: 0, zehn, soll: zehn + s.gross, cashSoll: drei + s.gross, anteil: 1, bis };
    }
    const monate = { sicher: 6, mittel: 9, unsicher: 12 }[s.sicher];
    const anteil = bis < a.reserveJahre ? (a.reserveJahre - bis) / a.reserveJahre : 0;
    const not = monate * s.ausgaben;
    return { art: anteil > 0 ? 'uebergang' : 'notgroschen', monate, zehn, soll: not + s.gross + zehn * anteil, cashSoll: not + s.gross, anteil, bis };
  }

  // Obergrenzen für den Aktienanteil am liquiden Vermögen; die kleinste gilt.
  function grenzen(s, a) {
    return [
      { id: 'verlust', wert: s.verlust / a.crash * 100 },
      { id: 'verhalten', wert: { alles: 20, teil: 40, halten: 80, nachkauf: 100 }[s.crash] },
      { id: 'horizont', wert: { 0: 0, 3: 20, 5: 40, 10: 70, 15: 100 }[s.horizont] },
      { id: 'einkommen', wert: s.phase !== 'leben' && s.sicher === 'unsicher' ? 60 : 100 },
      { id: 'phase', wert: s.phase === 'aufbau' ? 80 : 60 },
    ];
  }

  function zielstruktur(s, a) {
    const L = sum(s, LIQUID), res = reserve(s, a);
    const teuer = s.dKonsum + s.dLombard;
    const tilgung = Math.min(teuer, Math.max(0, L - 3 * s.ausgaben));
    const basis = L - tilgung;
    const cash = Math.min(res.cashSoll, basis);
    const block = Math.min(Math.max(0, res.soll - res.cashSoll), basis - cash);
    const frei = basis - cash - block;
    const g = grenzen(s, a);
    if (basis > 0) g.push({ id: 'reserve', wert: frei / basis * 100 });
    const eng = g.reduce((x, y) => (y.wert < x.wert ? y : x));
    const quote = basis > 0 ? Math.floor(Math.max(0, eng.wert) / 5 + 1e-9) * 5 : 0;
    const aktien = basis * quote / 100;
    return {
      reserve: res, tilgung, basis, quote, grenzen: g, engste: eng.id,
      ziel: { cash, anker: basis - cash - aktien, aktien, einzel: 0 },
      ist: { cash: s.cash, anker: s.anleihen + s.gold, aktien: s.weltaktien, einzel: s.einzelaktien + s.krypto },
      reserveIst: s.cash + s.anleihen,
    };
  }

  // Reale Rendite nach Kosten und Steuern in % p.a.
  function netto(art, kosten, land, a) {
    const nominal = ((1 + a[art] / 100) * (1 + a.inflation / 100) - 1) * 100;
    const st = STEUER[land];
    // Bei Aktien fällt der größte Teil der Steuer erst beim Verkauf an, daher nur 70 % des Satzes.
    const satz = art === 'aktien' ? st.wertpapiere * 0.7 : art === 'anleihen' ? st.wertpapiere : art === 'cash' ? st.zinsen : 0;
    const nachKosten = nominal - (art === 'cash' ? 0 : kosten);
    return nachKosten - Math.max(0, nachKosten) * satz / 100 - a.inflation;
  }

  function mischrendite(m, kosten, land, a) {
    const ges = m.cash + m.anleihen + m.aktien + m.gold + m.krypto;
    if (ges <= 0) return 0;
    return ['cash', 'anleihen', 'aktien', 'gold', 'krypto'].reduce((x, k) => x + m[k] / ges * netto(k, kosten, land, a), 0);
  }

  function verlauf(s, z, a) {
    const start = startAlter(s);
    const r = mischrendite({ cash: z.ziel.cash, anleihen: z.ziel.anker, aktien: z.ziel.aktien, gold: 0, krypto: 0 }, a.kostenZiel, s.land, a);
    const sparen = (s.einkommen + s.miete - s.ausgaben) * 12;
    const lauf = (rendite, crash) => {
      let w = z.basis, leer = null, amStart = null;
      const punkte = [{ alter: s.alter, wert: w }];
      if (start === s.alter) amStart = w;
      for (let alter = s.alter; alter < a.endalter; alter++) {
        const i = alter - s.alter;
        if (crash && alter === start) w -= w * z.quote / 100 * a.crash / 100;
        const fluss = (alter < start ? sparen : -luecke(s, alter)) - (i < 5 ? s.gross / 5 : 0);
        // Entnahmen am Jahresanfang, Sparraten am Jahresende: beides vorsichtig gerechnet.
        w = fluss < 0 ? (w + fluss) * (1 + rendite / 100) : w * (1 + rendite / 100) + fluss;
        if (w <= 0) { w = 0; if (leer === null && fluss < 0) leer = alter + 1; }
        if (alter + 1 === start) amStart = w;
        punkte.push({ alter: alter + 1, wert: w });
      }
      return { punkte, leer, amStart };
    };
    return { start, rendite: r, sparen, basis: lauf(r, false), vorsichtig: lauf(r - a.abschlag, false), crash: lauf(r, true) };
  }

  function genug(s, v, a) {
    const st = STEUER[s.land].wertpapiere / 100;
    const brutto = 1 / (1 - st * 0.5); // etwa die Hälfte jeder Entnahme ist steuerpflichtiger Gewinn
    const dauer = luecke(s, Math.max(v.start, s.renteAb));
    let bruecke = 0;
    for (let x = v.start; x < s.renteAb; x++) bruecke += luecke(s, x) - dauer;
    const bedarf = (dauer / (a.entnahme / 100) + Math.max(0, bruecke)) * brutto;
    return { dauer, bruecke: Math.max(0, bruecke), bedarf, haben: v.vorsichtig.amStart, quote: bedarf > 0 ? v.vorsichtig.amStart / bedarf : Infinity };
  }

  const stufe = (x, gelb, rot) => (x > rot ? 'rot' : x > gelb ? 'gelb' : 'gruen');
  const schlimmer = (...x) => (x.includes('rot') ? 'rot' : x.includes('gelb') ? 'gelb' : 'gruen');

  // Die sechs vermeidbaren Vermögensrisiken.
  function risiken(s, z, a) {
    const b = bilanz(s), an = (x, y) => (y > 0 ? x / y : 0);
    const klump = Math.max(an(s.firma, b.brutto), an(s.immobilien, b.brutto), an(s.topPosition, b.brutto));
    const grund = [[s.firma, 'firma'], [s.immobilien, 'immobilien'], [s.topPosition, 'position']].sort((x, y) => y[0] - x[0])[0][1];
    const schutz = 100000;
    const ausfall = schlimmer(stufe(s.maxBank, schutz, 5 * schutz), s.anleihen > 0 && s.anleihenArt !== 'kurz' ? 'gelb' : 'gruen');
    const wette = an(s.einzelaktien + s.krypto, b.liquid);
    const hebel = an(b.schulden, b.brutto);
    let kredit = s.phase === 'aufbau' ? stufe(hebel, 0.3, 0.6) : stufe(hebel, 0, 0.3);
    if (s.dKonsum + s.dLombard > 0) kredit = 'rot';
    const fest = an(b.gebunden, b.brutto);
    const deckung = z.reserve.soll > 0 ? z.reserveIst / z.reserve.soll : 1;
    const real = mischrendite({ cash: s.cash, anleihen: s.anleihen, aktien: s.weltaktien + s.einzelaktien, gold: s.gold, krypto: s.krypto }, s.kosten, s.land, a);
    return [
      { id: 'klumpen', stufe: stufe(klump, 0.1, 0.25), wert: klump, grund },
      { id: 'ausfall', stufe: ausfall, wert: s.maxBank },
      { id: 'wertminderung', stufe: stufe(wette, 0.05, 0.2), wert: wette },
      { id: 'kredit', stufe: kredit, wert: hebel },
      { id: 'illiquide', stufe: schlimmer(stufe(fest, 0.6, 0.85), deckung < 0.5 ? 'rot' : deckung < 1 ? 'gelb' : 'gruen'), wert: fest, deckung },
      { id: 'shortfall', stufe: b.liquid <= 0 ? 'gelb' : real < 0 ? 'rot' : real < 0.75 ? 'gelb' : 'gruen', wert: real },
    ];
  }

  function kosten(s, a) {
    const depot = s.anleihen + s.weltaktien + s.einzelaktien + s.gold + s.krypto;
    const diff = Math.max(0, s.kosten - a.kostenZiel) / 100;
    const r = a.aktien / 100;
    return {
      depot, proJahr: depot * s.kosten / 100, mehrProJahr: depot * diff,
      in20: diff > 0 ? depot * (Math.pow(1 + r - a.kostenZiel / 100, 20) - Math.pow(1 + r - s.kosten / 100, 20)) : 0,
    };
  }

  // Wie dringend ein Vermögensthema ist: 0 = erledigt/entfällt, 3 = zuerst.
  function dringlichkeit(s, id) {
    const st = s.themen[id];
    if (st === 'ok' || st === 'nie') return 0;
    let d = 1;
    if (id === 'vollmacht') d = 3;
    if (id === 'testament') d = s.kinder > 0 || (s.haushalt === 'paar' && !s.verheiratet) || s.firma > 0 || s.immobilien > 0 ? 3 : 2;
    if (id === 'notfall') d = 2;
    if (id === 'ehevertrag') d = s.haushalt === 'paar' && (s.firma > 0 || s.immobilien > 0) ? 2 : s.haushalt === 'paar' ? 1 : 0;
    if (id === 'firma') d = s.firma > 0 ? 2 : 0;
    if (id === 'immobilien') d = s.immobilien > 0 || s.eigenheim > 0 ? 1 : 0;
    if (id === 'versicherung') d = 2;
    if (id === 'bildung') d = s.kinder > 0 ? 1 : 0;
    if (id === 'governance') d = s.kinder > 1 || s.firma > 0 ? 1 : 0;
    if (st === 'alt' && d > 1) d -= 1;
    return d;
  }

  function analyse(raw) {
    const s = normalize(raw);
    const a = { ...ANNAHMEN, ...s.annahmen };
    const z = zielstruktur(s, a), v = verlauf(s, z, a);
    return { s, a, bilanz: bilanz(s), z, v, genug: genug(s, v, a), risiken: risiken(s, z, a), kosten: kosten(s, a) };
  }

  const api = { ANNAHMEN, ANNAHME_GRENZEN, STEUER, LEER, LIQUID, GEBUNDEN, SCHULDEN, normalize, bilanz, luecke, reserve, grenzen, zielstruktur, netto, verlauf, genug, risiken, kosten, dringlichkeit, analyse };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FO = api;
})(typeof window !== 'undefined' ? window : globalThis);
