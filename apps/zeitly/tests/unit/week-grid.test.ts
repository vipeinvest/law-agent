import { expect, it } from 'vitest';
import { joinPairs, mergeWeek, timesAndWork, weekOf } from '@/domain/week-grid';

const merged = (text: string) => {
  const [headers, ...rows] = text.split('\n').map((l) => l.split(';'));
  const t = mergeWeek(headers, rows);
  return [t.headers.join(';'), ...t.rows.map((r) => r.join(';'))];
};

it('a plan with a column for each day becomes one column with days and times', () => {
  expect(merged('Name;Mo;Di;Mi;Do;Fr;Sa;So;Tel\nAli;10-18;10-18;10-18;10-18;10-18;;;1\nSara;frei;-;17-22;17-22;17-23;17-23;;2\nBen;;;;;;;;3')).toEqual([
    'Name;Arbeitstage Mo bis So;Tel',
    'Ali;Mo-Fr 10-18;1',
    'Sara;Mi-Do 17-22, Fr-Sa 17-23;2',
    'Ben;;3',
  ]);
  // both parts of a day, and dates next to or below the days
  expect(merged('Name;Montag 11.1.;Dienstag, 12.1.;Mittwoch 13.01.2027\n;11.1.;12.1.;13.1.\nPetra;8:00-12:00 / 13:00-17:00;8:00–12:00, 13:00–17:00;07:00 - 15:00 Uhr')).toEqual([
    'Name;Arbeitstage Mo bis So',
    'Petra;Mo-Di 8:00-12:00 und 13:00-17:00, Mi 07:00-15:00',
  ]);
  expect(merged('Name;Mo;Di;Mi;Do;Fr\nEva;8;8;8;8;6,5\nTom;;4h;;4 Std;')).toEqual(['Name;Arbeitstage Mo bis So', 'Eva;Mo-Do je 8 h, Fr 6,5 h', 'Tom;Di 4 h, Do 4 h']);
  expect(merged('Name;Mo;Di;Mi;Do;Fr\nEva;x;x;;;x\nTom;;X;X;;')).toEqual(['Name;Arbeitstage Mo bis So', 'Eva;Mo-Di, Fr', 'Tom;Di-Mi']);
});
it('what it does not understand stays readable, for somebody to put right', () => {
  expect(merged('Name;Mo;Di;Mi;Do\nAli;10-18;Urlaub;10-18;x\nEva;8-12;8-12;8-12;8-12')).toEqual(['Name;Arbeitstage Mo bis So', 'Ali;Mo 10-18, Di Urlaub, Mi 10-18, Do x', 'Eva;Mo-Do 8-12']);
});
it('F is free next to times, but a duty where the others have letters too', () => {
  expect(merged('Name;Mo;Di;Mi;Do\nAli;7-15;F;f;7-15\nEva;U;7-15;7-15;F')).toEqual(['Name;Arbeitstage Mo bis So', 'Ali;Mo 7-15, Do 7-15', 'Eva;Mo Urlaub, Di-Mi 7-15']);
  expect(merged('Name;Mo;Di;Mi;Do\nAli;7-15;F;7-15;7-15\nEva;S;7-15;7-15;7-15')).toEqual(['Name;Arbeitstage Mo bis So', 'Ali;Mo 7-15, Di F, Mi-Do 7-15', 'Eva;Mo S, Di-Do 7-15']);
});
it('leaves other tables alone', () => {
  for (const text of [
    'Name;Mo;Di\nAli;10-18;10-18',
    'Name;Mo;Di;Mi;Do\nAli;F;F;S;N\nEva;S;S;;F',
    'Name;Mo;Di;Mi;Mo;Di;Mi\nAli;8-12;8-12;8-12;9-13;9-13;9-13',
    'Name;Std;Arbeitstage\nAli;40;Mo-Fr',
  ])
    expect(merged(text)).toEqual(text.split('\n'));
});
it('finds the week a plan is for', () => {
  const week = (...lines: string[]) => weekOf(lines.map((l) => l.split(';')), '2027-01-02');
  expect(week('Name;Mo 11.1.;Di 12.1.;Mi 13.1.')).toBe('2027-01-11');
  expect(week('Plan;;;', 'Name;Mittwoch, 13.01.2027;Donnerstag, 14.01.2027;Freitag')).toBe('2027-01-11');
  expect(week('Name;Mo;Di;Mi', ';11.1.;12.1.;13.1.')).toBe('2027-01-11');
  expect(week(';11.1.27;12.1.27;13.1.27', 'Name;Mo;Di;Mi')).toBe('2027-01-11');
  // the last week of the year before, and days that do not fit the dates
  expect(week('Name;Mo 28.12.;Di 29.12.;Mi 30.12.')).toBe('2026-12-28');
  expect(week('Name;Mo 12.1.;Di 13.1.;Mi 14.1.')).toBeNull();
  expect(week('Dienstplan KW 2;;;', 'Name;Mo;Di;Mi')).toBe('2027-01-11');
  expect(week('Name;Mo;Di;Mi')).toBeNull();
  expect(week('Name;Geburtstag;Eintritt', 'Ali;11.1.1980;1.3.2020')).toBeNull();
});

