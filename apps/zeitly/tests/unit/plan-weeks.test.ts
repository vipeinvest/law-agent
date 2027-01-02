import { expect, it } from 'vitest';
import { alike, firstWeek } from '@/domain/plan-weeks';

const week = (monday: string, rows: string[][], skip: number[] = [], full = true) => ({ monday, full, table: { headers: ['Name', 'Arbeitstage Mo bis So'], rows }, columns: { name: 0, workDays: 1 }, skip });

it('what was put right in one week holds for the others', () => {
  const shown = week('2027-02-01', [['Mira', 'a'], ['Fredd', 'b'], ['Summe', 'c'], ['Otto', 'd']], [2]);
  const now = { table: { ...shown.table, rows: [['Mira Meine', 'a'], ['Fred', 'b'], ['Summe', 'c'], ['Otto', 'd']] }, columns: shown.columns, skip: [2, 3] };
  // in another order, and with somebody more
  const other = week('2027-02-08', [['Otto', 'x'], ['Mira', 'y'], ['Neu', 'z'], ['Fredd', 'w'], ['Summe', '']], [4]);
  expect(alike(shown, now, other)).toEqual({ table: { headers: shown.table.headers, rows: [['Otto', 'x'], ['Mira Meine', 'y'], ['Neu', 'z'], ['Fred', 'w'], ['Summe', '']] }, columns: shown.columns, skip: [0, 4] });
  // taken in by hand here, there as well
  expect(alike(shown, { ...now, skip: [] }, other).skip).toEqual([]);
});
it('opens with the first whole week that is not over', () => {
  const weeks = [week('2027-01-25', [], [], false), week('2027-02-01', []), week('2027-02-08', [])];
  expect(['2027-01-01', '2027-02-07', '2027-02-08', '2027-05-01'].map((t) => firstWeek(weeks, t))).toEqual([1, 1, 2, 1]);
  expect(firstWeek([week('2027-01-25', [], [], false), week('2027-02-01', [], [], false)], '2027-02-02')).toBe(1);
});
