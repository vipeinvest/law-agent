import { expect, it } from 'vitest';
import { parseWorkDays } from '@/domain/work-days';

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
    ['Mo-Fr 8-16', null],
    ['Mona', null],
    ['', null],
  ] as const) expect(parseWorkDays(text), text).toEqual(days);
});
