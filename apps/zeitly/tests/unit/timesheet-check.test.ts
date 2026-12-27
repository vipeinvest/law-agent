import { describe, expect, it } from 'vitest';
import { readTimesheet } from '@/domain/read-timesheet';
import { checkTimesheet } from '@/domain/timesheet-check';

const TODAY = '2026-12-10';
const read = (text: string, month?: string) => readTimesheet(text, TODAY, month);
const short = (text: string, month?: string) => read(text, month).shifts.map((s) => `${s.person && `${s.person} `}${s.date.slice(5)} ${s.start}-${s.end} ${s.breakMinutes}`);

describe('reading a timesheet as people have it', () => {
  it('takes tables copied from a spreadsheet', () => {
    expect(short('Datum\tTag\tBeginn\tEnde\tPause\tStunden\n02.11.2026\tMo\t07:00\t16:00\t00:30\t8,5\n03.11.2026\tDi\t7:00\t15:30\t30\t8\n07.11.2026\tSa\t\t\t\t\nSumme\t\t\t\t1:00\t16,5')).toEqual(['11-02 07:00-16:00 30', '11-03 07:00-15:30 30']);
    // morning and afternoon, only the number of the day, the month in the title
    expect(short('Stundenaufzeichnung November 2026\nName: Anna Huber\n\t\tVormittag\t\tNachmittag\n\t\tvon\tbis\tvon\tbis\tSumme\n1\tSo\n2\tMo\t7:00\t12:00\t12:30\t16:00\t8,5\n3\tDi\t7\t12\t13\t16,5\t8,5')).toEqual(['Anna Huber 11-02 07:00-12:00 0', 'Anna Huber 11-02 12:30-16:00 0', 'Anna Huber 11-03 07:00-12:00 0', 'Anna Huber 11-03 13:00-16:30 0']);
    // the break as from and to, and several people in one table
    expect(short('Mitarbeiter;Datum;Kommen;Pause von;Pause bis;Gehen\nAnna Huber;2.11.26;8:00;12:00;12:45;17:00\nPaul Klein;2.11.26;22:00;;;6:00')).toEqual(['Anna Huber 11-02 08:00-17:00 45', 'Paul Klein 11-02 22:00-06:00 null']);
    // the sum tells how long the break was
    expect(short('Datum;Von;Bis;Stunden\n2.11.2026;7:00;16:00;8,5\n3.11.2026;7:00;16:00;9:00')).toEqual(['11-02 07:00-16:00 30', '11-03 07:00-16:00 0']);
  });

  it('takes lines typed by hand', () => {
    expect(short('Mo 2.11. 7:00-16:00 Pause 30 min\nDi, 3.11., 7.00 - 16.00, 45\nMi 4.11. 7-15:30 Uhr\nDo 5. Nov 7 bis 16 Uhr, 30 min Baustelle Wels\nFr 6.11. 7:00 12:00 12:30 16:00\nSa 7.11. frei')).toEqual(['11-02 07:00-16:00 30', '11-03 07:00-16:00 45', '11-04 07:00-15:30 null', '11-05 07:00-16:00 30', '11-06 07:00-12:00 null', '11-06 12:30-16:00 null']);
    expect(short('2026-11-02 07:00 16:00 0:30 8:30\n2026-11-03 07:00 16:00 12:00 12:30\n2026-11-04 07:00 16:00 0,5')).toEqual(['11-02 07:00-16:00 30', '11-03 07:00-16:00 30', '11-04 07:00-16:00 30']);
    expect(short('Jan Huber\n28.12. 7:00-15:00')).toEqual(['Jan Huber 12-28 07:00-15:00 null']);
  });

  it('gives a date without a year the last one that fits', () => {
    expect(readTimesheet('28.12. 7:00-15:00', '2027-01-04').shifts[0].date).toBe('2026-12-28');
    expect(readTimesheet('Dezember\n28\t7:00\t15:00', '2027-01-04').shifts[0].date).toBe('2026-12-28');
  });

  it('asks for the month and says what it could not read', () => {
    const bare = 'Tag\tVon\tBis\n2\t7:00\t15:00';
    expect(read(bare)).toMatchObject({ shifts: [], needsMonth: true });
    expect(read(bare, '2026-11')).toMatchObject({ needsMonth: false, shifts: [{ date: '2026-11-02' }] });
    const odd = read('Datum;Von;Bis;Pause;Stunden\n2.11.2026;7:00;;;\n3.11.2026;;;;8,5\n31.11.2026;7:00;15:00;;\n4.11.2026;Urlaub;;;8\n5.11.2026;7:00;9:00;2:00;\n6.11.2026;;;;0');
    expect(odd.shifts).toEqual([]);
    expect(odd.unread.map((u) => u.why)).toEqual(['Beginn oder Ende fehlt', 'nur Stunden, keine Uhrzeiten', 'Datum nicht erkannt', 'Pause so lang wie die Arbeitszeit']);
    expect(read('Liebe Grüße aus Wels')).toEqual({ shifts: [], absent: [], unread: [], needsMonth: false, mixed: false, maybe: [] });
  });
});

