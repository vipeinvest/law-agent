import { describe, expect, it } from 'vitest';
import { readTimesheet } from '@/domain/read-timesheet';

/** Lists as people keep them, with more on them than times: a wrong result without a word is the one thing that must not happen. */
const TODAY = '2026-12-28';
const H = 'Datum\tBeginn\tEnde\tPause\n';
const row = (d: string, from = '7:00', to = '13:00') => `${d}.2026\t${from}\t${to}\t\n`;
const read = (text: string, people: boolean | null = null) => readTimesheet(text, TODAY, null, people);
/** "Anna 11-02 7-16 30", without what is not there. */
const short = (text: string, people: boolean | null = null) =>
  read(text, people).shifts.map((s) => [s.person, s.date.slice(5), `${s.start}-${s.end}`.replace(/:00/g, '').replace(/(^|-)0/g, '$1'), s.breakMinutes].filter((x) => x !== null && x !== '').join(' '));
const names = (text: string, people: boolean | null = null) => [...new Set(read(text, people).shifts.map((s) => s.person))];

describe('whose times they are', () => {
  it('keeps the name of somebody who signs the own list, or checks another one', () => {
    const own = `Lena Berger\n${H}${row('2.11')}Unterschrift: Lena Berger\n`;
    expect(names(own)).toEqual(['Lena Berger']);
    expect(names(`${own}Paul Klein\n${H}${row('3.11')}Unterschrift: Paul Klein`)).toEqual(['Lena Berger', 'Paul Klein']);
    expect(names(`Lena Berger\n${H}${row('2.11')}Geprüft von Paul Klein\nPaul Klein\n${H}${row('2.11')}Geprüft von Lena Berger`)).toEqual(['Lena Berger', 'Paul Klein']);
    expect(names(`Lena Berger\t${row('2.11')}Paul Klein\t${row('3.11')}Geprüft von Lena Berger`)).toEqual(['Lena Berger', 'Paul Klein']);
    // the boss below the line for the signature
    expect(names(`Lena Berger\n${H}${row('2.11')}Geprüft von\nPaul Klein\n${H}${row('3.11')}`)).toEqual(['Lena Berger']);
  });

  it('reads a name with a date behind it', () => {
    for (const more of [', geb. 1.2.1990', ', 01.11.-30.11.2026', ' 01.11.2026 - 30.11.2026', ', Eintritt 01.03.2020', ' (seit 1.3.20)', '\tEintritt:\t01.03.2020', '\tDatum:\t27.12.2026']) {
      const label = more.startsWith('\t') ? 'Name:\t' : 'Name: ';
      expect(names(`${label}Lena Berger${more}\n${H}${row('2.11')}${label}Paul Klein${more}\n${H}${row('3.11')}`), more).toEqual(['Lena Berger', 'Paul Klein']);
    }
    // the year somebody came is not the year of the list
    expect(read('Name: Lena Berger, Eintritt 01.03.2020\n2.11. 7:00-13:00').shifts).toMatchObject([{ date: '2026-11-02' }]);
  });

  it('reads the label and the two halves of a name in cells of their own', () => {
    expect(names(`Name Dienstnehmer:\tLena Berger\n${H}${row('2.11')}Name Dienstnehmer:\tPaul Klein\n${H}${row('2.11', '14:00', '20:00')}`)).toEqual(['Lena Berger', 'Paul Klein']);
    expect(names(`Anna\tHuber\n${H}${row('2.11')}Anna\tMaier\n${H}${row('3.11')}`)).toEqual(['Anna Huber', 'Anna Maier']);
  });

  it('keeps a month that is a name', () => {
    for (const n of ['August Huber', 'Anna Mai', 'Max August']) expect(names(`${n}\n${H}${row('2.11')}`), n).toEqual([n]);
    expect(names(`Anna Mai\n${H}${row('4.5')}`)).toEqual(['Anna']);
    expect(names(`Lena Berger November 2026\n${H}${row('2.11')}`)).toEqual(['Lena Berger']);
    expect(read('August Huber\nTag\tVon\tBis\n2\t7:00\t13:00').needsMonth).toBe(true);
    expect(short('Stunden August\nTag\tVon\tBis\n3\t7:00\t13:00')).toEqual(['08-03 7-13']);
  });

  it('asks where names in small letters stand beside the date or above', () => {
    for (const [a, b] of [['krasniqi', 'petrovic'], ['anna', 'petrovic']]) {
      expect(read(`${a}\t${row('2.12')}${b}\t${row('2.12', '13:00', '19:00')}`).maybe).toEqual([a, b]);
      const blocks = `${a}\n${H}${row('2.12')}${b}\n${H}${row('3.12')}`;
      expect(read(blocks).maybe.length).toBeGreaterThan(0);
      expect(names(blocks, true)).toEqual([a, b]);
    }
  });

  it('asks where names stand behind the times', () => {
    const list = '02.11.2026\t7:00\t13:00\tAnna\n02.11.2026\t13:00\t19:00\tKrasniqi';
    expect(read(list).maybe).toEqual(['Anna', 'Krasniqi']);
    expect(short(list, true)).toEqual(['Anna 11-02 7-13', 'Krasniqi 11-02 13-19']);
    expect(short(list, false)).toEqual(['11-02 7-13', '11-02 13-19']);
    expect(read('02.11.2026\t7:00\t13:00\tWels\n03.11.2026\t7:00\t13:00\tBaustelle Linz').maybe).toEqual([]);
  });

  it('asks where names stand right behind the times', () => {
    for (const [a, b] of [['2.11. 7-13 Anna', '2.11. 13-19 Paul'], ['2.11. 7-13 Uhr Anna', '2.11. 13-19 Uhr Paul'], ['2.11. 7:00-13:00 (Anna)', '2.11. 13:00-19:00 (Paul)']]) expect(read(`${a}\n${b}`).maybe, a).toEqual(['Anna', 'Paul']);
    expect(read('2.11. 7-13 Wels\n3.11. 13-19 Linz').maybe).toEqual([]);
  });

  it('finds the name in a title with dates or the company beside it', () => {
    for (const t of ['# 1.11.-30.11.2026', '#, geb. 01.03.1990', '# 11/2026', '#\t01.11.2026 - 30.11.2026', 'Zeitraum 1.11.2026 - 30.11.2026 #', 'Tischlerei Holzer\t#', 'Holzer\t#', '#\t27.12.2026'])
      expect(names(['Lena Berger', 'Paul Klein'].map((n, i) => `${t.replace('#', n)}\n${H}${row(`${i + 2}.11`)}`).join('')), t).toEqual(['Lena Berger', 'Paul Klein']);
  });

  it('keeps both names where they stand apart, and a name that ends like a day', () => {
    expect(names(`Berger\tLena\tPersonalnr 17\n${H}${row('2.11')}Klein\tPaul\tPersonalnr 18\n${H}${row('3.11')}`)).toEqual(['Berger Lena', 'Klein Paul']);
    expect(short('Klaus Freitag 2.11. 7-13\nAnna Huber 2.11. 13-19')).toEqual(['Klaus Freitag 11-02 7-13', 'Anna Huber 11-02 13-19']);
    expect(short('Datum\tArbeitsanfang\tArbeitsende\n2.11.2026\t7:00\t12:00')).toEqual(['11-02 7-12']);
  });

  it('reads a year with a column for every day', () => {
    const days = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10).split('-').reverse().join('.'));
    expect(read(`Name\t${days.join('\t')}\nAnna\t${days.map(() => '7:00-12:00').join('\t')}`).shifts).toHaveLength(365);
  });

  it('tells columns apart that name people in small letters', () => {
    expect(names('Datum\tanna von\tanna bis\tpaul von\tpaul bis\n2.11.2026\t7:00\t13:00\t13:00\t19:00')).toEqual(['anna', 'paul']);
  });

  it('takes a number for the person where the list has no name', () => {
    for (const key of ['Personalnr', 'Personalnummer', 'Pers.-Nr.', 'Mitarbeiternummer', 'E-Mail', 'Employee']) expect(names(`${key}\t${H}17\t${row('2.11')}18\t${row('2.11', '13:00', '19:00')}`), key).toEqual(['17', '18']);
  });

  it('does not add a second person to the one above', () => {
    for (const title of ['Xhevdet Freitag', 'Xhevdet Krasniqi, Küche', 'Küche: Xhevdet Krasniqi', 'Xhevdet Krasniqi - Küche']) {
      const list = `Lena Berger\n${H}${row('2.11')}${title}\n${H}${row('3.11')}`;
      const who = /Freitag/.test(title) ? 'Xhevdet Freitag' : 'Xhevdet Krasniqi';
      expect(read(list).maybe, title).toEqual([who]);
      expect(names(list, true), title).toEqual(['Lena Berger', who]);
    }
    expect(names(`Name: Lena Berger\n${H}${row('2.11')}Name: ______\n${H}${row('3.11')}`)).toEqual(['Lena Berger', '']);
  });

  it('asks nothing where the list names its person and goes on below another line', () => {
    const lines = ['Personalnummer 17', 'Personalnr. 4711', 'Vollzeit', 'Teilzeit 20 Stunden', 'Zeitraum', 'Fortsetzung', 'Kollektivvertrag Handel', 'Abrechnung', 'Monatsabschluss', 'Kostenstelle Wels', 'Zeitkonto', 'Dienste', 'Schichtplan', 'Holzer Bau', 'Wien', 'Danke', 'Tel 0664', 'Quelle Zeiterfassung', 'Stand Dezember', 'www.holzer.at', 'office@holzer.at', 'Rohbau', 'Umbau Schule'];
    for (const l of lines) {
      const got = read(`Lena Berger\n${H}${row('2.11')}${l}\n${H}${row('3.11')}`);
      expect([l, got.maybe, got.shifts.map((s) => s.person)]).toEqual([l, [], ['Lena Berger', 'Lena Berger']]);
    }
  });
});

