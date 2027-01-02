import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { runRetention, RETENTION } from '@/lib/maintenance';
import { evaluateUserMonth } from '@/lib/period';
import { approvePeriod, submitPeriod } from '@/lib/periods';

let b: Bench;
let owner: string;
beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
});
afterAll(async () => {
  await b.close();
});

const lastYear = new Date().getUTCFullYear() - RETENTION.recordsYears - 1; // last year whose records are deleted
const actor = () => ({ id: owner, email: 'inge@example.at', ip: null });
/** Without target hours a month changes the balance by what is booked in it. */
async function closedMonth(userId: string, year: number, month: number, end: string) {
  const day = `${year}-${String(month).padStart(2, '0')}-10`;
  await b.entry(userId, day, '08:00', end, 0);
  return approvePeriod(b.db, await b.session(owner), actor(), userId, year, month);
}

it('the balance keeps the months whose records were deleted after the retention period', async () => {
  const eva = await b.addUser('employee', 'Eva Lang', { startDate: `${lastYear}-10-01`, weeklyMinutes: 0, openingBalanceMinutes: 60 });
  await closedMonth(eva, lastYear, 11, '10:00');
  await closedMonth(eva, lastYear, 12, '09:00');
  await closedMonth(eva, lastYear + 1, 1, '08:30');
  await closedMonth(eva, lastYear + 1, 2, '09:00');
  const march = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(eva), lastYear + 1, 3)).summary;
  const before = await march();
  expect(before.balanceStartMinutes).toBe(60 + 120 + 60 + 30 + 60);

  await runRetention(b.db, b.orgId, actor());

  expect((await b.db.query(`select 1 from zt_periods where user_id = $1`, [eva])).rows).toHaveLength(2);
  const after = await march();
  expect(after.balanceStartMinutes).toBe(before.balanceStartMinutes);
  expect(after.balanceCorrectionMinutes ?? 0).toBe(0);
  // the chain goes on from there
  await closedMonth(eva, lastYear + 1, 3, '08:10');
  expect((await evaluateUserMonth(b.db, await b.org(), await b.user(eva), lastYear + 1, 4)).summary.balanceStartMinutes).toBe(before.balanceStartMinutes + 10);
});

it('an opening balance corrected after the deletion still counts, also after a second run', async () => {
  const ida = await b.addUser('employee', 'Ida Lang', { startDate: `${lastYear}-10-01`, weeklyMinutes: 0, openingBalanceMinutes: 60 });
  await closedMonth(ida, lastYear, 11, '10:00');
  // December stays open: January was approved with what it added then
  await b.entry(ida, `${lastYear}-12-10`, '08:00', '08:20', 0);
  await closedMonth(ida, lastYear + 1, 1, '08:30');
  const feb = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(ida), lastYear + 1, 2)).summary;
  expect((await feb()).balanceStartMinutes).toBe(60 + 120 + 20 + 30);
  await runRetention(b.db, b.orgId, actor());
  expect((await feb()).balanceStartMinutes).toBe(230);
  await b.db.query(`update zt_users set employment = employment || '{"openingBalanceMinutes":100}' where id = $1`, [ida]);
  expect((await feb()).balanceStartMinutes).toBe(270);
  expect((await feb()).balanceCorrectionMinutes).toBe(40);
  await runRetention(b.db, b.orgId, actor());
  expect((await feb()).balanceStartMinutes).toBe(270);
});

it('anonymising a former employee also covers the months stored with their approval', async () => {
  const max = await b.addUser('employee', 'Max Weggang', { startDate: `${lastYear}-10-01`, endDate: `${lastYear}-12-31`, weeklyMinutes: 0 });
  const id = await b.entry(max, `${lastYear + 1}-01-10`, '08:00', '10:00');
  await b.db.query(`update zt_time_entries set note = 'Arzt Dr. Muster' where id = $1`, [id]);
  await submitPeriod(b.db, await b.session(max), { id: max, email: 'max@example.at', ip: null }, lastYear + 1, 1, 'Notiz von Max');
  await approvePeriod(b.db, await b.session(owner), actor(), max, lastYear + 1, 1);
  await b.db.query(`update zt_users set active = false where id = $1`, [max]);

  await runRetention(b.db, b.orgId, actor());

  const { rows } = await b.db.query(`select snapshot, employee_note, submitted_ip from zt_periods where user_id = $1`, [max]);
  expect(rows).toHaveLength(1);
  const text = JSON.stringify(rows);
  for (const s of ['Max', 'Weggang', '@example.at', 'Dr. Muster', 'Notiz', 'P-']) expect(text, s).not.toContain(s);
  const e = await evaluateUserMonth(b.db, await b.org(), await b.user(max), lastYear + 1, 1);
  expect(e.summary.workedMinutes).toBe(120);
});

it('old shifts go with the records, planned and later ones stay', async () => {
  const zoe = await b.addUser('employee', 'Zoe Lang');
  for (const day of [`${lastYear}-12-31`, `${lastYear + 1}-01-01`]) await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'08:00','12:00','published')`, [b.orgId, zoe, day]);
  await runRetention(b.db, b.orgId, actor());
  expect((await b.db.query<{ date: string }>(`select date::text from zt_shifts where user_id = $1`, [zoe])).rows).toEqual([{ date: `${lastYear + 1}-01-01` }]);
});
