// Leitet aus der Analyse die Maßnahmen ab: reine Funktion, getestet in tests/plan.test.cjs.
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const F = node ? require('./engine.js') : root.FO;
  const C = node ? require('./content.js') : root.FOC;

  const euro = (x) => {
    const n = Math.abs(x) >= 10000 ? Math.round(x / 1000) * 1000 : Math.abs(x) >= 1000 ? Math.round(x / 100) * 100 : Math.round(x);
    return `${n < 0 ? '−' : ''}${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}\u00a0€`;
  };
  const zahl = (x, d = 0) => x.toFixed(d).replace('.', ',').replace('-', '−');
  const prozent = (x, d = 0) => `${zahl(x, d)}\u00a0%`;

  function massnahmen(r) {
    const { s, z, v, genug: g, bilanz: b, kosten: k } = r;
    const m = [], add = (p, id, titel, warum, wie, wer) => m.push({ p, id, titel, warum, wie, wer: wer || 'Sie selbst' });
    const ampel = Object.fromEntries(r.risiken.map((x) => [x.id, x]));
    const lebt = s.phase === 'leben';
    const steuer = s.land === 'at' ? 'Vorher die KESt auf Gewinne berechnen. Aktien und Fonds aus der Zeit vor 2011 können steuerfrei sein.' : 'Vorher die Abgeltungsteuer auf Gewinne berechnen. Aktien aus der Zeit vor 2009 können steuerfrei sein.';
    const sparMonat = v.sparen / 12;

    if (z.tilgung > 0) add(100, 'tilgung', `Teure Kredite tilgen: ${euro(z.tilgung)}`, 'Keine sichere Anlage bringt so viel, wie diese Kredite kosten.', 'Aus dem Guthaben zurückzahlen. Drei Monatsausgaben bleiben auf dem Konto.');
    else if (s.dKonsum + s.dLombard > 0) add(100, 'tilgung', 'Teure Kredite zuerst abbauen', 'Konsum- und Wertpapierkredite kosten mehr, als eine sichere Anlage bringt.', 'Jeden freien Euro in die Rückzahlung stecken, bevor Sie neu anlegen.', 'Bank, Schuldnerberatung');
    if (!lebt && sparMonat < 0) add(97, 'minus', `Monatliches Minus von ${euro(-sparMonat)} schließen`, 'Solange mehr hinausgeht als hereinkommt, hält kein Plan.', 'Drei Monate alle Ausgaben notieren und die drei größten Posten kürzen.');

    const da = Math.max(0, z.reserveIst - z.tilgung), fehlt = z.reserve.soll - da;
    if (fehlt > Math.max(500, z.reserve.soll * 0.02)) {
      const umschichten = Math.min(fehlt, Math.max(0, s.weltaktien + s.einzelaktien + s.krypto + s.gold - z.ziel.aktien));
      const wie = umschichten > 0 ? `${euro(umschichten)} aus Aktien, Gold oder Einzelwerten in Geldmarkt und kurze Anleihen umschichten.${umschichten < fehlt - 1 && sparMonat > 0 ? ' Den Rest aus dem Sparbetrag aufbauen.' : ''} ${steuer}`
        : sparMonat > 0 ? `Mit Ihrem Sparbetrag von ${euro(sparMonat)} im Monat dauert das etwa ${Math.ceil(fehlt / sparMonat)} Monate. Bis dahin nichts in Aktien stecken.` : 'Ausgaben senken oder gebundenes Vermögen verkaufen, bis die Rücklage steht.';
      add(95, 'ruecklage', `Rücklage auffüllen: es fehlen ${euro(fehlt)}`, lebt ? 'Ihre Rücklage deckt keine zehn Jahre. In einer langen Börsenflaute müssten Sie Aktien im Tief verkaufen.' : z.reserve.art === 'uebergang' ? 'Der Ruhestand rückt näher. Jetzt entsteht Schritt für Schritt die Zehn-Jahres-Rücklage.' : 'Ohne Rücklage wird jede größere Rechnung zum Kredit.', wie);
    }

    const aktIst = s.weltaktien + s.einzelaktien + s.krypto, diff = aktIst - z.ziel.aktien, band = z.basis * 0.05;
    if (z.basis > 0 && diff > band && aktIst > 0) add(83, 'senken', `Schwankende Anlagen um ${euro(diff)} verringern`, `Sie halten ${prozent(aktIst / b.liquid * 100)} in Aktien und Einzelwerten. Zu Ihren Angaben passen ${prozent(z.quote)}.`, `Zuerst Einzelwerte verkaufen, dann breite Fonds. ${steuer}`);
    if (diff < -band && fehlt <= Math.max(500, z.reserve.soll * 0.02) && z.tilgung === 0) add(56, 'anlegen', `${euro(-diff)} nach Plan breit anlegen`, 'Geld über der Rücklage verliert Jahr für Jahr Kaufkraft. Auf einen Crash zu warten ist eine Wette auf den Zeitpunkt.', 'In einen weltweit gestreuten Aktienkorb, auf einmal oder in festen Raten über höchstens zwölf Monate. Den Plan vorher aufschreiben.');
    if (s.einzelaktien + s.krypto > 0 && ampel.wertminderung.stufe !== 'gruen' && diff <= band) add(59, 'einzel', `Einzelwerte von ${euro(s.einzelaktien + s.krypto)} schrittweise ersetzen`, 'Eine einzelne Aktie kann dauerhaft wertlos werden, der Weltmarkt nicht so leicht.', `In breite Fonds tauschen. ${steuer}`);

    if (ampel.klumpen.stufe !== 'gruen') {
      const was = { firma: 'Ihre Firma', immobilien: 'Ihre vermieteten Immobilien', position: 'Ihre größte Aktie' }[ampel.klumpen.grund];
      add(ampel.klumpen.stufe === 'rot' ? 80 : 50, 'klumpen', `Abhängigkeit verringern: ${was}`, `Hier ${ampel.klumpen.grund === 'immobilien' ? 'stecken' : 'steckt'} ${prozent(ampel.klumpen.wert * 100)} Ihres Vermögens. Fällt dieser Teil aus, trifft es alles andere mit.`, ampel.klumpen.grund === 'firma' ? 'Gewinne regelmäßig aus der Firma ins Privatvermögen holen und dort breit streuen.' : ampel.klumpen.grund === 'immobilien' ? 'Keine weitere Immobilie kaufen. Neues Geld streuen und bei jeder Vermietung prüfen, ob ein Verkauf mehr Ruhe bringt.' : `In Schritten verkaufen und breit streuen. ${steuer}`, 'Steuerberatung');
    }
    if (b.schulden - s.dKonsum - s.dLombard > 0 && ampel.kredit.stufe !== 'gruen' && s.dKonsum + s.dLombard === 0) add(ampel.kredit.stufe === 'rot' ? 78 : 47, 'schulden', 'Entschuldung planen', s.phase === 'aufbau' ? `Kredite machen ${prozent(ampel.kredit.wert * 100)} Ihres Vermögens aus.` : 'Wer Vermögen behalten will, steht ohne Schulden am sichersten.', 'Restschuld, Zinsbindung und Sondertilgung je Kredit auflisten. Ziel: schuldenfrei, bevor das Erwerbseinkommen endet.', 'Bank');
    if (s.maxBank > 100000) add(76, 'bank', `Guthaben über 100.000 € verteilen: ${euro(s.maxBank - 100000)}`, 'Die gesetzliche Einlagensicherung gilt pro Person und Bank bis 100.000 €.', 'Auf eine zweite Bank oder in einen Geldmarktfonds umlegen. Fonds sind Sondervermögen und fallen nicht in die Insolvenz der Bank.');
    if (s.anleihen > 0 && s.anleihenArt !== 'kurz') add(46, 'anleihen', 'Anleihen prüfen und vereinfachen', 'Der sichere Teil hat eine Aufgabe: im Crash ruhig bleiben. Lange Laufzeiten und hohe Zinsen gefährden das.', 'Auf kurze Restlaufzeit, beste Bonität und Euro umstellen.');

    if (g.bedarf > 0 && g.quote < 1) add(v.start - s.alter <= 10 ? 72 : 54, 'genug', `Ziel anpassen: gedeckt sind ${prozent(Math.floor(g.quote * 100))}`, `Vorsichtig gerechnet brauchen Sie mit ${v.start} rund ${euro(g.bedarf)} und haben dann etwa ${euro(g.haben)}.`, lebt ? 'Entnahmen senken oder gebundenes Vermögen frei machen. Schon kleine dauerhafte Kürzungen wirken stark.' : 'Drei Hebel ausprobieren: später beginnen, weniger ausgeben, mehr sparen. Die App rechnet sofort neu.');
    if (k.mehrProJahr > 100 && s.kosten > 0.4) add(57, 'kosten', `Anlagekosten senken: ${euro(k.mehrProJahr)} im Jahr`, `In 20 Jahren summiert sich das auf etwa ${euro(k.in20)} heutiger Kaufkraft.`, `Teure Fonds und Verträge auflisten und günstigere Lösungen suchen. ${steuer}`, 'Honorarberater ohne Provision');
    if (s.depots > 5) add(28, 'einfach', 'Konten und Depots zusammenlegen', `${s.depots} Konten, Depots und Verträge kosten Zeit und erschweren den Notfall.`, 'Alles streichen, was keinen klaren Zweck hat.');

    for (const t of C.THEMEN) {
      const d = F.dringlichkeit(s, t.id);
      if (!d || ['uebersicht', 'liquiditaet', 'risiko', 'ziele'].includes(t.id)) continue;
      const alt = s.themen[t.id] === 'alt';
      add({ 3: t.id === 'vollmacht' ? 88 : 86, 2: 62, 1: 20 }[d], `thema-${t.id}`, alt ? `${t.n} auf den neuesten Stand bringen` : t.t, t.f, `${alt ? 'Unterlagen hervorholen und mit der heutigen Lage abgleichen.' : t.h}${t[s.land] ? ` ${t[s.land]}` : ''}`, t.w);
    }
    if (k.depot > 0) {
      if (s.land === 'de') add(26, 'steuer', 'Freistellungsauftrag und Vorabpauschale prüfen', 'Im Januar bucht die Depotbank die Steuer auf thesaurierende Fonds ab.', 'Sparerpauschbetrag auf die Banken verteilen und etwas Guthaben auf dem Verrechnungskonto lassen.', 'Depotbank, Steuerberatung');
      else add(24, 'steuer', 'Steuerstatus Ihrer Fonds prüfen', 'Fonds ohne österreichische Steuermeldung werden pauschal und oft teurer besteuert.', 'Nur Meldefonds halten. Bei einem Depot im Ausland die Erträge in der Steuererklärung angeben.', 'Steuerberatung');
    }
    add(10, 'jahr', 'Jahrestermin eintragen', 'Einmal im Jahr genügt. Wer öfter hinschaut, handelt öfter falsch.', 'Beträge hier aktualisieren. Weicht ein Baustein um mehr als 5 Prozentpunkte ab, zuerst mit neuem Geld ausgleichen, erst dann verkaufen.');
    return m.sort((x, y) => y.p - x.p);
  }

  function ueberschrift(r, m) {
    const t = m[0], da = Math.max(0, r.z.reserveIst - r.z.tilgung);
    const jahre = r.z.reserve.zehn > 0 ? Math.floor(Math.max(0, da - r.s.gross) / (r.z.reserve.zehn / 10)) : 0;
    const kopf = {
      tilgung: 'Zuerst die teuren Kredite, dann die Geldanlage.',
      minus: 'Zuerst müssen Einnahmen und Ausgaben zusammenpassen.',
      ruecklage: r.s.phase === 'leben' ? `Ihre Rücklage reicht für etwa ${jahre} statt zehn Jahre.` : 'Zuerst fehlt Ihnen Sicherheit, nicht Rendite.',
      'thema-vollmacht': 'Ihr Geld ist weiter als Ihre Vorsorge.',
      'thema-testament': 'Ihr Geld ist weiter als Ihre Vorsorge.',
      senken: 'Ihr Vermögen schwankt stärker, als Ihnen guttut.',
      klumpen: 'Ein einzelner Baustein trägt zu viel.',
      schulden: 'Ihre Schulden sind das größte Risiko.',
      bank: 'Zu viel Geld liegt bei einer einzigen Bank.',
      genug: 'Ziel und Vermögen passen noch nicht zusammen.',
    }[t.id];
    return kopf || 'Ihre Basis steht. Jetzt zählt die Ordnung im Detail.';
  }

  const api = { massnahmen, ueberschrift, euro, prozent, zahl };
  if (node) module.exports = api; else root.FOP = api;
})(typeof window !== 'undefined' ? window : globalThis);