const one = (row: string, ...others: string[]) => merged(['Name;Mo;Di;Mi;Do;Fr', row, ...others].join('\n'))[1].split(';').slice(1).join(';');
it('school days of an apprentice stand behind the days of work', () => {
  for (const school of ['BS', 'Berufsschule', 'Schule']) expect(one(`Lena;${school};8-16;8-16;8-16;8-16`)).toBe('Di-Fr 8-16, Berufsschule Mo');
  expect(one('Lena;8-16;8-16;BS;8-16;8-16')).toBe('Mo-Di 8-16, Do-Fr 8-16, Berufsschule Mi');
  expect(one('Lena;BS;BS;8-12;Urlaub;frei')).toBe('Mi 8-12, Do Urlaub, Berufsschule Mo-Di');
});
it('keeps both parts of a day together next to a day off, and long remarks short', () => {
  expect(one('Anna;8-12, 13-17;8-12, 13-17;Urlaub;8-12, 13-17;8-12')).toBe('Mo-Di 8-12 und 13-17, Mi Urlaub, Do 8-12 und 13-17, Fr 8-12');
  expect(one('Anna;8-12;8-12;Inventur, mit Bert;8-12;8-12')).toBe('Mo-Di 8-12, Mi Inventur mit Bert, Do-Fr 8-12');
  expect(one(`Anna;${Array(5).fill('bitte Schlüssel holen '.repeat(6)).join(';')}`, 'Bert;8-12;8-12;8-12;8-12;8-12', 'Cem;8-12;8-12;8-12;8-12;8-12').length).toBeLessThan(120);
});
it('numbers are hours of the day, unless they only count who is there', () => {
  expect(one('Karl;12;12;12;;')).toBe('Mo-Mi je 12 h');
  expect(one('Karl;8;8;0;8;8')).toBe('Mo-Di je 8 h, Do-Fr je 8 h');
  expect(one('Karl;1;1;;1;1', 'Eva;;1;1;1;')).toBe('Mo-Di, Do-Fr');
  expect(merged('Name;Mo;Di;Mi;Do;Fr\nKarl;1;1;2;2;3')).toEqual(['Name;Mo;Di;Mi;Do;Fr', 'Karl;1;1;2;2;3']);
  expect(one('Karl;x;x;F;x;x')).toBe('Mo-Di, Do-Fr');
  expect(one('Karl;0800-1600;0800-1600;;;')).toBe('Mo-Di 08:00-16:00');
});
it('three shifts on the face of a clock', () => {
  expect(merged('Name;Mo;Di;Mi\nA;6-2;6-2;6-2\nB;2-10;2-10;2-10\nC;10-6;10-6;10-6')).toEqual(['Name;Arbeitstage Mo bis So', 'A;Mo-Mi 6-14', 'B;Mo-Mi 14-22', 'C;Mo-Mi 22-6']);
  expect(merged('Name;Mo;Di;Mi\nB;2-10;2-10;2-10')[1]).toBe('B;Mo-Mi 2-10');
});
it('somebody who is free all week stays somebody', () => {
  expect(merged('Name;Mo;Di;Mi\nAnna;8-12;8-12;8-12\nBen;frei;frei;frei\nKüche;;;')).toEqual(['Name;Arbeitstage Mo bis So', 'Anna;Mo-Mi 8-12', 'Ben;frei', 'Küche;']);
});
it('hours with a dot are no dates, and dates of Excel are', () => {
  const week = (...lines: string[]) => weekOf(lines.map((l) => l.split(';')), '2027-01-02');
  expect(merged('Name;Mo;Di;Mi\nEva;8.5;8.5;8.5')[1]).toBe('Eva;Mo-Mi je 8.5 h');
  expect(week('Name;Mo 18.1.;Di 19.1.;Mi 20.1.', 'Anna;8.00-12.00;8.00-12.00;')).toBe('2027-01-18');
  expect(week('KW 5', 'Name;Mo;Di;Mi', 'Anna;8.30-12;;')).toBe('2027-02-01');
  expect(week('Name;Mo;Di;Mi', ';2027-01-18;2027-01-19;2027-01-20')).toBe('2027-01-18');
  expect(merged('Name;Mo;Di;Mi\n;2027-01-18;2027-01-19;2027-01-20\nAnna;8-12;8-12;8-12')).toEqual(['Name;Arbeitstage Mo bis So', 'Anna;Mo-Mi 8-12']);
  // the days themselves as dates
  expect(week('Name;2027-01-18;2027-01-19;2027-01-20')).toBe('2027-01-18');
  expect(merged('Name;2027-01-18;2027-01-19;2027-01-20\nAnna;8-12;8-12;8-12')[1]).toBe('Anna;Mo-Mi 8-12');
});
it('the headings may stand in the line with the dates', () => {
  expect(merged(';;Mo;Di;Mi\nName;Std;11.1.;12.1.;13.1.\nAnna;12;8-12;8-12;8-12')).toEqual(['Name;Std;Arbeitstage Mo bis So', 'Anna;12;Mo-Mi 8-12']);
});
it('takes no time for a cell full of spaces', () => {
  const from = performance.now();
  merged(`Name;Mo;Di;Mi\nEva;8-12;8-12;8-12\nAnna;8${' '.repeat(200_000)}x;;`);
  expect(performance.now() - from).toBeLessThan(500);
});
it('two columns for each day, from and to, become one', () => {
  const joined = (text: string) => joinPairs(text.split('\n').map((l) => l.split(';'))).map((r) => r.join(';'));
  expect(joined('Dienstplan KW 5\nName;Mo;;Di;;Mi;;Summe\n;von;bis;von;bis;von;bis;\nAnna;8:00;16:00;Urlaub;;8:00;12:00;12\nBert;;;14;22;;;8')).toEqual(['Dienstplan KW 5', 'Name;Mo;Di;Mi;Summe', 'Anna;8:00-16:00;Urlaub;8:00-12:00;12', 'Bert;;14-22;;8']);
  // merged headings come with both columns, the dates below them, and a column for the break
  expect(joined('Name;Mo;Mo;Mo;Di;Di;Di;Mi;Mi;Mi\n;1.2.;1.2.;1.2.;2.2.;2.2.;2.2.;3.2.;3.2.;3.2.\nName;Beginn;Ende;Pause;Beginn;Ende;Pause;Beginn;Ende;Pause\nAnna;08:00;16:30;0:30;U;U;;;;')).toEqual(['Name;Mo;Di;Mi', ';1.2.;2.2.;3.2.', 'Anna;08:00-16:30;U;']);
  // both parts of a day
  expect(joined('Name;Mo;;;;Di;;;;Mi;;;\n;von;bis;von;bis;von;bis;von;bis;von;bis;von;bis\nAnna;8;12;13;17;8;12;;;;;;')).toEqual(['Name;Mo;Di;Mi', 'Anna;8-12 und 13-17;8-12;']);
  // the words in the headings themselves
  expect(joined('Name;Mo von;Mo bis;Di von;Di bis;Mi von;Mi bis\nAnna;8;12;8;12;;')).toEqual(['Name;Mo;Di;Mi', 'Anna;8-12;8-12;']);
  // a day without its end is no day of eight hours
  expect(joined('Name;Mo von;Mo bis;Di von;Di bis;Mi von;Mi bis\nAnna;8;;;12;8;12')).toEqual(['Name;Mo;Di;Mi', 'Anna;8-?;?-12;8-12']);
  for (const text of ['Name;Mo;Di;Mi\nAnna;8-12;8-12;', 'Name;Vertrag von;Vertrag bis\nAnna;1.1.2026;31.12.2027', 'Name;Mo;;Di;;Mi;\nAnna;8;;8;;8;']) expect(joined(text)).toEqual(text.split('\n'));
});

