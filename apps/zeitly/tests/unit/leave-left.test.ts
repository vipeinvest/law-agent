import { expect, it } from 'vitest';
import { leftOfLastYear } from '@/domain/read-text';

it('a heading can say that the days are what is left of last year', () => {
  for (const h of ['Resturlaub 31.12.', 'Resturlaub 31.12.2026', 'Resturlaub per 31.12.26', 'Urlaub Rest 2026', 'Resturlaub zum Jahresende 2026', 'Resturlaub 31. Dezember']) expect(leftOfLastYear(h, '2027-01-08'), h).toBe(true);
  for (const h of ['Resturlaub', 'Resturlaub 2027', 'Resturlaub 1.1.2027', 'Resturlaub 31.12.2027', 'Resturlaub Stand 2026/27', 'Resturlaub 31.1.2027']) expect(leftOfLastYear(h, '2027-01-08'), h).toBe(false);
  // late in the year it is as likely the end of this one
  expect(leftOfLastYear('Resturlaub 31.12.', '2027-11-08')).toBe(false);
});