describe('lists as they really are', () => {
  const H = 'Datum\tBeginn\tEnde\tPause\n';
  const why = (text: string) => read(text).unread.map((u) => u.why);
  const cases: Array<[string, string, string[]]> = [
    ['the week in front of the date', `KW\t${H}KW 45\t02.11.2026\t07:00\t20:30\t30\n\t03.11.2026\t07:00\t16:00\t30\nSumme KW 45\t\t\t\t21:30`, ['11-02 07:00-20:30 30', '11-03 07:00-16:00 30']],
    ['times without a colon or with a word', `${H}2.11.2026\t0700\t2130\t30\n3.11.2026\tab 7:00\tbis 22:00\t30`, ['11-02 07:00-21:30 30', '11-03 07:00-22:00 30']],
    ['ditto marks and a lonely quote', `Datum\tBeginn\tEnde\tPause\tOrt\n2.11.2026\t7:00\t16:00\t30\t"Wels\n3.11.2026\t7:00\t23:00\t30\t"\n4.11.2026\t7:00\t16:00\t30\t"`, ['11-02 07:00-16:00 30', '11-03 07:00-23:00 30', '11-04 07:00-16:00 30']],
    ['zeros on free days', `${H}7.11.2026\t0:00\t0:00\t0:00\n9.11.2026\t7:00\t12:00\t`, ['11-09 07:00-12:00 null']],
    ['a comma before the minutes', `${H}2.11.2026\t7,30\t16,30\t0,30\n3.11.2026\t7,5\t16,75\t0,5`, ['11-02 07:30-16:30 30', '11-03 07:30-16:45 30']],
    ['the month as a word, with its year', `${H}Montag, 3. November 2025\t7:00\t16:00\t30\n04. Nov 25\t7:00\t16:00\t30\n05-Nov-25\t7:00\t16:00\t30\n06.Nov\t7:00\t16:00\t30`, ['11-03 07:00-16:00 30', '11-04 07:00-16:00 30', '11-05 07:00-16:00 30', '11-06 07:00-16:00 30']],
    ['a house number and columns of hours', 'Mo 2.11. 7:00-16:00 Hauptstraße 45\nDi 3.11.\t07:00\t16:00\t9:00\t8:00\t1:00', ['11-02 07:00-16:00 null', '11-03 07:00-16:00 0']],
    ['two columns of breaks', 'Datum\tBeginn\tEnde\tJause\tMittag\n2.11.2026\t7:00\t16:00\t15\t30\n3.11.2026\t7:00\t16:00\t30\t0', ['11-02 07:00-16:00 45', '11-03 07:00-16:00 30']],
    ['breaks in every way', `${H}2.11.2026\t7\t16\t12-12:30\n3.11.2026\t7\t16\t2x15\n4.11.2026\t7\t16\t1/2 h\n5.11.2026\t7\t16\t15+15\n6.11.2026\t7\t16\thalbe Stunde\n9.11.2026\t7\t16\t0,0208333\n10.11.2026\t7\t16\tkeine`, ['02 07:00-16:00 30', '03 07:00-16:00 30', '04 07:00-16:00 30', '05 07:00-16:00 30', '06 07:00-16:00 30', '09 07:00-16:00 30', '10 07:00-16:00 0'].map((x) => `11-${x}`)],
    ['breaks behind the times', '2.11. 7:00-16:00 (12:00-12:30 Pause)\n3.11. 7-16 Uhr Mittag 12-12:30\n4.11. 7:00-16:00 1h Pause\n5.11. 7-16 12-12:45', ['11-02 07:00-16:00 30', '11-03 07:00-16:00 30', '11-04 07:00-16:00 60', '11-05 07:00-16:00 45']],
    ['a time clock with date and time in one cell', 'Mitarbeiter\tBeginn\tEnde\tPause\nAnna\t02.11.2026 07:00\t02.11.2026 16:00\t30\nAnna\t2026-11-03 22:00:00\t2026-11-04 06:00:00\t30', ['Anna 11-02 07:00-16:00 30', 'Anna 11-03 22:00-06:00 30']],
    ['AM and PM', `${H}2.11.2026\t7:00 AM\t4:00 PM\t30\n3.11.2026\t12:00 PM\t12:30 AM\t30`, ['11-02 07:00-16:00 30', '11-03 12:00-00:30 30']],
    ['month and day the other way round', `${H}11/2/2026\t7:00\t16:00\t30\n11/16/2026\t7:00\t16:00\t30`, ['11-02 07:00-16:00 30', '11-16 07:00-16:00 30']],
    ['a break under two headings', 'Datum\tBeginn\tEnde\tPause von\tbis\n2.11.2026\t7:00\t16:00\t12:00\t12:30\n\nDatum\tBeginn\tMittag von\tMittag bis\tEnde\n3.11.2026\t7:00\t12:00\t13:00\t16:00', ['11-02 07:00-16:00 30', '11-03 07:00-16:00 60']],
    ['the plan beside the times', 'Datum\tPlan von\tPlan bis\tIst von\tIst bis\n2.11.2026\t7:00\t15:00\t7:00\t13:00', ['11-02 07:00-13:00 null']],
    ['numbered lines and a period above', 'Zeitraum: 1.11.2026 bis 30.11.2026\n1\t02.11.2026\t7:00\t13:00\n2\t03.11.2026\t7:00\t13:00', ['11-02 07:00-13:00 null', '11-03 07:00-13:00 null']],
    ['a first name that is a month', 'Name: August Huber, November 2026\nTag\tVon\tBis\n2\t7:00\t13:00', ['August Huber 11-02 07:00-13:00 null']],
  ];
  it.each(cases)('%s', (_, text, wanted) => expect(short(text)).toEqual(wanted));

  const people: Array<[string, string, string[]]> = [
    ['a name above each part', `Anna Huber\n${H}2.11.2026\t7:00\t16:00\t30\nPaul Klein\n${H}2.11.2026\t8:00\t17:00\t30`, ['Anna Huber', 'Paul Klein']],
    ['names nobody has in a list, above each part', `Xhevat Q.\n${H}2.11.2026\t7:00\t16:00\t30\nZdravka P.\n${H}2.11.2026\t8:00\t17:00\t30`, ['Xhevat Q.', 'Zdravka P.']],
    ['first name and family name', `Vorname\tNachname\t${H}Anna\tHuber\t2.11.2026\t7:00\t16:00\t30\nPaul\tHuber\t2.11.2026\t8:00\t17:00\t30`, ['Anna Huber', 'Paul Huber']],
    ['the name only in its first line', `MA\t${H}Anna\t2.11.2026\t7:00\t16:00\t30\n\t3.11.2026\t7:00\t16:00\t30\nPaul\t2.11.2026\t8:00\t17:00\t30\n\t3.11.2026\t8:00\t17:00\t30`, ['Anna', 'Anna', 'Paul', 'Paul']],
    ['both times in one column', 'Mitarbeiter\tDatum\tArbeitszeit von-bis\tPause\nAnna\t2.11.2026\t7:00-16:00\t30\nPaul\t2.11.2026\t8:00 - 17:00\t30', ['Anna', 'Paul']],
    ['no headings', 'Anna\t02.11.2026\t7:00\t16:00\t30\nPaul\t02.11.2026\t8:00\t17:00\t30', ['Anna', 'Paul']],
    ['side by side', 'Datum\tAnna von\tAnna bis\tPaul von\tPaul bis\n2.11.2026\t7:00\t12:00\t8:00\t12:00', ['Anna', 'Paul']],
    ['side by side, the names above', '\tAnna\t\tPaul\t\nDatum\tvon\tbis\tvon\tbis\n2.11.2026\t7:00\t12:00\t8:00\t12:00', ['Anna', 'Paul']],
    ['the days as headings', '\t2.11.2026\t3.11.2026\t4.11.2026\nAnna\t7:00-12:00\tfrei\t7:00-12:00\nPaul\t8:00-12:00\t8:00-12:00\t', ['Anna', 'Anna', 'Paul', 'Paul']],
    ['messages', '[02.11.26, 17:05:33] Anna: 7:00-16:00, 30 min Pause\n02.11.26, 18:10 - Paul: Mo 2.11. 8-17 Uhr', ['Anna', 'Paul']],
    ['said by somebody', 'Anna: Mo 2.11. 7:00-16:00\nPaul: Mo 2.11. 8:00-17:00', ['Anna', 'Paul']],
    ['two months of one person', `Oktober 2026\n${H}1.10.2026\t7:00\t16:00\t30\nNovember 2026\n${H}2.11.2026\t7:00\t16:00\t30`, ['', '']],
  ];
  it.each(people)('whose times: %s', (_, text, wanted) => {
    const r = read(text);
    expect(r.shifts.map((s) => s.person)).toEqual(wanted);
    expect(r).toMatchObject({ unread: [], mixed: false });
  });

  const W = '2.11.2026\t7:00\t13:00\t30\n3.11.2026\t7:00\t13:00\t30\n';
  const X = '2.11.2026\t14:00\t20:00\t30\n3.11.2026\t14:00\t20:00\t30\n';
  const Y = '9.11.2026\t7:00\t13:00\t30\n10.11.2026\t7:00\t13:00\t30\n';
  /** Whose the lines are, each name once in a row. */
  const whose = (text: string) => read(text).shifts.map((s) => s.person).filter((p, i, all) => p !== all[i - 1]);
  const owners: Array<[string, string, string[]]> = [
    ['the headings again for the next week', `Name: Anna Huber\n${H}${W}${H}${Y}`, ['Anna Huber']],
    ['a company with a first name in it', `Tischlerei Karl Holzer\n${H}${W}`, ['']],
    ['the company below the person', `Lena Berger\nTischlerei Karl Holzer\n${H}${W}`, ['Lena Berger']],
    ['the boss below the person', `Name: Lena Berger\nVorgesetzter: Karl Holzer\n${H}${W}`, ['Lena Berger']],
    ['the employer', `Dienstnehmer: Lena Berger\nDienstgeber: Karl Holzer\n${H}${W}`, ['Lena Berger']],
    ['a signature between two months', `Name: Lena Berger\n${H}${W}Unterschrift Dienstgeber: Maria Holzer\nMaria Holzer\nDezember 2026\n${H}1.12.2026\t7:00\t13:00\t30`, ['Lena Berger']],
    ['a remark between the days', `Name: Lena Berger\n${H}2.11.2026\t7:00\t13:00\t30\nAnna Geburtstag\n3.11.2026\t7:00\t13:00\t30`, ['Lena Berger']],
    ['customers behind the times', '02.11.2026\t7:00\t20:00\t30\tPeter Maier\n03.11.2026\t6:00\t15:00\t30\tFranz Gruber', ['']],
    ['a place in front of the date', 'Büro\t02.11.2026\t7:00\t13:00\nLager\t03.11.2026\t7:00\t13:00', ['']],
    ['customers in a column', 'Datum\tArbeitszeit\tPause\tKunde\n2.11.2026\t7:00-13:00\t30\tPeter Maier\n3.11.2026\t7:00-13:00\t30\tFranz Gruber', ['']],
    ['side by side with somebody unknown', '\tAnna\t\tPaul\t\tLehrling\t\nDatum\tvon\tbis\tvon\tbis\tvon\tbis\n2.11.2026\t7:00\t12:00\t8:00\t12:00\t6:00\t20:00', ['Anna', 'Paul', 'Lehrling']],
    ['morning and afternoon side by side', '\tVormittag\t\tNachmittag\t\nDatum\tvon\tbis\tvon\tbis\n2.11.2026\t7:00\t12:00\t13:00\t16:00', ['']],
    ['senders of every kind', '02.11.26, 13:05 - Anna Huber: 7:00-13:00\n02.11.26, 20:05 - +43 664 1234567: 14:00-20:00\n02.11.26, 20:06 - Paul 🔨: 14:00-20:00\n02.11.26, 20:07 - Max (Lehrling): 14:00-20:00', ['Anna Huber', '+43 664 1234567', 'Paul 🔨', 'Max (Lehrling)']],
    ['one person in several spellings', 'Name\tDatum\tVon\tBis\nHuber, Anna\t2.11.2026\t7:00\t12:00\nAnna Huber\t3.11.2026\t7:00\t12:00\nHuber Anna\t4.11.2026\t7:00\t12:00\nanna huber\t5.11.2026\t7:00\t12:00', ['Anna Huber']],
    ['building sites as titles', `Baustelle Wels\n${H}${W}Baustelle Linz\n${H}${Y}`, ['']],
    ['weeks as titles', `Erste Woche\n${H}${W}Zweite Woche\n${H}${Y}`, ['']],
    ['blocks without headings', `Anna Huber\n${W}Xhevdet Krasniqi\n${X}`, ['Anna Huber', 'Xhevdet Krasniqi']],
    ['blocks with family names', `Huber\n${W}Maier\n${X}`, ['Huber', 'Maier']],
    ['blocks with Frau and Herr', `Fr. Huber\n${H}${W}Hr. Maier\n${H}${X}`, ['Fr. Huber', 'Hr. Maier']],
    ['two people, two weeks each', `Xhevdet Krasniqi\n${H}${W}${H}${Y}Zdravka Petrova\n${H}${X}`, ['Xhevdet Krasniqi', 'Zdravka Petrova']],
    ['more behind the name', `Name: Lena Berger    Personalnr: 17\n${H}${W}`, ['Lena Berger']],
    ['the name in two cells', `Name:\tBerger\tVorname:\tLena\n${H}${W}`, ['Lena Berger']],
    ['the name in two lines', `Nachname: Berger\nVorname: Lena\n${H}${W}`, ['Lena Berger']],
    ['days as headings, first and family name', 'Vorname\tNachname\t2.11.2026\t3.11.2026\nAnna\tHuber\t7:00-12:00\t7:00-12:00\n\t\t13:00-16:00\t', ['Anna Huber']],
    ['numbers of the days as headings', 'November 2026\n\t2\t3\t4\nAnna\t7:00-12:00\t\t7:00-12:00', ['Anna']],
  ];
  it.each(owners)('who it is: %s', (_, text, wanted) => {
    expect(whose(text)).toEqual(wanted);
    expect(read(text).mixed).toBe(false);
  });

  const ONE = '2.11.2026\t14:00\t23:00\t30\n';
  const TWO = '3.11.2026\t6:00\t14:00\t30\n';
  const block = (a: string, b: string) => `${a}\n${H}${ONE}${b}\n${H}${TWO}`;
  const known: Array<[string, string, string[]]> = [
    ['a label that says of whom', block('Name des Dienstnehmers: Anna Huber', 'Name der Mitarbeiterin: Eva Klein'), ['Anna Huber', 'Eva Klein']],
    ['a day of the week as family name', block('Lena Berger', 'Klaus Freitag'), ['Lena Berger', 'Klaus Freitag']],
    ['other words as family name', block('Peter Früh', 'Eva Lager'), ['Peter Früh', 'Eva Lager']],
    ['a name with "von"', block('Maria von Trapp', 'Franz Kundegraber'), ['Maria von Trapp', 'Franz Kundegraber']],
    ['more behind a label', block('Name: Lena Berger November 2026', 'Name: Paul Klein (Lehrling)'), ['Lena Berger', 'Paul Klein']],
    ['names like other words behind a label', block('Name: von Trapp Maria', 'Name: Freitag'), ['von Trapp Maria', 'Freitag']],
    ['a number before the name', block('Mitarbeiter: 17 Lena Berger', 'Mitarbeiter: 18 Paul Klein'), ['Lena Berger', 'Paul Klein']],
    ['only numbers', block('Mitarbeiter 1', 'Mitarbeiter 2'), ['Mitarbeiter 1', 'Mitarbeiter 2']],
    ['the family name with its own label', block('Familienname: Berger\nVorname: Lena', 'Familienname: Klein\nVorname: Lena'), ['Lena Berger', 'Lena Klein']],
    ['more behind a name', block('1. Lena Berger 38,5 Std', '2. Paul Klein / Service'), ['Lena Berger', 'Paul Klein']],
    ['brackets, without headings', 'Lena Berger\n02.11.2026 7:00-16:00\nAnna Huber (Lehrling)\n02.11.2026 14:00-22:00', ['Lena Berger', 'Anna Huber']],
    ['halves of a day beside each other', 'Datum\tBeginn VM\tEnde VM\tBeginn NM\tEnde NM\n02.11.2026\t6:00\t12:00\t12:30\t19:30', ['']],
    ['side by side, one with a day as name', 'Datum\tKlaus Freitag von\tKlaus Freitag bis\tAnna Huber von\tAnna Huber bis\n02.11.2026\t6:00\t12:00\t12:30\t19:30', ['Klaus Freitag', 'Anna Huber']],
    ['days as headings with a department', 'Name\tAbteilung\t02.11.2026\t03.11.2026\t04.11.2026\nAnna Huber\tKüche\t7-16\t\t\n2 Paul\t\t\t18-23\t\n(offen)\t\t\t\t6-12', ['Anna Huber', 'Paul', '(offen)']],
    ['one line with a name', 'Mo 2.11. 7:00-16:00\nAnna 3.11. 7-13 Uhr\nMi 4.11. 7:00-16:00', ['', 'Anna', '']],
    ['the date above the names', '2.11.2026\nAnna 7-15\nPaul 8-16\n3.11.2026\nAnna 7-15', ['Anna', 'Paul', 'Anna']],
    ['a company above two months', `Holzbau Huber\n${H}2.11.2026\t7:00\t16:00\t30\nDezember 2026\n${H}1.12.2026\t7:00\t16:00\t30`, ['']],
    ['a name said once for several lines', 'Anna: Mo 2.11. 7:00-16:00\nDi 3.11. 7:00-16:00\nPaul: Mo 2.11. 8:00-17:00', ['Anna', 'Paul']],
  ];
  it.each(known)('who it is: %s', (_, text, wanted) => {
    expect(whose(text)).toEqual(wanted);
    expect(read(text)).toMatchObject({ mixed: false, maybe: [], unread: [] });
  });

  const unsure: Array<[string, string, string[], string[]]> = [
    ['names nobody has in a list', block('Kovács Zsófia', 'Xhevdet Krasniqi'), ['Kovács Zsófia', 'Xhevdet Krasniqi'], ['Kovács Zsófia', 'Xhevdet Krasniqi']],
    ['a known name and another', block('Lena Berger', 'Krasniqi'), ['Krasniqi'], ['Lena Berger', 'Krasniqi']],
    ['Frau and Herr', block('Fr. Berger', 'Hr. Klein'), ['Fr. Berger', 'Hr. Klein'], ['Fr. Berger', 'Hr. Klein']],
    ['written small', block('anna huber', 'paul klein'), ['anna huber', 'paul klein'], ['anna huber', 'paul klein']],
    ['a label and a title', block('Name: Lena Berger', 'Paul Klein'), ['Paul Klein'], ['Lena Berger', 'Paul Klein']],
    ['a title and a label', block('Lena Berger', 'Name: Paul Klein'), ['Lena Berger'], ['Lena Berger', 'Paul Klein']],
    ['without headings', `Anna Huber\n${W}Xhevdet Krasniqi\n${Y}`, ['Xhevdet Krasniqi'], ['Anna Huber', 'Xhevdet Krasniqi']],
    ['family names side by side', '\tHuber\t\tMaier\t\nDatum\tvon\tbis\tvon\tbis\n2.11.2026\t7:00\t12:00\t8:00\t12:00', ['Huber', 'Maier'], ['Huber', 'Maier']],
    ['behind the date', '02.11.2026\tKrasniqi\t7:00\t13:00\n02.11.2026\tKovács\t13:00\t19:00', ['Krasniqi', 'Kovács'], ['Krasniqi', 'Kovács']],
    ['known names behind the date', '02.11.2026\tPeter Maier\t7:00\t13:00\n03.11.2026\tFranz Gruber\t6:00\t12:00', ['Peter Maier', 'Franz Gruber'], ['Peter Maier', 'Franz Gruber']],
    ['family names in front of the date', 'Huber\t02.11.2026\t14:00\t23:00\nMaier\t03.11.2026\t6:00\t12:00', ['Huber', 'Maier'], ['Huber', 'Maier']],
  ];
  it.each(unsure)('asks whether these are people: %s', (_, text, maybe, people) => {
    expect(read(text).maybe).toEqual(maybe);
    const yes = readTimesheet(text, TODAY, null, true);
    expect(yes.shifts.map((s) => s.person).filter((p, i, all) => p !== all[i - 1])).toEqual(people);
    expect(yes).toMatchObject({ maybe: [], mixed: false, unread: [] });
    const no = readTimesheet(text, TODAY, null, false);
    expect(no.maybe).toEqual([]);
    expect(no.shifts.every((s) => !maybe.includes(s.person))).toBe(true);
  });

  it('reads both halves of a day, whatever stands between them', () => {
    for (const between of [' und ', ' dann ', ', Linz ', ' u. ', ' Wels ', ' abends ', ', Pause, ']) expect([between, ...short(`Mo 2.11. 7-12${between}13-22`)]).toEqual([between, '11-02 07:00-12:00 null', '11-02 13:00-22:00 null']);
    for (const before of ['heute', 'von', 'Arbeitszeit', 'Büro', 'Früh']) expect(short(`Mo 2.11. ${before} 7-16`)).toEqual(['11-02 07:00-16:00 null']);
    expect(short('Datum\tArbeitszeit\n2.11.2026\t7-12 und 13-22')).toEqual(['11-02 07:00-12:00 null', '11-02 13:00-22:00 null']);
    expect(why('Mo 2.11. 7:00-16:00 Franz-Josefs-Platzl 12-14')).toEqual(['Pause oder Hausnummer unklar']);
  });

  it('asks when the same days come again and nobody is named', () => {
    for (const list of [`${H}${W}${H}${X}`, `Baustelle Wels\n${H}${W}Baustelle Linz\n${H}${X}`, `Name: Anna Huber\n${H}${W}${H}${X}`]) expect(read(list).mixed).toBe(true);
  });

  it('finds the short rest across the headings of a new week', () => {
    expect(checkTimesheet(read(`Name: Anna Huber\n${H}06.11.2026\t14:00\t23:00\t30\n${H}07.11.2026\t7:00\t12:00`), false).flatMap((p) => p.days.flatMap((d) => d.findings.map((f) => f.code)))).toContain('REST_TOO_SHORT');
  });

  it('takes numbers in the text for what they are', () => {
    const lines: Array<[string, string]> = [
      ['7:00-16:00 Ringstraße 12-14', '07:00-16:00 null'],
      ['7:00-16:00 Top 8-9', '07:00-16:00 null'],
      ['7:00-16:00 30 km', '07:00-16:00 null'],
      ['7:00-16:00 2 Türen', '07:00-16:00 null'],
      ['7:00-16:00 - 45 m² Parkett', '07:00-16:00 null'],
      ['7:00-12:00 Stiege 17-19', '07:00-12:00 null'],
      ['7:00 16:00 30 Baustelle Wels', '07:00-16:00 30'],
      ['7-16 Uhr', '07:00-16:00 null'],
      ['7:00 16:00 30', '07:00-16:00 30'],
    ];
    for (const [line, wanted] of lines) expect(short(`2.11.2026 ${line}`)).toEqual([`11-02 ${wanted}`]);
    expect(short(`${H}2.11.2026\t7,3\t16,3\t0,3\n3.11.2026\t7,15\t16,45\t0,3`)).toEqual(['11-02 07:30-16:30 30', '11-03 07:15-16:45 30']);
  });

  it('keeps work and absence apart', () => {
    expect(why('Mo 2.11. 6-20 Uhr, Paul krank\nDi 3.11. 7-12 dann Urlaub')).toEqual(['Arbeit oder Abwesenheit unklar', 'Arbeit oder Abwesenheit unklar']);
    const r = read('Datum\tBeginn\tEnde\tPause\tIst\tSoll\tSaldo\tBemerkung\n2.11.2026\t\t\t\t8:00\t8:00\t0:00\tUrlaub genehmigt\n3.11.2026\t\t\t\t8:00\t8:00\t0:00\tK\n4.11.2026\t7:00\t15:30\t30\t8:00\t8:00\t0:00\tKrankenhaus Wels');
    expect(r).toMatchObject({ shifts: [{ date: '2026-11-04' }], absent: [{ date: '2026-11-02' }, { date: '2026-11-03' }], unread: [] });
  });

  it('knows that a message can be about yesterday', () => {
    expect(short('03.11.26, 08:05 - Anna: gestern 7-20 Uhr')).toEqual(['Anna 11-02 07:00-20:00 null']);
    expect(short('03.11.26, 17:05 - Anna: morgen 6-14 Uhr')).toEqual(['Anna 11-04 06:00-14:00 null']);
    expect(short('03.11.26, 17:05 - Anna: Guten Morgen, 6-14 Uhr')).toEqual(['Anna 11-03 06:00-14:00 null']);
  });

  it('asks when the lines can only belong to several people', () => {
    expect(read(`${H}2.11.2026\t7:00\t16:00\t30\n2.11.2026\t8:00\t17:00\t30\n3.11.2026\t7:00\t16:00\t30\n3.11.2026\t8:00\t17:00\t30`).mixed).toBe(true);
    expect(read(`${H}2.11.2026\t7:00\t12:00\t\n2.11.2026\t13:00\t17:00\t`).mixed).toBe(false);
  });

  it('never leaves out a line in silence', () => {
    expect(why(`${H}2.11.2026\t7::00\t22;00\t30\n3.11.2026\t7:00\t7:00\t30\n4.11.2026\t7:00\t16:00\t12:00-12:60\n99.11.2026\t7:00\t16:00\t30`)).toEqual(['Uhrzeit nicht erkannt', 'Beginn und Ende sind gleich', 'Pause nicht erkannt', 'Datum nicht erkannt']);
    expect(why('irgendwann 7:00-16:00')).toEqual(['Datum nicht erkannt']);
    expect(why(`2.11.2026 7:00-16:00\n${'x'.repeat(3000)}`)).toEqual(['Zeile zu lang']);
  });

  it('counts days away in a table with the days as headings', () => {
    expect(read('Name\t02.11.2026\t03.11.2026\t04.11.2026\nAnna Huber\t7-12\t\t\nPaul Klein\tU\tU\tkrank').absent.map((a) => `${a.person} ${a.date}`)).toEqual(['Paul Klein 2026-11-02', 'Paul Klein 2026-11-03', 'Paul Klein 2026-11-04']);
  });

  it('leaves days away out, whatever times stand there', () => {
    const r = read(`Datum\tBeginn\tEnde\tPause\tBemerkung\n2.11.2026\t7:00\t15:00\t\tKrank\n3.11.2026\tUrlaub\n26.10.2026\t10:00\t14:00\t\tFeiertag`);
    expect(r.shifts.map((s) => s.date)).toEqual(['2026-10-26']);
    expect(r.absent.map((a) => a.date)).toEqual(['2026-11-02', '2026-11-03']);
    expect(r.unread.map((u) => u.why)).toEqual(['zählt nicht als Arbeit']);
  });

  it('copes with very long pastes', () => {
    const t = performance.now();
    read(Array.from({ length: 20_000 }, (_, i) => `${(i % 28) + 1}.11.2026\t7:00\t16:00\t30\t"`).join('\n'));
    read(' '.repeat(100_000));
    read('1'.repeat(200_000));
    read(Array.from({ length: 200 }, () => `${'1 '.repeat(900)}`).join('\n'));
    expect(performance.now() - t).toBeLessThan(5000);
  });
});

