import { describe, expect, it } from 'vitest';
import { halfDays, daysByNumber, parseDayTimes, parseWorkDays, saysNoDays, weeksInTurn } from '@/domain/work-days';

it('reads work days the way people write them', () => {
  for (const [text, days] of [
    ['Mo-Fr', [1, 2, 3, 4, 5]],
    ['Mo – Fr', [1, 2, 3, 4, 5]],
    ['Mo. bis Do.', [1, 2, 3, 4]],
    ['Sa, So', [6, 7]],
    ['Sa+So', [6, 7]],
    ['Fr-Mo', [1, 5, 6, 7]],
    ['Mo-Mi, Sa', [1, 2, 3, 6]],
    ['Montag und Donnerstag', [1, 4]],
    ['mittwochs', [3]],
    ['Mittwoch bis Sonntag', [3, 4, 5, 6, 7]],
    ['nach Dienstplan', 'plan'],
    ['laut DP', 'plan'],
    ['Mo-Fr vormittags', [1, 2, 3, 4, 5]],
    ['Mo, Mi (nachmittags)', [1, 3]],
    ['vormittags', null],
    // drivers and bakers: only when the day begins
    ['Mo-Fr ab 4:00', [1, 2, 3, 4, 5]],
    ['Di-Sa ab ca. 5 Uhr', [2, 3, 4, 5, 6]],
    ['Mo, Mi (Beginn 6.30)', [1, 3]],
    ['Mo-Fr 22:00-03:00', [1, 2, 3, 4, 5]],
    ['ab 4:00', null],
    ['wechselnd', 'plan'],
    ['wechselnd, je nach Dienstplan', 'plan'],
    ['macht den Dienstplan', null],
    ['nicht nach Dienstplan', null],
    ['5', null],
    ['Mona', null],
    ['', null],
  ] as const) expect(parseWorkDays(text), text).toEqual(days);
});

it('knows the weekend, and a day on which only the evening counts', () => {
  expect(['Wochenende', 'nur am Wochenende', 'Wochenenden', 'unter der Woche', 'Fr abend, Sa, So', 'Fr abends + Sa', 'Do, Fr + Wochenende', 'Mo vormittag, Di nachmittag'].map(parseWorkDays)).toEqual([[6, 7], [6, 7], [6, 7], [1, 2, 3, 4, 5], [5, 6, 7], [5, 6], [4, 5, 6, 7], [1, 2]]);
  expect(['jedes zweite Wochenende', 'kein Wochenende', 'Wochenende frei'].map(parseWorkDays)).toEqual([null, null, null]);
});
it('takes the number of days a week where the days follow from it, or change anyway', () => {
  for (const [text, fixed, roster] of [
    ['5 Tage', [1, 2, 3, 4, 5], [1, 2, 3, 4, 5]],
    ['6', [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]],
    ['6-Tage-Woche', [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]],
    ['6 Tage/Woche', [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]],
    ['3 Tage pro Woche', null, [1, 2, 3]],
    ['8 Tage', null, null],
    ['220', null, null],
    ['5 Wochen', null, null],
  ] as const) expect([daysByNumber(text, false), daysByNumber(text, true)], text).toEqual([fixed, roster]);
});

it('reads days on which the hours change as a roster, and a single day with a word before it', () => {
  for (const [text, days] of [
    ['Mo-Sa wechselnd', 'plan'],
    ['Mo–Sa, wechselnde Tage', 'plan'],
    ['Mo-Fr nach Dienstplan', 'plan'],
    ['Mo-So Turnus', 'plan'],
    ['Mo-Sa gemäß Dienstplan', 'plan'],
    ['Dienstplan: Mo-Fr', 'plan'],
    // five days out of six, as in shops and pharmacies
    ['Mo-Sa (5-Tage-Woche)', 'plan'],
    ['5 Tage/Woche, Mo-Sa', 'plan'],
    ['4 Tage pro Woche (Di-Sa)', 'plan'],
    ['Mo-Fr (5-Tage-Woche)', [1, 2, 3, 4, 5]],
    ['4-Tage-Woche Mo-Do', [1, 2, 3, 4]],
    ['Mo-Mi (5-Tage-Woche)', null],
    ['nur Samstag', [6]],
    ['jeden Samstag', [6]],
    ['immer Di und Do', [2, 4]],
    // on five days the times may change and the days not
    ['Mo-Fr wechselnd', null],
    ['nur', null],
    ['Sabine macht den Dienstplan Mo-Fr', null],
  ] as const) expect(parseWorkDays(text), text).toEqual(days);
});

it('a short and a long week in turn, as on building sites', () => {
  for (const text of ['kurze/lange Woche', 'Lange / kurze Woche', 'kurz/lang', 'lange und kurze Woche im Wechsel', 'abwechselnd kurze und lange Woche', 'jeden 2. Freitag frei', 'jeder zweite Freitag frei', 'Mo-Fr, jeden zweiten Fr frei', 'Freitag 14-tägig frei', 'Mo-Do/Mo-Fr', 'Mo–Fr / Mo–Do abwechselnd']) {
    expect(weeksInTurn(text), text).toBe(true);
    expect(parseWorkDays(text), text).toEqual([1, 2, 3, 4, 5]);
  }
  // three weeks in turn, always short, or something else altogether
  for (const text of ['lange/lange/kurze Woche', 'kurze Woche', 'kurz/kurz', 'Mo-Fr', 'Freitag frei', 'Mo-Mi/Do-Fr', 'jeden 2. Montag frei', 'wechselnd', '']) expect(weeksInTurn(text), text).toBe(false);
});

