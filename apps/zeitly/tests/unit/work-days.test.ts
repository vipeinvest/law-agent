import { describe, expect, it } from 'vitest';
import { daysByNumber, parseWorkDays, weeksInTurn } from '@/domain/work-days';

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
    ['wechselnd', 'plan'],
    ['wechselnd, je nach Dienstplan', 'plan'],
    ['macht den Dienstplan', null],
    ['nicht nach Dienstplan', null],
    ['5', null],
    ['Mona', null],
    ['', null],
  ] as const) expect(parseWorkDays(text), text).toEqual(days);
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