describe('what the check finds', () => {
  const found = (text: string, weekend = false) => checkTimesheet(read(text), weekend).flatMap((p) => p.days.flatMap((d) => d.findings.map((f) => `${d.date.slice(5)} ${f.text}`)));
  it('names breaks, rest and long days, and leaves a clean list alone', () => {
    expect(found('2.11.2026 7:00-16:00 30 min\n3.11.2026 7:00-16:00 30 min')).toEqual([]);
    expect(found('2.11.2026 7:00-14:00\n3.11.2026 7:00-21:00 60 min\n4.11.2026 6:30-12:00')).toEqual(['11-02 Keine Pause eingetragen, nötig sind 30 Minuten', '11-03 13:00 Stunden gearbeitet, erlaubt sind höchstens 12', '11-04 Nur 9:30 Stunden Ruhe seit dem letzten Dienst, nötig sind 11']);
    // the gap between two parts of a day is the break
    expect(found('2.11.2026 7:00-12:00 12:30-16:00')).toEqual([]);
    expect(found('2.11.2026 7:00-12:00 12:15-16:00')).toEqual(['11-02 15 Minuten Pause, nötig sind 30']);
  });
  it('looks at the weekend by the way the company works', () => {
    const week = [3, 4, 5, 6, 7, 8].map((d) => `${d}.11.2026 10:00-16:00`).join('\n');
    expect(found(week)).toContain('11-08 Keine 36 Stunden Ruhe am Stück am Wochenende');
    expect(found(week, true)).toEqual(['11-08 Arbeit am Sonntag ist nur mit einer Ausnahme erlaubt, etwa im Gastgewerbe']);
    expect(found('7.11.2026 8:00-13:00')).toEqual([]);
    expect(found('7.11.2026 8:00-14:00')).toEqual(['11-07 Arbeit am Samstag nach 13 Uhr ist nur mit einer Ausnahme erlaubt, etwa im Handel']);
    expect(found('26.10.2026 8:00-14:00')).toEqual(['10-26 Arbeit am Feiertag wird zusätzlich bezahlt']);
  });
  it('leaves weeks away out of the average', () => {
    const list = Array.from({ length: 18 * 7 }, (_, i) => new Date(Date.UTC(2026, 0, 5 + i))).filter((d) => d.getUTCDay() % 6).map((d, i) => `${d.toISOString().slice(0, 10)}\t${i >= 25 && i < 35 ? 'Urlaub' : '7:00\t18:00\t30'}`);
    expect(found(`Datum\tVon\tBis\tPause\n${list.join('\n')}`).filter((f) => f.includes('17 Wochen'))).not.toEqual([]);
  });
  it('keeps people apart and adds up their hours', () => {
    const people = checkTimesheet(read('Name;Datum;Von;Bis;Pause\nAnna;2.11.2026;7:00;16:00;30\nPaul;2.11.2026;20:00;4:00;30\nAnna;3.11.2026;7:00;16:00;30'), false);
    expect(people.map((p) => [p.name, p.days.length, p.workedMinutes])).toEqual([['Anna', 2, 1020], ['Paul', 1, 450]]);
  });
});