describe('duties that only a roster can hold', () => {
  it.each(['12-Std-Dienste', '12 Stunden Dienst', '12h-Schichten', '24-h-Dienste', 'Tag/Nacht', 'Tag- und Nachtdienst', 'Tag- u. Nachtdienste', 'Nachtdienst', 'nur Nachtdienste', 'Früh/Spät', 'Früh, Spät, Nacht', 'Früh- und Spätdienst', '3-Schicht', '3-Schicht-Betrieb', '2-Schichtbetrieb', 'Dreischicht', 'Schichtbetrieb', 'im Radl', 'Radldienst', 'nach Bedarf', 'bei Bedarf', 'auf Abruf', 'rollierend'])('%s', (t) => {
    expect(parseWorkDays(t)).toBe('plan');
  });
  it.each(['Tag', 'Nacht', 'früh', 'Bedarf', '12 Std', 'macht Nachtdienst und Revier', 'Bereitschaft'])('not %s', (t) => {
    expect(parseWorkDays(t)).not.toBe('plan');
  });
  it('days that are named win', () => expect(parseWorkDays('Mo-Fr Nachtdienst')).toEqual([1, 2, 3, 4, 5]));
});

it('knows when a text speaks of the time of day only', () => {
  for (const text of ['vormittags', 'nur nachmittags', 'halbtags', 'ab 4:00', 'Abends', 'ab ca. 6 Uhr']) expect(saysNoDays(text), text).toBe(true);
  for (const text of ['Mo-Fr vormittags', 'nach Bedarf', 'Nachtdienst', '4-Tage-Woche', '', 'vormittags und samstags']) expect(saysNoDays(text), text).toBe(false);
});

it('times of a night go on after midnight, but not for longer than somebody works', () => {
  expect(parseDayTimes('Mo-Do 22:00-06:00, Fr 20-24')).toMatchObject({ 1: [{ from: '22:00', to: '06:00' }], 5: [{ from: '20:00', to: '24:00' }] });
  expect(parseDayTimes('Mo-Fr 18:00-17:00')).toBeNull();
  expect(parseDayTimes('Mo-Fr 9:00-8:00')).toBeNull();
});

it('a typing error is no time, and a date or a number of hours is no beginning', () => {
  for (const text of ['Mo-Fr 33:00-6:00', 'Mo-Fr 25:00-6:00', 'Mo-Fr 38-5']) expect([parseDayTimes(text), parseDayTimes(text, true)], text).toEqual([null, null]);
  expect(parseWorkDays('Mo-Fr 33:00-6:00')).toBe(null);
  for (const text of ['Mo-Fr ab 01.10', 'Mo-Mi ab 30 h', 'Mo-Fr ab 15.03.']) expect(parseWorkDays(text), text).toBe(null);
  for (const text of ['ab 01.10', 'ab 30 h']) expect(saysNoDays(text), text).toBe(false);
  for (const text of ['Mo-Fr ab 6.30', 'Mo-Fr ab 6', 'Mo-Fr ab 14 Uhr']) expect(parseWorkDays(text), text).toEqual([1, 2, 3, 4, 5]);
});

it('shift models of a factory', () => {
  for (const text of ['3-Schicht', '2-Schicht (Früh/Spät)', '3-Schicht-Betrieb (Früh, Spät, Nacht)', 'Wechselschicht', '2-Schichtbetrieb', 'vollkontinuierlich', '4-Schicht vollkonti']) expect(parseWorkDays(text), text).toBe('plan');
  expect(parseWorkDays('Normalschicht Mo-Do 7-16, Fr 7-12:30')).toEqual([1, 2, 3, 4, 5]);
  expect(parseDayTimes('Normalschicht Mo-Do 7-16, Fr 7-12:30')?.[5]).toEqual([{ from: '07:00', to: '12:30' }]);
  expect(parseWorkDays('Tagschicht: Mo-Do')).toEqual([1, 2, 3, 4]);
  for (const text of ['Gleitzeit', 'Normalschicht', 'Normalarbeitszeit', 'Tagschicht']) expect([parseWorkDays(text), saysNoDays(text)], text).toEqual([null, true]);
  expect(parseWorkDays('Schichtleiter')).toBe(null);
});

it('a time with "Uhr" is a time, and midnight may be 24:00', () => {
  for (const text of ['Di-Sa ab 7.20 Uhr', 'Di-Sa ab 6.10 Uhr', 'Di-Sa ab 7.20', 'Di-Sa 24:00-6:00']) expect(parseWorkDays(text), text).toEqual([2, 3, 4, 5, 6]);
  expect(parseDayTimes('Sa 24:00-6:00')).toEqual({ 6: [{ from: '00:00', to: '06:00' }] });
});
it('half days are meant only where nothing else is said', () => {
  for (const text of ['Mo-Fr vormittags, Sa vormittags', 'Mo-Mi vormittags, Do+Fr nachmittags', 'Mo-Fr halbtags, Sa halbtags', 'halbtags', 'Mo-Fr vormittags', 'Mo, Mi, Fr vormittags', 'nur nachmittags', 'Mo-Di, Mi vormittag', 'Di-Do, Fr nachmittags', 'Mo, Mi abends', 'Fr-Sa abends']) expect(halfDays(text), text).toBe(true);
  for (const text of ['Mo-Fr, Sa vormittag', 'Mo-Fr und Sa vormittags', 'abends', 'Mo-Fr', 'Mo-Fr abends', 'Di-Sa abends', 'Mo-Do, Fr vormittag', 'Mo bis Do, Fr vormittags', 'Mo bis Fr und Sa Vormittag']) expect(halfDays(text), text).toBe(false);
});
