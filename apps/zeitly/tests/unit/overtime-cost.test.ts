import { expect, it } from 'vitest';
import { overtimeCost } from '@/domain/overtime-cost';

const percent = { percent50: 50, percent100: 100 };
const person = (ot50: number, ot100: number, rate: number | null, more: object = {}) => ({ summary: { overtime50Minutes: ot50, overtime100Minutes: ot100 }, allIn: false, rate, ...more });

it('hours by the rate, and what comes on top by the percentages', () => {
  expect(overtimeCost([person(120, 60, 30), person(60, 0, 20)], percent)).toEqual({ minutes: 240, base: 110, surcharge: 70, unrated: 0 });
  expect(overtimeCost([person(120, 60, 30)], { percent50: 25, percent100: 50 })).toMatchObject({ base: 90, surcharge: 30 });
});
it('an all-in salary covers its hours, and without a rate there is no amount', () => {
  expect(overtimeCost([person(120, 60, 30, { allIn: true }), person(90, 0, null)], percent)).toEqual({ minutes: 90, base: 0, surcharge: 0, unrated: 90 });
  // all-in from the middle of the month on
  const changed = { ...person(120, 60, 30, { allIn: true }) };
  expect(overtimeCost([{ ...changed, summary: { ...changed.summary, allInOvertime: { ot50: 60, ot100: 60, extra: 0 } } }], percent)).toMatchObject({ minutes: 60, base: 30, surcharge: 15 });
});
