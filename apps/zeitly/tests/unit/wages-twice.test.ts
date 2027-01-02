import { expect, it } from 'vitest';
import { TRADES } from '@/domain/allowances';
import type { OrgMonth } from '@/lib/export/common';
import { paidTwice } from '@/lib/export/wages';
import type { OrgRow } from '@/lib/org';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const org = (trade: string) => ({ settings: { allowances: TRADES[trade].map((r, i) => ({ ...r, id: id(i), from: '2026-01' })) } }) as unknown as OrgRow;
const month = (figures: object, items: Array<[string, number]>) =>
  ({ year: 2026, month: 12, employees: [{ user: { id: 'u' }, rules: { nightStart: '22:00', nightEnd: '05:00' }, summary: { nightMinutes: 0, sundayMinutes: 0, holidayMinutes: 0, ...figures } }], items: items.map(([userId, n]) => ({ userId, allowance: id(n) })) }) as unknown as OrgMonth;

it('says which allowance pays the same hours as a wage type', () => {
  const night = 'Dritte Schicht und Nacht 22 bis 6 Uhr';
  expect(paidTwice(org('Metall'), month({ nightMinutes: 420 }, [['u', 0], ['u', 1]]))).toEqual([{ wage: 'Nachtstunden (Zuschlagsbasis)', code: '1400', allowances: [night] }]);
  // the second shift ends where the night begins, and nobody else's allowance matters
  expect(paidTwice(org('Metall'), month({ nightMinutes: 420 }, [['u', 0], ['v', 1]]))).toEqual([]);
  expect(paidTwice(org('Metall'), month({}, [['u', 1]]))).toEqual([]);
});
it('the same for Sundays and holidays', () => {
  const sunday = 'Sonntag und Feiertag 6 bis 22 Uhr';
  expect(paidTwice(org('Pflege'), month({ sundayMinutes: 480, holidayMinutes: 60 }, [['u', 1]])).map((x) => [x.code, x.allowances])).toEqual([['1410', [sunday]], ['1420', [sunday]]]);
});
