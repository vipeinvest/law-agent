import { describe, expect, it } from 'vitest';
import { checkTimesheet, readTimesheet } from '@/domain/timesheet-check';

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
    expect(short('Jan Huber\n28.12. 7:00-15:00')).toEqual(['12-28 07:00-15:00 null']);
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
    expect(read('Liebe Grüße aus Wels')).toEqual({ shifts: [], unread: [], needsMonth: false });
  });
});

describe('what the check finds', () => {
  const found = (text: string, weekend = false) => checkTimesheet(read(text).shifts, weekend).flatMap((p) => p.days.flatMap((d) => d.findings.map((f) => `${d.date.slice(5)} ${f.text}`)));
  it('names breaks, rest and long days, and leaves a clean list alone', () => {
    expect(found('2.11.2026 7:00-16:00 30 min\n3.11.2026 7:00-16:00 30 min')).toEqual([]);
    expect(found('2.11.2026 7:00-14:00\n3.11.2026 7:00-21:00 60 min\n4.11.2026 6:30-12:00')).toEqual(['11-02 Keine Pause eingetragen, nötig sind 30 Minuten', '11-03 13:00 Stunden gearbeitet, erlaubt sind höchstens 12', '11-04 Nur 9:30 Stunden Ruhe seit dem letzten Dienst, nötig sind 11']);
    // the gap between two parts of a day is the break
    expect(found('2.11.2026 7:00-12:00 12:30-16:00')).toEqual([]);
  });
  it('looks at the weekend by the way the company works', () => {
    const week = [3, 4, 5, 6, 7, 8].map((d) => `${d}.11.2026 10:00-16:00`).join('\n');
    expect(found(week)).toContain('11-08 Keine 36 Stunden Ruhe am Stück am Wochenende');
    expect(found(week, true)).toEqual(['11-08 Arbeit am Sonntag ist nur mit einer Ausnahme erlaubt, etwa im Gastgewerbe']);
    expect(found('26.10.2026 8:00-14:00')).toEqual(['10-26 Arbeit am Feiertag wird zusätzlich bezahlt']);
  });
  it('keeps people apart and adds up their hours', () => {
    const people = checkTimesheet(read('Name;Datum;Von;Bis;Pause\nAnna;2.11.2026;7:00;16:00;30\nPaul;2.11.2026;20:00;4:00;30\nAnna;3.11.2026;7:00;16:00;30').shifts, false);
    expect(people.map((p) => [p.name, p.days.length, p.workedMinutes])).toEqual([['Anna', 2, 1020], ['Paul', 1, 450]]);
  });
});
