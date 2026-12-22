// Fragen, Vermögensthemen und Texte. Quellenkürzel: VE = veröffentlichter Grundsatz von Christoph von Ende
// bzw. HUBER VON ENDE (sinngemäß, in eigenen Worten), AP = eigene, vorsichtige Annahme dieser App.
(function (root) {
  'use strict';

  const POSTEN = {
    cash: 'Konto, Tagesgeld, Geldmarkt', anleihen: 'Anleihen und Festgeld', weltaktien: 'Breite Aktien-ETFs und Fonds',
    einzelaktien: 'Einzelaktien und Themenfonds', gold: 'Gold', krypto: 'Kryptowerte',
    vorsorge: 'Versicherungen und Vorsorge', eigenheim: 'Eigenheim', immobilien: 'Vermietete Immobilien',
    firma: 'Firma und Beteiligungen', sonstiges: 'Sonstiges Vermögen',
    dEigen: 'Kredit Eigenheim', dImmo: 'Kredit vermietete Immobilien', dKonsum: 'Konsumkredit und Kontominus', dLombard: 'Wertpapierkredit',
  };

  const lebt = (s) => s.phase === 'leben';
  const SCHRITTE = [
    { titel: 'Ihre Situation', text: 'Eine gute Empfehlung beginnt wie beim Arzt: erst verstehen, dann handeln.', felder: [
      { k: 'land', typ: 'wahl', label: 'Wo sind Sie steuerlich zu Hause?', opt: [['at', 'Österreich'], ['de', 'Deutschland']] },
      { k: 'alter', typ: 'zahl', label: 'Ihr Alter', einheit: 'Jahre' },
      { k: 'haushalt', typ: 'wahl', label: 'Für wen planen Sie?', opt: [['allein', 'Für mich allein'], ['paar', 'Für uns als Paar']], neu: true },
      { k: 'verheiratet', typ: 'ja', label: 'Verheiratet oder eingetragene Partnerschaft', wenn: (s) => s.haushalt === 'paar' },
      { k: 'kinder', typ: 'zahl', label: 'Kinder', einheit: 'Anzahl' },
      { k: 'beruf', typ: 'wahl', label: 'Womit verdienen Sie Ihr Geld?', opt: [['angestellt', 'Angestellt'], ['selbst', 'Selbstständig'], ['unternehmer', 'Eigene Firma'], ['ruhestand', 'Im Ruhestand']] },
    ] },
    { titel: 'Ihre Ziele', text: 'Vermögen aufbauen und Vermögen behalten folgen verschiedenen Regeln. Deshalb steht diese Frage vor jeder Zahl.', felder: [
      { k: 'phase', typ: 'wahl', label: 'Was soll Ihr Vermögen jetzt leisten?', neu: true, opt: [
        ['aufbau', 'Wachsen', 'Ich spare noch und brauche das Geld lange nicht.'],
        ['erhalt', 'Erhalten', 'Ich habe viel erreicht und will es nicht mehr verlieren.'],
        ['leben', 'Mich versorgen', 'Ich lebe schon heute zum Teil vom Vermögen.']] },
      { k: 'zweck', typ: 'text', label: 'Wofür ist das Geld da?', hilfe: 'Ein Satz genügt. Er steht oben auf Ihrem Plan.', platz: 'Zum Beispiel: mehr Zeit für die Familie' },
      { k: 'ab', typ: 'zahl', label: 'Ab welchem Alter möchten Sie vom Vermögen leben können?', einheit: 'Jahre', wenn: (s) => !lebt(s) },
      { k: 'budget', typ: 'euro', label: 'Wie viel brauchen Sie dann im Monat?', hilfe: 'In heutiger Kaufkraft. Leer lassen, wenn es so viel ist wie heute.', wenn: (s) => !lebt(s) },
      { k: 'rente', typ: 'euro', label: 'Pension oder Rente, die noch dazukommt, pro Monat', hilfe: 'Netto, für den ganzen Haushalt. Österreich: Pensionskonto. Deutschland: Renteninformation.' },
      { k: 'renteAb', typ: 'zahl', label: 'Diese Pension beginnt mit', einheit: 'Jahren' },
    ] },
    { titel: 'Geld, an das Sie rasch herankommen', text: 'Runde Beträge reichen. Was es nicht gibt, bleibt leer.', felder: [
      { k: 'cash', typ: 'euro', label: POSTEN.cash },
      { k: 'maxBank', typ: 'euro', label: 'Davon höchster Betrag bei einer einzigen Bank', hilfe: 'Pro Person. Geldmarktfonds zählen nicht mit, sie sind Sondervermögen.', wenn: (s) => s.cash > 0 || s.anleihen > 0 },
      { k: 'anleihen', typ: 'euro', label: POSTEN.anleihen },
      { k: 'anleihenArt', typ: 'wahl', label: 'Welche Anleihen sind das?', wenn: (s) => s.anleihen > 0, opt: [['kurz', 'Kurze Laufzeit, beste Bonität'], ['gemischt', 'Auch lange Laufzeit oder hoher Zins'], ['unklar', 'Weiß ich nicht']] },
      { k: 'weltaktien', typ: 'euro', label: POSTEN.weltaktien, hilfe: 'Breit gestreut über viele Länder und Branchen.' },
      { k: 'einzelaktien', typ: 'euro', label: POSTEN.einzelaktien },
      { k: 'topPosition', typ: 'euro', label: 'Ihre größte einzelne Aktie', wenn: (s) => s.einzelaktien > 0 },
      { k: 'gold', typ: 'euro', label: POSTEN.gold },
      { k: 'krypto', typ: 'euro', label: POSTEN.krypto },
    ] },
    { titel: 'Gebundenes Vermögen und Schulden', text: 'Setzen Sie an, was Sie heute vorsichtig geschätzt dafür bekämen.', felder: [
      ...['eigenheim', 'immobilien', 'firma', 'vorsorge', 'sonstiges'].map((k) => ({ k, typ: 'euro', label: POSTEN[k] })),
      ...['dEigen', 'dImmo', 'dKonsum', 'dLombard'].map((k) => ({ k, typ: 'euro', label: POSTEN[k], hilfe: k === 'dEigen' ? 'Offener Betrag, nicht die Monatsrate.' : '' })),
    ] },
    { titel: 'Einnahmen und Ausgaben', text: 'Aus der Lücke zwischen beiden ergibt sich, wie viel Sicherheit Sie brauchen. Alle Angaben netto pro Monat für den Haushalt.', felder: [
      { k: 'einkommen', typ: 'euro', label: (s) => (lebt(s) ? 'Sichere Einnahmen heute' : 'Einkommen'), hilfe: (s) => (lebt(s) ? 'Pension, Rente, Gehalt. Keine Zinsen und Dividenden.' : '') },
      { k: 'miete', typ: 'euro', label: 'Mieteinnahmen nach Kosten und Kreditrate' },
      { k: 'ausgaben', typ: 'euro', label: 'Ausgaben', hilfe: 'Alles, auch Kreditraten, Urlaub und ein Zwölftel der Jahresrechnungen.' },
      { k: 'gross', typ: 'euro', label: 'Größere Ausgaben in den nächsten fünf Jahren, zusammen', hilfe: 'Zum Beispiel Auto, Dach, Ausbildung der Kinder.' },
      { k: 'sicher', typ: 'wahl', label: 'Wie sicher ist Ihr Einkommen?', wenn: (s) => !lebt(s), opt: [['sicher', 'Sehr sicher'], ['mittel', 'Normal'], ['unsicher', 'Schwankt stark']] },
    ] },
    { titel: 'Ihr Umgang mit Verlusten', text: 'Aktien sind schon mehrmals um rund die Hälfte gefallen. Entscheidend ist, was Sie dann wirklich tun. Die Vorauswahl ist nur ein Platzhalter, bitte jede Antwort prüfen.', felder: [
      { k: 'verlust', typ: 'regler', label: 'Welchen Rückgang Ihres rasch verfügbaren Vermögens halten Sie aus?', min: 0, max: 50, step: 5 },
      { k: 'crash', typ: 'wahl', label: 'Die Kurse haben sich halbiert, die Nachrichten sind düster. Was tun Sie?', opt: [
        ['alles', 'Ich verkaufe alles'], ['teil', 'Ich verkaufe einen Teil'], ['halten', 'Ich lasse alles, wie es ist'], ['nachkauf', 'Ich stelle meine Aufteilung durch Käufe wieder her']] },
      { k: 'horizont', typ: 'wahl', label: 'Wie lange kann Geld liegen bleiben, das Sie nicht als Rücklage brauchen?', opt: [['0', 'Unter 3 Jahre'], ['3', '3 bis 5 Jahre'], ['5', '5 bis 10 Jahre'], ['10', '10 bis 15 Jahre'], ['15', 'Über 15 Jahre']] },
    ] },
    { titel: 'Kosten und Aufwand', text: 'Künftige Renditen kennt niemand. Kosten stehen heute schon fest.', felder: [
      { k: 'kosten', typ: 'prozent', label: 'Laufende Kosten Ihrer Geldanlage pro Jahr', hilfe: 'Fondskosten plus Depot- und Beratungsgebühr. Einfache ETF-Depots liegen um 0,2 %, aktive Fonds oft bei 1,5 bis 2,5 %.' },
      { k: 'depots', typ: 'zahl', label: 'Konten, Depots und Verträge, um die Sie sich kümmern', einheit: 'Anzahl' },
    ] },
    { titel: 'Achtzehn Themen rund ums Vermögen', text: 'Ein Depot ist nur ein Teil. Tippen Sie an, wo Sie stehen. Was offen bleibt, kommt in Ihren Plan.', themen: true },
  ];

  const CLUSTER = ['Struktur und Strategie', 'Risiko und Absicherung', 'Recht, Familie und Vorsorge', 'Weitergabe und Werte', 'Orientierung und Klarheit'];
  // n = Name, t = Aufgabe, h = nächster Schritt, f = Frage, w = wer hilft, at/de = Hinweis je Land
  const THEMEN = [
    { id: 'uebersicht', c: 0, n: 'Gesamtübersicht', t: 'Vermögensübersicht aktuell halten', h: 'Einmal im Jahr alle Kontostände und Restschulden hier eintragen.', f: 'Steht Ihr ganzes Vermögen samt Schulden aktuell auf einem Blatt?', w: 'Sie selbst, mit dieser App' },
    { id: 'strategie', c: 0, n: 'Anlagestrategie', t: 'Aufteilung schriftlich festlegen', h: 'Eine Seite genügt: Anteile für Aktien, Anleihen und Geldmarkt, ab welcher Abweichung Sie ausgleichen, und was Sie im Crash nicht tun werden. Datum und Unterschrift darunter.', f: 'Haben Sie eine feste Aufteilung schriftlich festgelegt?', w: 'Sie selbst oder ein unabhängiger Berater' },
    { id: 'liquiditaet', c: 0, n: 'Rücklage', t: 'Rücklage vom Depot trennen', h: 'Ein eigenes Konto oder Unterdepot nur für die Rücklage eröffnen.', f: 'Liegt Ihre Rücklage getrennt vom Depot?', w: 'Sie selbst' },
    { id: 'versicherung', c: 1, n: 'Versicherungen', t: 'Versicherungen prüfen lassen', h: 'Alle Polizzen auf eine Liste setzen. Zuerst die Risiken prüfen, die Sie ruinieren könnten: Haftung, Arbeitskraft, Todesfall, Wohngebäude.', f: 'Sind Haftpflicht, Berufsunfähigkeit und Todesfall passend zur heutigen Lage versichert?', w: 'Unabhängiger Versicherungsmakler' },
    { id: 'immobilien', c: 1, n: 'Immobilien', t: 'Immobilien nüchtern durchrechnen', h: 'Je Objekt auf einer Zeile: Miete im Jahr, Kosten, Instandhaltung, Restschuld, Ende der Zinsbindung. Was dann übrig bleibt, durch den Verkaufswert teilen.', f: 'Kennen Sie Rendite, Rücklagen und Restlaufzeiten Ihrer Kredite?', w: 'Steuerberatung, Bank' },
    { id: 'firma', c: 1, n: 'Firma und Beteiligungen', t: 'Firma auf Ausfall und Erbfall vorbereiten', h: 'Vertretung und Bankvollmachten für den Notfall regeln. Dann den Gesellschaftsvertrag mit dem Testament abgleichen lassen.', f: 'Wäre die Firma ohne Sie handlungsfähig, und ist der Gesellschaftsvertrag auf den Erbfall abgestimmt?', w: 'Rechtsanwalt, Steuerberatung' },
    { id: 'risiko', c: 1, n: 'Risikoüberblick', t: 'Größtes Einzelrisiko benennen', h: 'Das größte Risiko aus diesem Plan aufschreiben und eine Gegenmaßnahme dazu.', f: 'Wissen Sie, welcher einzelne Ausfall Sie am härtesten träfe?', w: 'Sie selbst, mit dem Risikobild im Plan' },
    { id: 'ehevertrag', c: 2, n: 'Ehevertrag', t: 'Ehevertrag klären', h: 'Gemeinsam festhalten, was mit Firma, Haus und Depot geschehen soll, und damit zum Notar gehen.', f: 'Ist geregelt, was bei einer Trennung mit Firma, Immobilien und Depot geschieht?', w: 'Notar, Rechtsanwalt',
      at: 'Ohne Vertrag gilt in der Ehe Gütertrennung, bei der Scheidung wird aber eheliches Vermögen aufgeteilt.', de: 'Ohne Vertrag gilt die Zugewinngemeinschaft.' },
    { id: 'testament', c: 2, n: 'Testament und Nachfolge', t: 'Testament errichten', h: 'Aufschreiben, wer was bekommen soll, und es fachkundig prüfen lassen.', f: 'Gibt es ein gültiges Testament, das zu Ihrer heutigen Familie passt?', w: 'Notar, Rechtsanwalt für Erbrecht',
      at: 'Es gibt keine Erbschaftsteuer. Bei Immobilien fällt Grunderwerbsteuer an, größere Schenkungen sind dem Finanzamt zu melden. Unverheiratete Partner erben ohne Testament in der Regel nichts.',
      de: 'Freibeträge derzeit 500.000 € für Ehepartner und 400.000 € je Kind, alle zehn Jahre neu nutzbar. Ein Verfahren beim Bundesverfassungsgericht läuft, vor großen Schenkungen den Stand prüfen. Unverheiratete Partner erben ohne Testament nichts.' },
    { id: 'vollmacht', c: 2, n: 'Vorsorgevollmacht', t: 'Vorsorgevollmacht errichten', h: 'Vertrauensperson auswählen, mit ihr sprechen und einen Termin vereinbaren.', f: 'Darf eine Vertrauensperson für Sie handeln, wenn Sie es nicht können, und weiß sie, wo die Vollmacht liegt?', w: 'Notar, Rechtsanwalt',
      at: 'Errichtung bei Notariat, Rechtsanwalt oder Erwachsenenschutzverein, Eintrag im Österreichischen Zentralen Vertretungsverzeichnis. Dazu eine Patientenverfügung.',
      de: 'Für Immobilien und Firma notariell. Eintrag im Zentralen Vorsorgeregister möglich. Dazu eine Patientenverfügung.' },
    { id: 'governance', c: 2, n: 'Familienregeln', t: 'In der Familie offen über Geld reden', h: 'Ein Gespräch im Jahr, zu dem alle Betroffenen kommen. Eine Frage reicht für den Anfang: Was soll das Vermögen für uns leisten?', f: 'Sind Erwartungen in der Familie ausgesprochen, bevor es um Geld geht?', w: 'Familie, bei Bedarf Mediator' },
    { id: 'philanthropie', c: 3, n: 'Spenden und Stiften', t: 'Spenden und Stiften bewusst entscheiden', h: 'Einen festen Jahresbetrag und ein bis zwei Anliegen wählen. Vor einer Stiftung die laufenden Kosten rechnen lassen.', f: 'Soll Ihr Vermögen über die Familie hinaus etwas bewirken, und bleibt genug für Sie selbst?', w: 'Steuerberatung' },
    { id: 'bildung', c: 3, n: 'Finanzwissen der Kinder', t: 'Kindern den Umgang mit Geld beibringen', h: 'Taschengeld, dann ein eigenes kleines Depot, später einmal im Jahr gemeinsam auf dieses Blatt schauen.', f: 'Lernt die nächste Generation, mit Geld umzugehen?', w: 'Familie' },
    { id: 'wegzug', c: 3, n: 'Umzug ins Ausland', t: 'Steuerfolgen eines Umzugs klären', h: 'Vor dem Umzug beraten lassen, nicht danach. Eine Liste der Beteiligungen und Kursgewinne mitbringen.', f: 'Kennen Sie die Steuerfolgen, falls Sie oder ein Erbe ins Ausland ziehen?', w: 'Steuerberatung für internationales Recht',
      at: 'Beim Wegzug können nicht realisierte Kursgewinne besteuert werden.', de: 'Die Wegzugsteuer betrifft Firmenanteile und kann auch große Fondsbestände treffen.' },
    { id: 'ziele', c: 4, n: 'Ziele und Prioritäten', t: 'Aufschreiben, wann es genug ist', h: 'Den Betrag und das Datum aufschreiben, ab dem Sie nicht mehr mehr brauchen.', f: 'Wissen Sie, ab wann es genug ist?', w: 'Sie selbst, zusammen mit dem Partner' },
    { id: 'verstaendnis', c: 4, n: 'Verständnis der Anlage', t: 'Die eigene Geldanlage verstehen', h: 'Zu jeder Anlage einen Satz schreiben: Was ist das, was kostet es, wozu habe ich es? Was sich nicht erklären lässt, kommt auf die Prüfliste.', f: 'Können Sie Ihre Geldanlage in drei Sätzen erklären?', w: 'Sie selbst' },
    { id: 'kontakte', c: 4, n: 'Ansprechpartner', t: 'Liste der Ansprechpartner anlegen', h: 'Name, Aufgabe, Telefonnummer und Jahreskosten jedes Beraters auf eine Seite schreiben und zur Notfallmappe legen.', f: 'Kennt Ihre Familie alle Berater, deren Aufgaben und Kosten?', w: 'Sie selbst' },
    { id: 'notfall', c: 4, n: 'Notfallmappe', t: 'Notfallmappe anlegen', h: 'Konten, Verträge, Vollmachten und Hinweise zu Passwörtern an einem Ort sammeln. Zwei Personen sagen, wo er ist.', f: 'Findet Ihre Familie Verträge, Konten und Zugänge auch ohne Sie?', w: 'Sie selbst' },
  ];

  const GRENZTEXT = {
    verlust: ['Ihr erträglicher Verlust', 'Halbieren sich Aktien, darf Ihr Vermögen höchstens so weit fallen, wie Sie angegeben haben.'],
    verhalten: ['Ihr Verhalten im Crash', 'Wer im Tief verkauft, macht den Verlust dauerhaft.'],
    horizont: ['Ihr Zeithorizont', 'Geld, das bald gebraucht wird, gehört nicht in Aktien.'],
    einkommen: ['Ihr Einkommen', 'Ein schwankendes Einkommen trägt weniger Schwankung im Depot.'],
    phase: ['Vorsichtsgrenze', 'Diese App rät im Aufbau nie zu mehr als 80 % Aktien, beim Erhalten und Entnehmen nie zu mehr als 60 %.'],
    reserve: ['Ihre Rücklage', 'Nur was nach der Rücklage übrig bleibt, darf schwanken.'],
  };

  const RISIKO = {
    klumpen: 'Klumpenrisiko', ausfall: 'Ausfallrisiko', wertminderung: 'Dauerhafter Verlust', kredit: 'Kreditrisiko', illiquide: 'Gebundenes Geld', shortfall: 'Kaufkraftverlust',
  };

  // Methode: [Regel, Umsetzung, Quelle]
  const METHODE = [
    ['Erst die Gesamtsituation, dann der Rat', 'Situation, Ziele und Prioritäten stehen vor jeder Zahl. Das ganze Vermögen steht auf einem Blatt.', 'VE'],
    ['Aufbauen und Behalten trennen', 'Beim Erhalten zählen Streuung, wenig Schulden und Einfachheit mehr als Rendite.', 'VE'],
    ['Zehn Jahre Lücke absichern', 'Wer vom Vermögen lebt, legt die Lücke zwischen Ausgaben und sicheren Einnahmen für zehn Jahre zurück.', 'VE'],
    ['Keine Extrakasse für den Crash', 'Geld über der Rücklage wartet nicht auf günstigere Kurse.', 'VE'],
    ['Aktienanteil nach Tragfähigkeit', 'So viel, wie Lage und Nerven zulassen. Es gilt immer die engste Grenze.', 'VE'],
    ['Einfach und weltweit streuen', 'Ein weltweiter Aktienkorb, kurze Anleihen bester Bonität, die Rücklage getrennt im Geldmarkt.', 'VE'],
    ['Keine Prognosen', 'Feste Aufteilung, kaufen, halten, regelmäßig zurück auf den Plan.', 'VE'],
    ['Kosten senken', 'Jeder gesparte Kostenpunkt bleibt sicher bei Ihnen.', 'VE'],
    ['Achtzehn Themen in fünf Gruppen', 'Recht, Familie und Vorsorge gehören dazu. Für jedes Thema nennt der Plan die passende Fachperson.', 'VE'],
    ['Die ersten drei Jahre in bar', 'Von der Zehn-Jahres-Rücklage liegen drei Jahre auf Konto und Geldmarkt, der Rest in kurzen Anleihen.', 'AP'],
    ['Notgroschen im Berufsleben', '6, 9 oder 12 Monatsausgaben, je nach Sicherheit des Einkommens, dazu geplante große Ausgaben.', 'AP'],
    ['Übergang vor dem Ruhestand', 'In den zehn Jahren davor wächst die Rücklage schrittweise auf die zehn Jahreslücken an.', 'AP'],
    ['Obergrenze für Aktien', '80 % im Aufbau, 60 % beim Erhalten und Entnehmen. Gerechnet wird mit einem Kursrückgang von 50 %.', 'AP'],
    ['Vorsichtige Renditen', 'Aktien 4 %, Gold 1 %, Anleihen 0,5 % und Geldmarkt 0 % pro Jahr über der Inflation, vor Kosten und Steuern. Das vorsichtige Szenario liegt 1,5 Prozentpunkte darunter.', 'AP'],
    ['Entnahmesatz 3 %', 'So viel des Vermögens lässt sich nach dieser Annahme pro Jahr dauerhaft entnehmen. Einen Steueraufschlag rechnet die App dazu.', 'AP'],
    ['Steuern vereinfacht', 'Österreich 27,5 % und 25 % auf Sparzinsen, Deutschland 26,375 %. Ohne Kirchensteuer, Freibeträge und Teilfreistellung.', 'AP'],
    ['Ampelgrenzen', 'Zum Beispiel: ein Klumpen ab 10 % des Vermögens gelb, ab 25 % rot. Mehr als 100.000 € bei einer Bank gelb.', 'AP'],
  ];

  const QUELLEN = [
    ['Video „Bevor Du 2027 auch nur einen Cent investierst“ mit Christoph von Ende, Dezember 2026 (Beschreibung und Kapitel)', 'https://www.youtube.com/watch?v=UhE847ZWBRM'],
    ['HUBER VON ENDE: Whitepaper „Das optimale Wertpapierdepot“', 'https://hubervonende.de/ratgeber/das-optimale-wertpapierdepot/'],
    ['HUBER VON ENDE: „Inflation verstehen – und richtig darauf reagieren“', 'https://hubervonende.de/inflation-verstehen-und-richtig-darauf-reagieren/'],
    ['HUBER VON ENDE: Leistungen und Philosophie', 'https://hubervonende.de/leistungen/'],
    ['WKO: Besteuerung von Kapitalvermögen (Österreich)', 'https://www.wko.at/steuern/besteuerung-kapitalvermoegen'],
  ];

  const BEISPIEL = {
    land: 'at', alter: 57, haushalt: 'paar', verheiratet: true, kinder: 2, beruf: 'unternehmer', phase: 'erhalt', zweck: 'Mehr Zeit für die Familie, ohne auf den Kontostand zu schauen',
    ab: 62, budget: 5000, rente: 3100, renteAb: 65, cash: 210000, maxBank: 210000, anleihen: 40000, anleihenArt: 'gemischt', weltaktien: 260000, einzelaktien: 95000, topPosition: 60000, gold: 30000, krypto: 0,
    eigenheim: 620000, immobilien: 280000, firma: 350000, vorsorge: 85000, dEigen: 0, dImmo: 120000,
    einkommen: 7400, miete: 500, ausgaben: 5400, gross: 45000, sicher: 'mittel', verlust: 25, crash: 'halten', horizont: '10', kosten: 1.1, depots: 6,
    themen: { uebersicht: 'ok', liquiditaet: 'ok', testament: 'alt', versicherung: 'alt', philanthropie: 'nie', wegzug: 'nie', ziele: 'ok', bildung: 'ok' },
  };

  const api = { POSTEN, SCHRITTE, CLUSTER, THEMEN, GRENZTEXT, RISIKO, METHODE, QUELLEN, BEISPIEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FOC = api;
})(typeof window !== 'undefined' ? window : globalThis);
