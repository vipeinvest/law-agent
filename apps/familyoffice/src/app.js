// Oberfläche: Ansichten, Formular, Vermögensblatt, Diagramme. Keine Netzwerkzugriffe, Daten bleiben im Browser.
(function () {
  'use strict';
  const F = window.FO, C = window.FOC, P = window.FOP;
  const { euro, prozent, zahl } = P;
  const KEY = 'familyofficehnw.v1';
  const eingebettet = (() => { try { return window.self !== window.top; } catch { return true; } })();
  const $ = (q, r = document) => r.querySelector(q);
  const $$ = (q, r = document) => [...r.querySelectorAll(q)];
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wert = (x, s) => (typeof x === 'function' ? x(s) : x);
  const tausend = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const heute = () => new Date().toLocaleDateString('de-AT', { day: 'numeric', month: 'long', year: 'numeric' });

  // ---------- Zustand ----------
  let stand = null, begonnen = false, beispiel = false;
  function laden() {
    try { const t = localStorage.getItem(KEY); if (t) { stand = F.normalize(JSON.parse(t)); begonnen = true; return; } } catch { /* ohne Speicher geht es auch */ }
    stand = F.normalize({});
  }
  function sichern() {
    if (beispiel) return;
    begonnen = true;
    try { localStorage.setItem(KEY, JSON.stringify(stand)); } catch { /* dito */ }
  }
  const daten = () => (beispiel ? F.normalize(C.BEISPIEL) : stand);

  // ---------- Vermögensblatt ----------
  function blatt(s, titel) {
    const b = F.bilanz(s);
    const max = Math.max(1, ...[...F.LIQUID, ...F.GEBUNDEN, ...F.SCHULDEN].map((k) => s[k]));
    const zeile = (k, soll) => (s[k] > 0 ? `<tr${soll ? ' class="soll"' : ''}><th scope="row">${C.POSTEN[k]}</th><td>${soll ? '−' : ''}${tausend(s[k])}<i class="strich" data-w="${s[k] / max * 100}"></i></td></tr>` : '');
    const gruppe = (name, keys, summe, soll) => {
      const z = keys.map((k) => zeile(k, soll)).join('');
      return `<tbody><tr class="gruppe"><th scope="row">${name}</th><td>${z ? (soll ? '−' : '') + tausend(summe) : ''}</td></tr>${z || '<tr class="leer"><th scope="row">noch nichts eingetragen</th><td></td></tr>'}</tbody>`;
    };
    return `<section class="blatt" aria-label="Vermögensblatt">
      <header><h2>${titel || 'Ihr Vermögensblatt'}</h2><p>${heute()}, Beträge in Euro</p></header>
      <table>${gruppe('Rasch verfügbar', F.LIQUID, b.liquid)}${gruppe('Gebunden', F.GEBUNDEN, b.gebunden)}${gruppe('Schulden', F.SCHULDEN, b.schulden, true)}
      <tfoot><tr><th scope="row">Reinvermögen</th><td>${b.netto < 0 ? '−' : ''}${tausend(Math.abs(b.netto))}</td></tr></tfoot></table>
    </section>`;
  }

  // ---------- Formular ----------
  const feldwert = (f, s) => {
    const v = s[f.k];
    if (f.typ === 'euro') return v ? tausend(v) : '';
    if (f.typ === 'prozent') return zahl(v, 2).replace(/,?0+$/, '') || '0';
    return String(v);
  };
  const lesen = (f, t) => {
    let x = t.trim().replace(/[€%\s\u00a0]/g, '');
    if (f.typ === 'prozent') x = x.replace(',', '.');
    else x = x.replace(/,\d*$/, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(/\.\d*$/, '');
    return x === '' ? 0 : Number(x);
  };

  function feld(f, s) {
    const id = `f-${f.k}`, hilfe = wert(f.hilfe, s), label = wert(f.label, s);
    const h = hilfe ? `<p class="hilfe" id="${id}-h">${hilfe}</p>` : '', d = hilfe ? ` aria-describedby="${id}-h"` : '';
    if (f.typ === 'wahl') {
      return `<fieldset class="feld wahl${f.opt.some((o) => o[2]) ? ' gross' : ''}"><legend>${label}</legend>${h}<div>${f.opt.map(([v, t, u]) => `<label><input type="radio" name="${f.k}" id="${id}-${v}" value="${v}"${s[f.k] === v ? ' checked' : ''}><span>${t}${u ? `<small>${u}</small>` : ''}</span></label>`).join('')}</div></fieldset>`;
    }
    if (f.typ === 'ja') return `<div class="feld"><label class="haken"><input type="checkbox" id="${id}" data-k="${f.k}"${s[f.k] ? ' checked' : ''}><span>${label}</span></label></div>`;
    if (f.typ === 'regler') return `<div class="feld"><label for="${id}">${label}</label><input type="range" id="${id}" data-k="${f.k}" min="${f.min}" max="${f.max}" step="${f.step}" value="${s[f.k]}"><output id="${id}-o" for="${id}">${reglertext(s)}</output></div>`;
    if (f.typ === 'text') return `<div class="feld"><label for="${id}">${label}</label>${h}<input type="text" id="${id}" data-k="${f.k}" maxlength="300" value="${esc(s[f.k])}" placeholder="${f.platz || ''}"${d} autocomplete="off"></div>`;
    const einheit = f.typ === 'euro' ? '€' : f.typ === 'prozent' ? '%' : f.einheit;
    return `<div class="feld zeile"><label for="${id}">${label}</label>${h}<span class="eingabe${f.typ === 'euro' ? '' : ' kurz'}"><input type="text" inputmode="${f.typ === 'prozent' ? 'decimal' : 'numeric'}" id="${id}" data-k="${f.k}" value="${feldwert(f, s)}" placeholder="0"${d} autocomplete="off"><b>${einheit}</b></span><p class="fehler" id="${id}-e" role="alert"></p></div>`;
  }
  function reglertext(s) {
    const L = F.bilanz(s).liquid;
    return `<strong>${s.verlust} %</strong>${L > 0 ? ` Aus ${euro(L)} würden ${euro(L * (1 - s.verlust / 100))}.` : ''}`;
  }

  const THEMENWAHL = [['ok', 'Erledigt'], ['alt', 'Veraltet'], ['offen', 'Offen'], ['nie', 'Betrifft mich nicht']];
  const themenliste = (s) => C.CLUSTER.map((c, i) => `<section class="themen"><h3>${c}</h3>${C.THEMEN.filter((t) => t.c === i).map((t) => `
    <fieldset class="thema"><legend>${t.n}</legend><p>${t.f}</p><div>${THEMENWAHL.map(([v, n]) => `<label><input type="radio" name="t-${t.id}" data-t="${t.id}" value="${v}"${s.themen[t.id] === v ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div></fieldset>`).join('')}</section>`).join('');

  let schritt = 0;
  function zeigeCheck(n) {
    if (beispiel) beispiel = false;
    schritt = Math.min(C.SCHRITTE.length, Math.max(1, n)) - 1;
    const st = C.SCHRITTE[schritt], letzter = schritt === C.SCHRITTE.length - 1;
    $('main').innerHTML = `<div class="check"><div class="frage">
      <nav class="stufen" aria-label="Fragenblöcke"><ol>${C.SCHRITTE.map((x, i) => `<li><a href="#check-${i + 1}"${i === schritt ? ' aria-current="step"' : ''} title="${x.titel}"><span>${i + 1}</span></a></li>`).join('')}</ol></nav>
      <form novalidate><h1 tabindex="-1">${st.titel}</h1><p class="ein">${st.text}</p><div id="felder"></div>
      <div class="weiter">${schritt ? `<a class="knopf leise" href="#check-${schritt}">Zurück</a>` : ''}<button class="knopf">${letzter ? 'Plan ansehen' : 'Weiter'}</button></div></form></div>
      <aside><details class="lade" ${matchMedia('(min-width:960px)').matches ? 'open' : ''}><summary></summary><div id="blattplatz"></div></details></aside></div>`;
    felder();
    seite();
    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if ($('.fehler:not(:empty)')) { $('[aria-invalid=true]').focus(); return; }
      sichern();
      location.hash = letzter ? '#plan' : `#check-${schritt + 2}`;
    });
    $('form').addEventListener('input', eingabe);
    $('form').addEventListener('focusout', (e) => {
      const f = feldDef(e.target);
      if (f && ['euro', 'zahl', 'prozent'].includes(f.typ) && !$(`#f-${f.k}-e`).textContent) e.target.value = feldwert(f, stand);
    });
  }
  function felder() {
    const st = C.SCHRITTE[schritt];
    $('#felder').innerHTML = st.themen ? themenliste(stand) : st.felder.filter((f) => !f.wenn || f.wenn(stand)).map((f) => feld(f, stand)).join('');
  }
  function seite() {
    $('#blattplatz').innerHTML = blatt(stand);
    $('.lade summary').innerHTML = `<span>Reinvermögen <strong>${euro(F.bilanz(stand).netto)}</strong></span><span class="mehr">Blatt</span>`;
    breiten();
  }
  const feldDef = (el) => (C.SCHRITTE[schritt].felder || []).find((f) => f.k === (el.dataset.k || el.name));

  function eingabe(e) {
    const el = e.target;
    if (el.dataset.t) { stand.themen[el.dataset.t] = el.value; sichern(); return; }
    const f = feldDef(el);
    if (!f) return;
    const vorher = (C.SCHRITTE[schritt].felder || []).map((x) => !x.wenn || x.wenn(stand)).join();
    let v = f.typ === 'ja' ? el.checked : ['wahl', 'text'].includes(f.typ) ? el.value : f.typ === 'regler' ? Number(el.value) : lesen(f, el.value);
    if (['euro', 'zahl', 'prozent'].includes(f.typ)) {
      const altersfeld = ['alter', 'ab', 'renteAb'].includes(f.k);
      let fehler = !Number.isFinite(v) || v < 0 ? 'Bitte nur Ziffern eingeben, zum Beispiel 25.000.' : '';
      if (!fehler && altersfeld && (v < 18 || v > 94)) fehler = 'Bitte ein Alter zwischen 18 und 94 eingeben.';
      if (!fehler && f.typ === 'prozent' && v > 5) fehler = 'Bitte einen Wert zwischen 0 und 5 % eingeben.';
      $(`#f-${f.k}-e`).textContent = fehler;
      el.setAttribute('aria-invalid', fehler ? 'true' : 'false');
      if (fehler) return;
    }
    stand = F.normalize({ ...stand, [f.k]: v });
    sichern();
    if (f.typ === 'regler') $(`#f-${f.k}-o`).innerHTML = reglertext(stand);
    const nachher = (C.SCHRITTE[schritt].felder || []).map((x) => !x.wenn || x.wenn(stand)).join();
    if (vorher !== nachher) {
      const id = el.id, pos = el.selectionStart, roh = el.value;
      felder();
      const neu = document.getElementById(id);
      if (neu) { if (neu.type === 'text') neu.value = roh; neu.focus(); if (pos != null && neu.setSelectionRange) try { neu.setSelectionRange(pos, pos); } catch { /* Radio */ } }
    }
    seite();
  }

  // ---------- Diagramme ----------
  const BAUSTEINE = [['cash', 'Konto und Geldmarkt', 'c1'], ['anker', 'Kurze Anleihen und Gold', 'c2'], ['aktien', 'Aktien weltweit', 'c3'], ['einzel', 'Einzelwerte und Krypto', 'c4']];
  function stapel(name, m) {
    const g = BAUSTEINE.reduce((a, [k]) => a + m[k], 0) || 1;
    return `<div class="stapel"><span>${name}</span><div role="img" aria-label="${name}: ${BAUSTEINE.filter(([k]) => m[k] > 0).map(([k, n]) => `${n} ${prozent(m[k] / g * 100)}`).join(', ')}">${BAUSTEINE.filter(([k]) => m[k] > 0).map(([k, n, c]) => `<i class="${c}" data-w="${m[k] / g * 100}" data-tip="${n}|${euro(m[k])}|${prozent(m[k] / g * 100)}">${m[k] / g > 0.11 ? `<b>${prozent(m[k] / g * 100)}</b>` : ''}</i>`).join('')}</div></div>`;
  }

  const LINIEN = [['basis', 'Erwartet', 'l1'], ['vorsichtig', 'Vorsichtig', 'l2'], ['crash', 'Crash zu Beginn', 'l3']];
  function kurve(svg, v) {
    const W = svg.clientWidth || 600, H = 300, l = 66, rr = 8, o = 16, u = 28;
    const p = v.basis.punkte, a0 = p[0].alter, a1 = p.at(-1).alter;
    const max = Math.max(1, ...LINIEN.flatMap(([k]) => v[k].punkte.map((q) => q.wert)));
    const roh = max / 4, zehner = 10 ** Math.floor(Math.log10(roh)), schrittw = [1, 2, 2.5, 5, 10].map((x) => x * zehner).find((x) => x >= roh);
    const oben = Math.ceil(max / schrittw) * schrittw;
    const x = (a) => l + (a - a0) / (a1 - a0) * (W - l - rr), y = (w) => o + (1 - w / oben) * (H - o - u);
    const kurz = (n) => (n >= 1e6 ? `${String(+(n / 1e6).toFixed(2)).replace('.', ',')} Mio.` : tausend(n));
    let t = '';
    for (let w = 0; w <= oben + 1; w += schrittw) t += `<line class="gitter" x1="${l}" x2="${W - rr}" y1="${y(w)}" y2="${y(w)}"/><text x="${l - 8}" y="${y(w) + 4}" text-anchor="end">${kurz(w)}</text>`;
    const alle = W < 460 ? 10 : 5;
    for (let a = Math.ceil(a0 / alle) * alle; a <= a1; a += alle) t += `<text x="${Math.min(W - 12, Math.max(12, x(a)))}" y="${H - 8}" text-anchor="middle">${a}</text>`;
    if (v.start > a0) t += `<line class="beginn" x1="${x(v.start)}" x2="${x(v.start)}" y1="${o}" y2="${H - u}"/>`;
    t += LINIEN.map(([k, , c]) => `<path class="${c}" d="${v[k].punkte.map((q, i) => `${i ? 'L' : 'M'}${x(q.alter).toFixed(1)} ${y(q.wert).toFixed(1)}`).join('')}"/>`).join('');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `${t}<g class="zeiger" visibility="hidden"><line y1="${o}" y2="${H - u}"/></g>`;
    svg._k = { x, a0, a1, W, l, rr, v };
  }
  function kurveBedienen(svg) {
    let idx = null;
    const zeige = (a) => {
      const k = svg._k;
      idx = Math.min(k.a1, Math.max(k.a0, a));
      const g = $('.zeiger', svg), X = k.x(idx);
      g.setAttribute('visibility', 'visible');
      const li = $('line', g); li.setAttribute('x1', X); li.setAttribute('x2', X);
      const r = svg.getBoundingClientRect();
      tipp(r.left + X, r.top + 30, `<p>Mit ${idx} Jahren</p>${LINIEN.map(([key, n, c]) => `<div><i class="${c}"></i><strong>${euro(k.v[key].punkte[idx - k.a0].wert)}</strong> ${n}</div>`).join('')}`);
    };
    const weg = () => { $('.zeiger', svg).setAttribute('visibility', 'hidden'); idx = null; tippWeg(); };
    const vonMaus = (e) => { const k = svg._k, r = svg.getBoundingClientRect(); zeige(Math.round(k.a0 + (e.clientX - r.left - k.l) / (k.W - k.l - k.rr) * (k.a1 - k.a0))); };
    svg.addEventListener('pointermove', vonMaus);
    svg.addEventListener('pointerdown', vonMaus);
    svg.addEventListener('pointerleave', weg);
    svg.addEventListener('blur', weg);
    svg.addEventListener('focus', () => { if (idx === null) zeige(svg._k.v.start); });
    svg.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); zeige((idx ?? svg._k.v.start) + d); }
    });
  }
  function tipp(x, y, html) {
    const t = $('#tipp');
    t.innerHTML = html; t.hidden = false;
    const b = t.getBoundingClientRect();
    t.style.left = `${Math.max(8, Math.min(innerWidth - b.width - 8, x + 14))}px`;
    t.style.top = `${Math.max(8, Math.min(innerHeight - b.height - 8, y))}px`;
  }
  const tippWeg = () => { $('#tipp').hidden = true; };
  const breiten = () => $$('[data-w]').forEach((e) => { e.style.width = `${Math.min(100, Math.max(0, e.dataset.w))}%`; });

  // ---------- Plan ----------
  const STUFE = { gruen: ['In Ordnung', 'M4 10.5l4 4 8-9'], gelb: ['Beobachten', 'M10 4v8M10 15.5v.5'], rot: ['Handeln', 'M5 5l10 10M15 5L5 15'] };
  const marke = (s) => `<span class="marke ${s}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="${STUFE[s][1]}"/></svg>${STUFE[s][0]}</span>`;
  function risikotext(x, s) {
    const p = prozent(x.wert * 100);
    return {
      klumpen: () => (x.wert < 0.005 ? 'Kein einzelner Baustein ragt heraus.' : `${{ firma: 'Die Firma', immobilien: 'Vermietete Immobilien', position: 'Die größte Aktie' }[x.grund]}: ${p} des gesamten Vermögens.`),
      ausfall: () => `${s.maxBank > 0 ? `Bis zu ${euro(s.maxBank)} liegen bei einer Bank.` : 'Keine großen Guthaben bei einer Bank.'}${s.anleihen > 0 && s.anleihenArt !== 'kurz' ? ' Die Qualität der Anleihen ist nicht gesichert.' : ''}`,
      wertminderung: () => `${p} des rasch verfügbaren Geldes in Einzelaktien, Themen und Krypto.`,
      kredit: () => (x.wert > 0 ? `Schulden in Höhe von ${p} des Vermögens.` : 'Keine Schulden.'),
      illiquide: () => `${p} sind gebunden. Die Rücklage ist zu ${prozent(Math.min(100, Math.floor(x.deckung * 100)))} gedeckt.`,
      shortfall: () => (F.bilanz(s).liquid > 0 ? `Nach Kosten, Steuern und Inflation bleiben etwa ${zahl(x.wert, 1)} % im Jahr.` : 'Noch kein Geld, das arbeiten könnte.'),
    }[x.id]();
  }
  const massnahme = (m) => `<li><h3>${m.titel}</h3><p>${m.warum}</p><p>${m.wie}</p><p class="wer">Wer hilft: ${m.wer}</p></li>`;
  const annahmefeld = (k, label, a) => `<div class="feld zeile"><label for="a-${k}">${label}</label><span class="eingabe kurz"><input type="text" inputmode="decimal" id="a-${k}" data-a="${k}" value="${zahl(a[k], 2).replace(/,?0+$/, '')}" autocomplete="off"><b>%</b></span></div>`;

  function zeigePlan() {
    const s0 = daten(), b0 = F.bilanz(s0), fehlt = [];
    if (!s0.ausgaben) fehlt.push(['Ihre monatlichen Ausgaben', 5]);
    if (!b0.brutto) fehlt.push(['mindestens ein Vermögenswert', 3]);
    if (fehlt.length) {
      $('main').innerHTML = `<div class="spalte"><h1 tabindex="-1">Für den Plan fehlt noch etwas</h1><p class="ein">Bitte ergänzen Sie:</p><ul class="liste">${fehlt.map(([t, n]) => `<li><a href="#check-${n}">${t}</a></li>`).join('')}</ul></div>`;
      return;
    }
    const r = F.analyse(s0), { s, a, z, v, genug: g, kosten: k } = r, m = P.massnahmen(r);
    const lebt = s.phase === 'leben', res = z.reserve, da = Math.max(0, z.reserveIst - z.tilgung);
    const aktIst = s.weltaktien + s.einzelaktien + s.krypto;
    const ende = (x) => (x.leer ? `bis ${x.leer} Jahre` : `über ${a.endalter} Jahre hinaus`);
    const enge = [...z.grenzen].sort((x, y) => x.wert - y.wert);

    $('main').innerHTML = `
    <div class="plankopf"><div>
      ${beispiel ? '<p class="hinweis">Beispiel mit erfundenen Zahlen. <a href="#check-1">Eigenen Vermögenscheck beginnen</a></p>' : ''}
      <h1 tabindex="-1">${P.ueberschrift(r, m)}</h1>
      <p>Reinvermögen ${euro(r.bilanz.netto)}, davon rasch verfügbar ${euro(r.bilanz.liquid)}. ${lebt ? 'Ihr Vermögen soll Sie versorgen.' : `Ab ${v.start} Jahren soll es Sie tragen.`}</p>
      ${s.zweck ? `<blockquote>${esc(s.zweck)}</blockquote>` : ''}
      <ol class="zuerst">${m.slice(0, 3).map(massnahme).join('')}</ol>
    </div>${blatt(s)}</div>
    <nav class="sprung" aria-label="Abschnitte">${[['ruecklage', 'Rücklage'], ['struktur', 'Aufteilung'], ['genug', 'Reicht es?'], ['risiken', 'Risiken'], ['themen', 'Themen'], ['schritte', 'Alle Schritte'], ['annahmen', 'Annahmen']].map(([i, t]) => `<button type="button" data-zu="${i}">${t}</button>`).join('')}</nav>
    <div class="plan">

    <section id="p-ruecklage"><h2>${da >= res.soll ? 'Ihre Rücklage ist vollständig' : `Der Rücklage fehlen ${euro(res.soll - da)}`}</h2>
      <div class="balken" role="img" aria-label="Rücklage: ${euro(da)} von ${euro(res.soll)}"><i data-w="${res.soll ? Math.min(100, da / res.soll * 100) : 100}"></i></div>
      <p class="skala"><span>Vorhanden ${euro(da)}</span><span>Nötig ${euro(res.soll)}</span></p>
      <p>${res.art === 'entnahme' ? `Zwischen Ausgaben und sicheren Einnahmen klafft in den nächsten zehn Jahren eine Lücke von zusammen ${euro(res.zehn)}. Diese Summe${s.gross ? ` und ${euro(s.gross)} für größere Ausgaben` : ''} gehören in Sicherheit.`
        : `${res.monate} Monatsausgaben${s.gross ? ` und ${euro(s.gross)} für größere Ausgaben` : ''} gehören in Sicherheit.${res.art === 'uebergang' ? ` Weil Sie in ${res.bis} Jahren vom Vermögen leben wollen, kommt schrittweise die Lücke der ersten zehn Jahre dazu, heute ${euro(res.zehn * res.anteil)} von ${euro(res.zehn)}.` : ''}`}
      Davon ${euro(Math.min(res.cashSoll, res.soll))} auf Konto und im Geldmarkt${res.soll > res.cashSoll ? ', der Rest in kurzen Anleihen bester Bonität' : ''}. Eine zusätzliche Reserve zum Nachkaufen im Crash ist nicht nötig. Und diese Rücklage bleibt auch im Crash unberührt.</p></section>

    <section id="p-struktur"><h2>${Math.abs(aktIst - z.ziel.aktien) <= z.basis * 0.05 ? `Ihr Aktienanteil passt: Ziel ${prozent(z.quote)}` : `Zu Ihnen passen ${prozent(z.quote)} Aktien`}</h2>
      ${stapel('Heute', z.ist)}${stapel('Ziel', z.ziel)}
      <ul class="legende">${BAUSTEINE.filter(([x]) => z.ist[x] > 0 || z.ziel[x] > 0).map(([, n, c]) => `<li><i class="${c}"></i>${n}</li>`).join('')}</ul>
      <table class="zahlen"><thead><tr><th scope="col">Baustein</th><th scope="col">Heute</th><th scope="col">Ziel</th><th scope="col">Ändern um</th></tr></thead><tbody>${BAUSTEINE.map(([x, n]) => { const d = z.ziel[x] - z.ist[x]; return `<tr><th scope="row">${n}</th><td>${euro(z.ist[x])}</td><td>${euro(z.ziel[x])}</td><td>${Math.abs(d) < 1 ? 'passt' : (d > 0 ? '+' : '') + euro(d)}</td></tr>`; }).join('')}</tbody></table>
      ${z.tilgung ? `<p>Im Ziel sind ${euro(z.tilgung)} für die Tilgung teurer Kredite bereits abgezogen.</p>` : ''}
      <h3>So entsteht Ihr Aktienanteil</h3><p>Die engste Grenze entscheidet, abgerundet auf 5 %.</p>
      <ul class="grenzen">${enge.map((x) => `<li${x.id === z.engste ? ' class="eng"' : ''}><span>${C.GRENZTEXT[x.id][0]}</span><b>${prozent(Math.floor(Math.min(100, x.wert) + 1e-9))}</b><div><i data-w="${x.wert}"></i></div>${x.id === z.engste ? `<p>${C.GRENZTEXT[x.id][1]}</p>` : ''}</li>`).join('')}</ul>
      <h3>Die Crash-Probe</h3>
      <p>Halbieren sich die Kurse, verlieren Sie heute etwa <strong>${euro(aktIst * a.crash / 100)}</strong>, das sind ${prozent(r.bilanz.liquid ? aktIst * a.crash / 100 / r.bilanz.liquid * 100 : 0)} Ihres rasch verfügbaren Geldes. Mit der Zielaufteilung wären es <strong>${euro(z.ziel.aktien * a.crash / 100)}</strong>. Aushalten wollen Sie ${prozent(s.verlust)}.</p></section>

    <section id="p-genug"><h2>${g.bedarf <= 0 ? 'Ihre sicheren Einnahmen decken den Bedarf' : g.quote >= 1 ? 'Vorsichtig gerechnet reicht es' : `Zum Ziel fehlen noch ${euro(g.bedarf - g.haben)}`}</h2>
      ${g.bedarf > 0 ? `<p>Um ${lebt ? 'dauerhaft' : `ab ${v.start} dauerhaft`} vom Vermögen zu leben, brauchen Sie rund <strong>${euro(g.bedarf)}</strong> rasch verfügbares Geld in heutiger Kaufkraft. Im vorsichtigen Szenario haben Sie ${lebt ? 'heute' : 'dann'} <strong>${euro(g.haben)}</strong>. „Dauerhaft“ heißt: Sie entnehmen höchstens ${zahl(a.entnahme, 1).replace(',0', '')}\u00a0% im Jahr. Die Kurven zeigen dagegen, wie lange das Geld bei Ihren tatsächlichen Ausgaben hält.</p>` : ''}
      <ul class="legende linien">${LINIEN.map(([x, n, c]) => `<li><i class="${c}"></i>${n}: reicht ${ende(v[x])}</li>`).join('')}</ul>
      <svg id="kurve" tabindex="0" role="img" aria-label="Verlauf des rasch verfügbaren Vermögens nach Alter in drei Szenarien. Pfeiltasten zeigen die Werte je Alter."></svg>
      <p class="fuss">Rasch verfügbares Vermögen in Euro nach Alter, in heutiger Kaufkraft.${v.start > s.alter ? ' Die gestrichelte Linie zeigt den Beginn der Entnahme.' : ''} Eigenheim, Firma und vermietete Immobilien zählen nicht mit.</p>
      <details class="werte"><summary>Werte als Tabelle</summary><table class="zahlen"><thead><tr><th scope="col">Alter</th>${LINIEN.map(([, n]) => `<th scope="col">${n}</th>`).join('')}</tr></thead><tbody>${v.basis.punkte.filter((q, i) => i === 0 || q.alter % 5 === 0).map((q) => `<tr><th scope="row">${q.alter}</th>${LINIEN.map(([x]) => `<td>${euro(v[x].punkte[q.alter - s.alter].wert)}</td>`).join('')}</tr>`).join('')}</tbody></table></details>
      ${r.bilanz.liquid >= 1e7 ? '<p>Ab etwa 10 bis 15 Millionen Euro verändert mehr Vermögen das Leben nach Erfahrung von HUBER VON ENDE kaum noch. Dann zählt Bewahren mehr als Vermehren.</p>' : ''}</section>

    <section id="p-risiken"><h2>${(() => { const n = r.risiken.filter((x) => x.stufe !== 'gruen').length; return n ? `${['', 'Eines', 'Zwei', 'Drei', 'Vier', 'Fünf', 'Alle'][n]} ${n === 6 ? 'sechs' : 'von sechs'} vermeidbaren Risiken ${n === 1 ? 'braucht' : 'brauchen'} Aufmerksamkeit` : 'Alle sechs vermeidbaren Risiken sind im Griff'; })()}</h2>
      <ul class="risiken">${r.risiken.map((x) => `<li>${marke(x.stufe)}<div><h3>${C.RISIKO[x.id]}</h3><p>${risikotext(x, s)}</p></div></li>`).join('')}</ul>
      <p>Übrig bleiben zwei Risiken, die niemand abschaffen kann: das Schwanken der Weltbörse und die Versuchung, im falschen Moment zu handeln.</p>
      ${k.depot > 0 ? `<h3>Was Ihre Geldanlage kostet</h3><p>Heute etwa ${euro(k.proJahr)} im Jahr.${k.mehrProJahr > 1 ? ` Das sind ${euro(k.mehrProJahr)} mehr als bei einem einfachen ETF-Depot. Über 20 Jahre fehlen Ihnen dadurch rund ${euro(k.in20)} heutiger Kaufkraft.` : ' Weniger geht kaum.'}</p>` : ''}</section>

    <section id="p-themen"><h2>Achtzehn Themen, ${C.THEMEN.filter((t) => ['ok', 'nie'].includes(s.themen[t.id])).length} davon abgehakt</h2>
      <div class="cluster">${C.CLUSTER.map((c, i) => `<div><h3>${c}</h3><ul>${C.THEMEN.filter((t) => t.c === i).map((t) => { const x = s.themen[t.id] || 'offen'; return `<li class="${x}"><span>${t.n}</span><em>${{ ok: 'erledigt', alt: 'veraltet', offen: 'offen', nie: 'betrifft nicht' }[x]}</em></li>`; }).join('')}</ul></div>`).join('')}</div>${beispiel ? '' : '<p><a href="#check-8">Stand der Themen ändern</a></p>'}</section>

    <section id="p-schritte"><h2>Danach, in dieser Reihenfolge</h2><ol class="weitere" start="4">${m.slice(3).map((x) => `<li><details class="klapp"${matchMedia('(min-width:960px)').matches ? ' open' : ''}><summary><h3>${x.titel}</h3></summary><p>${x.warum}</p><p>${x.wie}</p><p class="wer">Wer hilft: ${x.wer}</p></details></li>`).join('')}</ol></section>

    <section id="p-annahmen"><h2>Annahmen ändern</h2><p>Der Plan rechnet neu, sobald Sie ein Feld verlassen. <a href="#methode">Alle Regeln und Quellen</a></p>
      <div class="annahmen">${annahmefeld('entnahme', 'Entnahme pro Jahr', a)}${annahmefeld('aktien', 'Aktienrendite über Inflation', a)}${annahmefeld('inflation', 'Inflation', a)}${annahmefeld('kostenZiel', 'Kosten im Zieldepot', a)}</div></section>

    <section class="ausgabe"><h2>Plan mitnehmen</h2><div class="knoepfe">${eingebettet ? '' : '<button class="knopf" data-tu="druck">Drucken oder als PDF sichern</button>'}<button class="knopf leise" data-tu="kopie">Plan als Text kopieren</button>${eingebettet || beispiel ? '' : '<button class="knopf leise" data-tu="export">Sicherungsdatei speichern</button>'}</div><p id="meldung" role="status"></p>
      <p class="fuss">Dieser Plan ist eine Rechenhilfe zur Finanzbildung. Er nennt Anlageklassen, keine Produkte, und ersetzt keine Anlage-, Steuer- oder Rechtsberatung. Alle Werte beruhen auf Annahmen. Wertpapiere können dauerhaft an Wert verlieren.</p></section></div>`;

    breiten();
    const svg = $('#kurve');
    kurve(svg, v);
    kurveBedienen(svg);
    beobachter?.disconnect();
    beobachter = new ResizeObserver(() => { if (svg.isConnected && svg._k.W !== svg.clientWidth) kurve(svg, v); });
    beobachter.observe(svg);
    $$('.stapel i').forEach((e) => {
      e.addEventListener('pointermove', (ev) => { const [n, w, p] = e.dataset.tip.split('|'); tipp(ev.clientX, ev.clientY + 12, `<div><strong>${w}</strong> ${n}</div><p>${p}</p>`); });
      e.addEventListener('pointerleave', tippWeg);
    });
    $$('[data-zu]').forEach((e) => e.addEventListener('click', () => $(`#p-${e.dataset.zu}`).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' })));
    $$('[data-a]').forEach((e) => e.addEventListener('change', () => {
      const n = Number(e.value.replace(',', '.').replace(/[%\s]/g, '')), ziel = beispiel ? C.BEISPIEL : stand;
      if (Number.isFinite(n) && e.value.trim()) ziel.annahmen = F.normalize({ annahmen: { ...(ziel.annahmen || {}), [e.dataset.a]: n } }).annahmen;
      sichern();
      const hoehe = scrollY, id = e.id;
      zeigePlan();
      scrollTo(0, hoehe);
      setTimeout(() => { if (document.activeElement === document.body) document.getElementById(id)?.focus({ preventScroll: true }); });
    }));
    $$('[data-tu]').forEach((e) => e.addEventListener('click', () => ({ druck: () => window.print(), kopie: () => kopieren(r, m), export: exportieren }[e.dataset.tu]())));
  }
  let beobachter = null;

  async function kopieren(r, m) {
    const t = [`Vermögensplan vom ${heute()}`, P.ueberschrift(r, m), '', `Reinvermögen: ${euro(r.bilanz.netto)}`, `Rasch verfügbar: ${euro(r.bilanz.liquid)}`, `Nötige Rücklage: ${euro(r.z.reserve.soll)}`, `Aktienanteil im Ziel: ${prozent(r.z.quote)}`, '',
      ...m.flatMap((x, i) => [`${i + 1}. ${x.titel}`, `   ${x.warum}`, `   ${x.wie}`, `   Wer hilft: ${x.wer}`, '']), 'Rechenhilfe zur Finanzbildung, keine Anlage-, Steuer- oder Rechtsberatung.'].join('\n');
    try { await navigator.clipboard.writeText(t); $('#meldung').textContent = 'Plan kopiert.'; } catch {
      $('#meldung').innerHTML = 'Der Browser erlaubt das Kopieren nicht. Bitte den Text hier markieren:<textarea readonly rows="8"></textarea>';
      $('#meldung textarea').value = t; $('#meldung textarea').select();
    }
  }
  function exportieren() {
    const u = URL.createObjectURL(new Blob([JSON.stringify(stand, null, 1)], { type: 'application/json' }));
    const l = Object.assign(document.createElement('a'), { href: u, download: 'vermoegenscheck.json' });
    document.body.append(l); l.click(); l.remove();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
    $('#meldung').textContent = 'Sicherungsdatei gespeichert. Sie enthält Ihre Finanzdaten unverschlüsselt.';
  }

  // ---------- Übrige Seiten ----------
  function zeigeStart() {
    beispiel = false;
    $('main').innerHTML = `<div class="start"><div><h1 tabindex="-1">Ihr ganzes Vermögen auf einem Blatt</h1>
      <p>Acht Fragenblöcke, dann ein vorsichtiger Plan: wie viel Rücklage Sie brauchen, wie viele Aktien zu Ihnen passen, ob es reicht und was Sie zuerst regeln sollten.</p>
      <div class="knoepfe"><a class="knopf hell" href="${begonnen ? '#plan' : '#check-1'}">${begonnen ? 'Meinen Plan öffnen' : 'Vermögenscheck beginnen'}</a>${begonnen ? '<a class="knopf umriss" href="#check-1">Angaben ändern</a>' : ''}<a class="knopf umriss" href="#beispiel">Beispiel ansehen</a></div>
      <p class="klein">Ohne Anmeldung. Ihre Angaben bleiben in diesem Browser und werden nirgendwohin gesendet.</p></div>
      ${blatt(F.normalize(C.BEISPIEL), 'Beispiel einer Familie')}</div>
      <div class="spalte breit"><h2>Denken wie ein Family Office, für jedes Vermögen</h2>
      <div class="drei"><div><h3>Erst Sicherheit</h3><p>Wer vom Vermögen lebt, deckt die Lücke zwischen Einnahmen und Ausgaben für zehn Jahre ab. So muss niemand im Crash verkaufen.</p></div>
      <div><h3>Dann eine einfache Aufteilung</h3><p>Weltweit gestreute Aktien, kurze Anleihen, Geldmarkt. Der Aktienanteil richtet sich nach Ihrer Lage und Ihren Nerven, nie nach Prognosen.</p></div>
      <div><h3>Und alles, was dazugehört</h3><p>Testament, Vollmacht, Versicherungen, Firma, Familie. Achtzehn Themen mit klarer Reihenfolge und der passenden Fachperson.</p></div></div>
      <p>Die Regeln folgen veröffentlichten Grundsätzen des Family-Office-Gründers Christoph von Ende, ergänzt um eigene vorsichtige Annahmen. <a href="#methode">So rechnet der Check</a></p>
      <p class="laden"><input type="file" id="datei" accept="application/json,.json"><label for="datei">Sicherungsdatei öffnen</label></p><p id="meldung" role="status"></p></div>`;
    breiten();
    $('#datei').addEventListener('change', async (e) => {
      const d = e.target.files[0];
      if (!d) return;
      try {
        const j = JSON.parse(await d.text());
        if (!j || typeof j !== 'object' || j.v !== 1) throw new Error('Format');
        if (begonnen && !(await fragen('Vorhandene Angaben ersetzen?', 'Die Angaben in diesem Browser werden durch die Datei ersetzt.', 'Ersetzen'))) { e.target.value = ''; return; }
        stand = F.normalize(j); sichern(); location.hash = '#plan';
      } catch { $('#meldung').textContent = 'Diese Datei ist keine Sicherung des Vermögenschecks. Bitte eine Datei wählen, die hier gespeichert wurde.'; }
    });
  }

  function zeigeMethode() {
    const tab = (q) => `<dl>${C.METHODE.filter((x) => x[2] === q).map(([r, u]) => `<dt>${r}</dt><dd>${u}</dd>`).join('')}</dl>`;
    $('main').innerHTML = `<div class="spalte breit"><h1 tabindex="-1">So rechnet der Check</h1>
      <p class="ein">Nichts davon ist ein Geheimnis. Zuerst steht, was Christoph von Ende und sein Family Office veröffentlicht haben, in eigenen Worten zusammengefasst. Danach folgt, was diese App selbst festlegt.</p>
      <div class="methode"><section><h2>Veröffentlichte Grundsätze</h2>${tab('VE')}</section><section><h2>Eigene Annahmen</h2>${tab('AP')}</section></div>
      <h2>Quellen</h2><ul class="liste">${C.QUELLEN.map(([t, u]) => `<li><a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a></li>`).join('')}</ul>
      <p>Es besteht keine Verbindung zu Christoph von Ende oder der Huber von Ende GmbH. Sie haben diese App weder beauftragt noch geprüft. Vom Video wurden Beschreibung und Kapitel ausgewertet, nicht der gesprochene Text.</p></div>`;
  }
  function zeigeRecht() {
    $('main').innerHTML = `<div class="spalte"><h1 tabindex="-1">Impressum und Datenschutz</h1>
      <h2>Impressum</h2><p>MALELU.io iG., Unternehmen in Gründung<br>Salzburg, Österreich<br>E-Mail: <a href="mailto:office@malelu.io">office@malelu.io</a><br>Web: www.malelu.io</p><p>Firmenbuchnummer und UID werden nach der Eintragung ergänzt.</p>
      <h2>Keine Beratung</h2><p>Der Vermögenscheck ist eine Rechenhilfe zur Finanzbildung. Er nennt Anlageklassen und Reihenfolgen, keine einzelnen Produkte, vermittelt nichts und erhält keine Provision. Er ersetzt keine Anlage-, Vermögens-, Steuer- oder Rechtsberatung. Entscheiden Sie erst nach eigener Prüfung oder mit einer befugten Fachperson.</p>
      <h2>Datenschutz</h2><p>Ihre Angaben werden nur im Speicher dieses Browsers abgelegt und nicht übertragen. Es gibt keine Anmeldung, keine Cookies, keine Analyse und keine Inhalte fremder Anbieter. An einem gemeinsam genutzten Gerät löschen Sie Ihre Angaben bitte nach dem Lesen.</p>
      <p>Beim Aufruf der Seite verarbeitet der Server technische Zugriffsdaten wie IP-Adresse, Uhrzeit und Browser, um sie auszuliefern und vor Missbrauch zu schützen (Art. 6 Abs. 1 lit. f DSGVO). Verantwortlich ist MALELU.io iG. Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung und Widerspruch sowie auf Beschwerde bei der Datenschutzbehörde.</p>
      <h2>Schrift</h2><p>Atkinson Hyperlegible Next, SIL Open Font License 1.1.</p></div>`;
  }

  function fragen(titel, text, ja) {
    return new Promise((ok) => {
      const d = $('#dialog');
      d.innerHTML = `<form method="dialog"><h2>${titel}</h2><p>${text}</p><div class="knoepfe"><button class="knopf" value="ja">${ja}</button><button class="knopf leise" value="nein">Abbrechen</button></div></form>`;
      d.returnValue = '';
      $$('button', d).forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); d.close(b.value); }));
      d.addEventListener('close', () => ok(d.returnValue === 'ja'), { once: true });
      d.showModal();
    });
  }

  // ---------- Navigation ----------
  let erster = true;
  function route() {
    const h = location.hash.slice(1), c = h.match(/^check-(\d)$/);
    tippWeg();
    document.body.dataset.seite = c ? 'check' : ['plan', 'beispiel', 'methode', 'rechtliches'].includes(h) ? h : 'start';
    if (c) zeigeCheck(Number(c[1]));
    else if (h === 'plan') { beispiel = false; zeigePlan(); }
    else if (h === 'beispiel') { beispiel = true; zeigePlan(); }
    else if (h === 'methode') zeigeMethode();
    else if (h === 'rechtliches') zeigeRecht();
    else zeigeStart();
    $('#loeschen').hidden = !begonnen;
    if (!erster) { scrollTo(0, 0); $('h1')?.focus({ preventScroll: true }); }
    erster = false;
  }
  $('#loeschen').addEventListener('click', async () => {
    if (!(await fragen('Alle Angaben löschen?', 'Ihre Angaben werden aus diesem Browser entfernt. Das lässt sich nicht rückgängig machen.', 'Löschen'))) return;
    try { localStorage.removeItem(KEY); } catch { /* ohne Speicher */ }
    stand = F.normalize({}); begonnen = false;
    if (location.hash === '' || location.hash === '#start') route(); else location.hash = '#start';
  });
  addEventListener('hashchange', route);
  addEventListener('beforeprint', () => { $$('details.werte').forEach((d) => { d.open = false; }); $$('details.klapp').forEach((d) => { d.open = true; }); });
  laden();
  window.claude?.hot?.snapshot?.(() => (begonnen ? { stand } : {}));
  const start = (d) => { if (!begonnen && d?.stand) { stand = F.normalize(d.stand); begonnen = true; } route(); };
  if (window.claude?.hot?.ready) window.claude.hot.ready(start); else start();
  if (!eingebettet && 'serviceWorker' in navigator && window.isSecureContext && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
