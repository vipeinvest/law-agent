import { expect, it } from 'vitest';
import { alike, firstWeek, onlyAway } from '@/domain/plan-weeks';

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
it('two people with the same short name keep what was said for each', () => {
  const shown = week('2027-02-01', [['Anna', 'a'], ['Bert', 'b'], ['Anna', 'c'], ['Mia', 'd'], ['Mia', 'e']]);
  const now = { table: { ...shown.table, rows: [['Anna Huber', 'a'], ['Bert', 'b'], ['Anna Koch', 'c'], ['Mia', 'd'], ['Mia', 'e']] }, columns: shown.columns, skip: [4] };
  expect(alike(shown, now, week('2027-02-08', [['Anna', 'x'], ['Bert', ''], ['Anna', 'y'], ['Mia', 'z'], ['Mia', 'w']]))).toMatchObject({ table: { rows: [['Anna Huber', 'x'], ['Bert', ''], ['Anna Koch', 'y'], ['Mia', 'z'], ['Mia', 'w']] }, skip: [4] });
  // only one of the two is there: nobody knows which
  expect(alike(shown, now, week('2027-02-08', [['Anna', 'x'], ['Mia', 'z']]))).toMatchObject({ table: { rows: [['Anna', 'x'], ['Mia', 'z']] }, skip: [] });
});
it('vacation in a plan is understood, a word is not', () => {
  expect(['Mi Urlaub', 'Mo-Di Urlaub, Fr krank', 'Mo-Di ab 8', 'Mi Urlaub, Fr Messe'].map(onlyAway)).toEqual([true, true, false, false]);
});
it('whoever has no time in the shown week is still in the others', () => {
  const shown = { ...week('2027-02-01', [['Anna', 'a'], ['Lena', ''], ['Küche', ''], ['Bert', 'b'], ['Mia', 'c']]), skip: [1, 2] };
  const other = { ...week('2027-02-08', [['Anna', 'x'], ['Lena', 'y'], ['Küche', ''], ['Bert', 'z'], ['Mia', '']]), skip: [2, 4] };
  expect(alike(shown, shown, other).skip).toEqual([2, 4]);
  // left out by hand, and taken back in by hand
  expect(alike(shown, { ...shown, skip: [1, 2, 3] }, other).skip).toEqual([2, 3, 4]);
  expect(alike(shown, { ...shown, skip: [1] }, other).skip).toEqual([4]);
});