describe('which day and how long', () => {
  it('reads the template without its headings, hints and all', () => {
    const day = (hint: string, to = '13:30') => `07.01.2026\tDo\t7:00\t${to}\t\t\t6,50\t8,00\t-1,50\t${hint}\t`;
    for (const hint of ['Pause unter 30 Minuten.', 'Pause unter 30 Minuten. Weniger als 11 Stunden Ruhe.']) expect(short(day(hint))).toEqual(['01-07 7-13:30 0']);
  });

  it('moves a message to another day only for the times that are meant', () => {
    const chat = (...lines: string[]) => short(lines.map((l) => `02.11.26, 17:05 - Anna: ${l}`).join('\n'));
    for (const l of ['7-16 Uhr. Bis morgen', 'heute 7-16, bis morgen!', 'bin morgen nicht da, heute 7-16', '7-16, mach morgen weiter', 'übermorgen frei, heute 7-16', 'morgen frei. 7-16 gearbeitet', 'heute morgen 7-16', 'Guten Morgen, 7-16', 'gestern krank, heute 7-16']) expect(chat(l), l).toEqual(['Anna 11-02 7-16']);
    for (const l of ['morgen 7-16', 'Morgen von 7-16 Uhr', '7-16 Uhr morgen']) expect(chat(l), l).toEqual(['Anna 11-03 7-16']);
    for (const l of ['gestern 7-16', 'hab gestern vergessen: 7-16', '7-16 gestern']) expect(chat(l), l).toEqual(['Anna 11-01 7-16']);
    expect(chat('heute 7-16, morgen 6-14')).toEqual(['Anna 11-02 7-16', 'Anna 11-03 6-14']);
    expect(chat('gestern 7-16, heute 6-14')).toEqual(['Anna 11-01 7-16', 'Anna 11-02 6-14']);
  });

  it('does not take the hour behind a date for its year', () => {
    expect(short('Anna 2.11. 7-13 Uhr\nPaul 2.11. 13-19 Uhr')).toEqual(['Anna 11-02 7-13', 'Paul 11-02 13-19']);
    for (const l of ['Mo 2.11. 13-19 Uhr', '2.11. 13-19', '2.11.13-19', '2.11. 13 bis 19 Uhr', '2.11.26 13-19', '2.11.26 - 13:00-19:00']) expect(short(l), l).toEqual(['11-02 13-19']);
    expect(short('Zeitraum 1.11.26 - 30.11.26\n2\t13:00\t19:00')).toEqual(['11-02 13-19']);
  });

  it('does not take the hours below the times of a day for days', () => {
    const list = 'Name\t02.11.2026\t03.11.2026\t04.11.2026\nAnna Huber\t7-16\t7-17\t7-18\nStunden\t8\t9\t10\nPaul Klein\t9-18\t9-18\t9-18';
    expect(short(list)).toEqual(['Anna Huber 11-02 7-16', 'Anna Huber 11-03 7-17', 'Anna Huber 11-04 7-18', 'Paul Klein 11-02 9-18', 'Paul Klein 11-03 9-18', 'Paul Klein 11-04 9-18']);
  });

  it('reads dates with a time, as programs write them', () => {
    const want = ['Lena Berger 11-02 7-16'];
    expect(short('employee,start,end\nLena Berger,2026-11-02T07:00:00,2026-11-02T16:00:00')).toEqual(want);
    expect(short('Lena Berger\n2026-11-02 07:00\t2026-11-02 16:00')).toEqual(want);
    expect(short('Name\tStart Date\tStart Time\tEnd Date\tEnd Time\nLena Berger\t02.11.2026\t07:00\t02.11.2026\t16:00')).toEqual(want);
    expect(short('Name\tStartdatum\tStartzeit\tEnddatum\tEndzeit\nLena Berger\t02.11.2026\t07:00\t02.11.2026\t16:00')).toEqual(want);
    expect(short('Name\tBeginn\tEnde\nLena Berger\t02.11.2026 16:00\t03.11.2026 00:00')).toEqual(['Lena Berger 11-02 16-0']);
    // a date is no time: not eleven minutes past three
    expect(read('Datum\tBeginn\tEnde\n2.11.2026\t7:00\t03.11.2026')).toMatchObject({ shifts: [], unread: [{ why: 'Uhrzeit nicht erkannt' }] });
  });

  it('lists what it cannot tell instead of taking half of it', () => {
    expect(read(`${H}2.11.2026\t7:00 13:00\t12:00 17:00\t`)).toMatchObject({ shifts: [], unread: [{ why: 'mehrere Uhrzeiten in einer Zelle' }] });
    expect(read('2.11.2026\t7:00 13:00\t12:00 17:00')).toMatchObject({ shifts: [], unread: [{ why: 'mehrere Uhrzeiten in einer Zelle' }] });
    expect(short('Anna Mo 2.11. 7-13 Uhr\nPaul, Di 3.11. 7-13 Uhr')).toEqual(['Anna 11-02 7-13', 'Paul 11-03 7-13']);
    const across = '\t02.11.2026\t03.11.2026\t04.11.2026\nAnna\t7-16\t7-17\t7-18\n\t8\t9\t10\nPaul\t9-18\t9-18\t9-18';
    expect(names(across)).toEqual(['Anna', 'Paul']);
    expect(read(across).unread).toEqual([]);
  });

  it('gives the afternoon to the person of the morning', () => {
    expect(short('Name\t\t02.11.2026\t03.11.2026\t04.11.2026\nAnna\tVM\t7-12\t7-12\t7-12\n\tNM\t13-16\t13-16\t13-16\nPaul\tVM\t8-12\t8-12\t8-12\n\tNM\t13-17\t13-17\t13-17').map((s) => s.split(' ').slice(0, 2).join(' '))).toEqual(['Anna', 'Anna', 'Paul', 'Paul'].flatMap((n) => ['11-02', '11-03', '11-04'].map((d) => `${n} ${d}`)));
  });

  it('reads the people below a day', () => {
    expect(short('2.11.2026\nAnna 7-16, Paul 9-18')).toEqual(['Anna 11-02 7-16', 'Paul 11-02 9-18']);
    expect(short('2.11.2026 Anna 7-16, Paul 9-18')).toEqual(['Anna 11-02 7-16', 'Paul 11-02 9-18']);
    const away = read('2.11.2026\nAnna krank\nPaul 7-16');
    expect(away).toMatchObject({ absent: [{ person: 'Anna', date: '2026-11-02' }], shifts: [{ person: 'Paul' }] });
    // the day it was printed, and days without a date
    const printed = read('27.12.2026\nMo 7:00-16:00\nDi 7:00-16:00\nMi 7:00-20:30');
    expect(printed.shifts).toEqual([]);
    expect(printed.unread).toHaveLength(3);
    expect(short('2.11.2026\nMo 7:00-16:00')).toEqual(['11-02 7-16']);
  });

  it('says so where a number may be a hall or a time', () => {
    for (const l of ['7-12, Halle 13-22', '7-12 Büro, Sportplatz 13-22', '7-12 Haus 13-22']) expect(read(`2.11.2026 ${l}`), l).toMatchObject({ shifts: [], unread: [{ why: 'Pause oder Hausnummer unklar' }] });
    expect(short('2.11.2026 7-12 Halle 3')).toEqual(['11-02 7-12']);
  });

  it('counts a break between two parts of a day once', () => {
    for (const l of ['7-12, Mittag 12-13, 13-17', '7-12, 1h Mittag, 13-17', '7-12, Pause, 13-17']) expect(short(`2.11.2026 ${l}`), l).toEqual(['11-02 7-12', '11-02 13-17']);
    expect(short('2.11.2026 7-12, Pause 12-12:30, 12:30-17')).toEqual(['11-02 7-12', '11-02 12:30-17']);
  });

  it('names a line without a label below days as headings, unless it holds their hours', () => {
    const head = '\t2.11.2026\t3.11.2026\t4.11.2026\nAnna\t7:00-16:00\t7:00-16:00\t7:00-15:00\n';
    for (const l of ['\t9:00\t9:00\t8:00', '\t8,5\t8,5\t7,5', '\t8:30\t8:30\t8:00', 'Stunden\t9\t9\t8']) expect(read(head + l).unread, l).toEqual([]);
    for (const l of ['\t0:30\t0:30\t0:30', '\t30\t30\t30', '\t16:00\t16:00\t16:00']) expect(read(head + l), l).toMatchObject({ unread: [{ why: 'Zahlen ohne Bezeichnung' }] });
    const next = read(`${head}\t9\t10\t11\nAnna\t8:00-12:00\t8:00-12:00\t8:00-12:00`);
    expect(next.unread).toEqual([]);
    expect(next.shifts.map((s) => s.date)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-09', '2026-11-10', '2026-11-11']);
  });

  it('finds the name beside every way to write the time a list is for', () => {
    for (const when of ['11.2026', '\t11.2026', 'KW45', 'KW 45/2026', '[11/2026]', 'Q4 2026', '01.-30. November 2026', 'erstellt am 1.12.2026'])
      expect(read(`Lena Berger ${when}\n2.11.2026 7-16\nPaul Klein ${when}\n2.11.2026 8-17`).shifts.map((s) => s.person), when).toEqual(['Lena Berger', 'Paul Klein']);
    expect(read('2.11.2026 7-16\nerstellt am 1.12.2026 von Paul Klein\n3.11.2026 7-16').shifts.map((s) => s.person)).toEqual(['', '']);
  });

  it('knows a name behind the times however it is put', () => {
    for (const [a, b] of [['- Anna', 'Anna'], ['Lena Berger, Service', 'Lena Berger'], ['Anna Maria Huber', 'Anna Maria Huber'], ['Anna/Eva', 'Anna und Eva'], ['Fr. Berger', 'Fr. Berger'], ['anna', 'anna']]) {
      const got = read(`2.11.2026 7:00-13:00 ${a}\n2.11.2026 13:00-19:00 Paul`);
      expect([got.maybe.length > 0 || got.shifts.map((s) => s.person).join() === `${b},Paul`, a]).toEqual([true, a]);
    }
    expect(read('2.11.2026 7:00-13:00 8,5 Std Anna\n2.11.2026 13:00-19:00 6 Std Paul').maybe).toEqual(['Anna', 'Paul']);
  });

  it('does not take a remark for the error of a cell', () => {
    expect(short('2.11.2026\t7:00-16:00\t#Umbau')).toEqual(['11-02 7-16']);
    expect(short('2.11.2026\t7:00-16:00\t#12')).toEqual(['11-02 7-16']);
    expect(read('2.11.2026\t7:00-16:00\t#WERT!').shifts).toEqual([]);
    expect(read('2.11.2026\t7:00 16:00\t12:00 12:30').shifts).toMatchObject([{ start: '07:00', end: '16:00', breakMinutes: 30 }]);
    expect(read('2.11.2026\t7:00 13:00\t12:00 17:00')).toMatchObject({ shifts: [], unread: [{ why: 'mehrere Uhrzeiten in einer Zelle' }] });
  });
});