it('the day a place is closed is a day off', () => {
  const head = ['Name', 'Mo', 'Di', 'Mi', 'Do', 'Fr'];
  for (const closed of ['RUHETAG', 'Ruhetag', 'geschlossen', 'RT', 'zu'])
    expect(mergeWeek(head, [['Giulia', closed, '16-23', '16-23', '16-23', '17-24']]).rows[0], closed).toEqual(['Giulia', 'Di-Do 16-23, Fr 17-24']);
});

it('a word next to times is the work, unless it says that somebody is away, unsure, or a number of something', () => {
  const none = `Zahnarzt 8-10;Sonderurlaub 8-12;Betriebsurlaub 8-16;dienstfrei 8-12;Staplerkurs 8-16;Deutschkurs 17-19;Fahrschule 8-12;Nachtbereitschaft 22-6;Telefonbereitschaft 17-20;Mittagspause 12-13;Abwesend 8-12;abw. 8-12;kein Dienst 6-14;entfällt 6-14;gesperrt 8-16;ev. 6-14;event. 6-14;bei Bedarf 6-14;falls nötig 6-14;auf Abruf 8-16;Standby 8-16;kann 8-12;verfügbar 8-12;Papamonat 8-16;Termin 8-10;Amt 9-11;Physio 8-9;Fortbildung 8-16;Pflegefreistellung 8-16;ab 6-14;Zimmer 1-12;Etage 1-2;Klasse 1-4;Mathe 1-3;Büro 1-5;Tisch 5-12`;
  for (const c of none.split(';')) expect(timesAndWork(c), c).toBeNull();
  const work: Array<[string, string, string]> = [['Ab-Hof-Verkauf 9-17', '9-17', 'Ab-Hof-Verkauf'], ['Ab Hof Verkauf 9-17', '9-17', 'Ab Hof Verkauf'], ['Pflege 7-15', '7-15', 'Pflege'], ['Schule Reinigung 7-11', '7-11', 'Schule Reinigung'], ['Kursraum 8-12', '8-12', 'Kursraum'], ['Lese+Presse 6-14', '6-14', 'Lese+Presse'], ['Haus 3 7-16', '7-16', 'Haus 3'], ['Kassa 1 8-12', '8-12', 'Kassa 1'], ['Traktor 6-14.', '6-14', 'Traktor'], ['Traktor von 6-14', '6-14', 'Traktor'], ['Backstube 3-11', '3-11', 'Backstube'], ['Zimmer 8-14', '8-14', 'Zimmer'], ['Freibad 9-17', '9-17', 'Freibad']];
  for (const [c, times, what] of work) expect(timesAndWork(c), c).toEqual({ times, work: what });
});
