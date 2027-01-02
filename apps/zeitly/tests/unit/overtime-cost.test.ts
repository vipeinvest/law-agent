import { expect, it } from 'vitest';
import { overtimeCost } from '@/domain/overtime-cost';

it('hours by the rate, and what comes on top by the percentages; without a rate there is no amount', () => {
  const people = [{ ot50: 120, ot100: 60, rate: 30 }, { ot50: 60, ot100: 0, rate: 20 }];
  expect(overtimeCost(people, { percent50: 50, percent100: 100 })).toEqual({ minutes: 240, base: 110, surcharge: 70, unrated: 0 });
  expect(overtimeCost([people[0]], { percent50: 25, percent100: 50 })).toMatchObject({ base: 90, surcharge: 30 });
  expect(overtimeCost([{ ot50: 90, ot100: 0, rate: null }], { percent50: 50, percent100: 100 })).toEqual({ minutes: 90, base: 0, surcharge: 0, unrated: 90 });
});
