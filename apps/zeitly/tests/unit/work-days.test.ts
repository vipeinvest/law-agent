import { expect, it } from 'vitest';
import { daysByNumber, parseWorkDays } from '@/domain/work-days';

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
    ['nur Samstag', [6]],
    ['jeden Samstag', [6]],
    ['immer Di und Do', [2, 4]],
    // on five days the times may change and the days not
    ['Mo-Fr wechselnd', null],
    ['nur', null],
    ['Sabine macht den Dienstplan Mo-Fr', null],
  ] as const) expect(parseWorkDays(text), text).toEqual(days);
});
