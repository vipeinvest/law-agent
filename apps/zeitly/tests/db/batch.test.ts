import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as periods from '@/app/api/periods/route';
import type { DbClient } from '@/db/client';
import { together, perPerson } from '@/lib/batch';
import { evaluateOrgMonth } from '@/lib/export/common';
import { loadInspection } from '@/lib/inspection';
import { leavingOf } from '@/lib/leaving';
import { evaluateUserMonth } from '@/lib/period';
import { listPublishedShifts } from '@/lib/repo-v2';
import { absenceLength, vacationYear, vacationYears } from '@/lib/vacation';
import type { AbsenceRow } from '@/lib/repo';

let b: Bench;
let owner: string;
const people: Record<string, string> = {};
const act = async (action: string, who: string, month: number, more: object = {}) => {
  const r = await b.call(periods.POST, { body: { action, gapsSeen: true, userId: people[who], year: 2026, month, force: true, note: 'geprüft', ...more } });
  expect([r.status, r.body.error], `${action} ${who} ${month}`).toEqual([200, undefined]);
};
const shift = (who: string, date: string, start: string, end: string, published: string | null = null) =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status, published) values ($1,$2,$3,$4,$5,$6,$7)`, [b.orgId, people[who], date, start, end, published ? 'draft' : 'published', published]);
const absence = (who: string, type: string, from: string, to: string, status = 'approved') =>
  b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,$3,$4,$5,$6)`, [b.orgId, people[who], type, from, to, status]);
const others = async () => (await Promise.all(Object.values(people).map((id) => b.user(id))));

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin', { recordsTime: false });
  const roster = { targetMode: 'plan', workDays: [1, 2, 3, 4, 5, 6] };
  for (const [name, employment] of Object.entries({ approved: {}, submitted: {}, reopened: { weeklyMinutes: 1200 }, gap: {}, legacy: { gleitzeit: true }, roster, leaver: { endDate: '2026-11-20' }, empty: {}, moved: roster }))
    people[name] = await b.addUser('employee', `Person ${name}`, employment, owner);
  let n = 0;
  for (const who of Object.keys(people).filter((p) => p !== 'empty'))
    for (const month of ['09', '10', '11']) for (const day of ['02', '05', '09', '13', '19']) await b.entry(people[who], `2026-${month}-${day}`, '08:00', `1${6 + (n % 3)}:${10 + (n++ % 40)}`, 30);
  await absence('approved', 'vacation', '2026-10-20', '2026-10-23');
  await absence('leaver', 'sick', '2026-11-02', '2026-11-04');
  await absence('roster', 'vacation', '2026-11-23', '2026-11-28');
  await absence('empty', 'vacation', '2026-12-28', '2027-01-08', 'requested');
  await absence('moved', 'vacation', '2027-02-01', '2027-02-05', 'requested');
  for (const day of ['02', '03', '05', '24', '26']) await shift('roster', `2026-11-${day}`, '06:00', '14:00');
  // published for one person, meanwhile planned for another
  await shift('roster', '2026-11-10', '07:00', '15:00', JSON.stringify({ userId: people.moved, date: '2026-11-11', start: '09:00', end: '18:00', breakMinutes: 30, location: 'office', projectId: null, note: null }));
  await b.as(owner);
  for (const who of ['approved', 'reopened', 'legacy', 'leaver']) for (const month of [9, 10]) await act('approve', who, month);
  await act('approve', 'gap', 10); // September stays open before a closed month
  await act('approve', 'leaver', 11);
  await act('submit', 'submitted', 9);
  await act('reopen', 'reopened', 10, { reason: 'Korrektur', terms: 'keep' });
  await b.db.query(`update zt_periods set snapshot = null where user_id = $1 and month = 9`, [people.legacy]);
}, 60_000);
afterAll(async () => b.close());

describe('reading several people at once', () => {
  it('gives every month the figures that a single read gives', async () => {
    const s = await b.session(owner);
    for (const month of [9, 10, 11, 12]) {
      const all = await evaluateOrgMonth(b.db, s, 2026, month);
      expect(all.employees.length).toBeGreaterThanOrEqual(8);
      for (const e of all.employees) expect(e, `${e.user.name} ${month}`).toEqual(await evaluateUserMonth(b.db, s.org, await b.user(e.user.id), 2026, month));
    }
  });

  it('keeps shifts with the person they were published for', async () => {
    const ids = Object.values(people);
    const read = (db: DbClient, id: string) => listPublishedShifts(db, b.orgId, '2026-11-01', '2026-11-30', id);
    const batched = await together(b.db, ids, read);
    expect(batched).toEqual(await Promise.all(ids.map((id) => read(b.db, id))));
    expect(batched[ids.indexOf(people.moved)].map((r) => r.date)).toEqual(['2026-11-11']);
    expect(batched[ids.indexOf(people.roster)]).toHaveLength(5);
  });

  it('gives the same folder, leavers and vacation days', async () => {
    const [s, users] = [await b.session(owner), await others()];
    const range = { from: '2026-09', to: '2026-11' };
    const folder = await loadInspection(b.db, s, range);
    const single = [];
    for (const p of folder.people) single.push(...(await loadInspection(b.db, s, range, [p.user.id])).people);
    expect(folder.people.length).toBeGreaterThanOrEqual(8);
    expect(folder.people).toEqual(single);

    const leavers = await leavingOf(b.db, s.org, users, '2026-12-15');
    expect(leavers).toHaveLength(1);
    expect(leavers).toEqual(await leavingOf(b.db, s.org, [await b.user(people.leaver)], '2026-12-15'));

    const years = await vacationYears(b.db, s.org, users, 2027, '2026-12-15');
    for (const u of users) expect(years.get(u.id)).toEqual(await vacationYear(b.db, s.org, u, 2027, '2026-12-15'));
    const { rows } = await b.db.query<AbsenceRow>(`select * from zt_absences where status = 'requested' order by date_from`);
    const length = (db: DbClient, r: AbsenceRow) => absenceLength(db, s.org, users.find((u) => u.id === r.user_id)!, r);
    const lengths = await together(b.db, rows, length);
    expect(lengths).toEqual([await length(b.db, rows[0]), await length(b.db, rows[1])]);
    expect(lengths[0]).toBeGreaterThan(5);
  });

  it('hardly asks the database more often for thirty more people', async () => {
    const s = await b.session(owner);
    const real = b.db.query.bind(b.db);
    let asked = 0;
    const count = async () => {
      asked = 0;
      const { employees } = await evaluateOrgMonth(b.db, s, 2026, 10);
      return [employees.length, asked];
    };
    b.db.query = ((...a: Parameters<typeof real>) => (asked++, real(...a))) as typeof b.db.query;
    try {
      const [few, before] = await count();
      for (let i = 0; i < 30; i++) await b.entry(await b.addUser('employee', `Mehr ${i}`, {}, owner), '2026-10-05', '08:00', '16:30', 30);
      const [many, after] = await count();
      expect(many).toBe(few + 30);
      expect(before).toBeGreaterThan(5);
      expect(after).toBeLessThan(before + 10); // answers do not always arrive together, so a few more are fine
    } finally {
      b.db.query = real as typeof b.db.query;
    }
  });
});

describe('the collecting itself', () => {
  const db = { query: async () => ({ rows: [] }) } as unknown as DbClient;

  it('sends the same question once, and different ones apart', async () => {
    const asked: Array<[string[], number]> = [];
    const read = perPerson(async (_: DbClient, ids: string[], factor: number) => (asked.push([ids, factor]), ids.map((id) => ({ id, value: Number(id) * factor }))), (r) => r.id);
    const out = await together(db, ['1', '2', '3', '2'], async (d, id) => (await read(d, id, id === '3' ? 100 : 10))[0].value);
    expect(out).toEqual([10, 20, 300, 20]);
    expect(asked).toEqual([[['1', '2'], 10], [['3'], 100]]);
    await read(db, '7', 10);
    expect(asked.at(-1)).toEqual([['7'], 10]);
  });

  it('reads again when somebody asks later, so nothing old is handed out', async () => {
    let state = 0;
    const read = perPerson(async (_: DbClient, ids: string[]) => ids.map((id) => ({ id, state })), (r) => r.id);
    const out = await together(db, ['1', '2'], async (d, id) => {
      const before = (await read(d, id))[0].state;
      state = 1;
      return [before, (await read(d, id))[0].state];
    });
    expect(out).toEqual([[0, 1], [0, 1]]);
  });

  it('gives a failure to everybody who asked, and nothing for unknown people', async () => {
    const read = perPerson(async (_: DbClient, ids: string[], ok: boolean) => {
      if (!ok) throw new Error('Datenbank weg');
      return ids.filter((id) => id !== '2').map((id) => ({ id }));
    }, (r) => r.id);
    const failed = await together(db, ['1', '2'], (d, id) => read(d, id, false).then(() => 'ok', (e: Error) => e.message));
    expect(failed).toEqual(['Datenbank weg', 'Datenbank weg']);
    await expect(together(db, ['1', '2'], (d, id) => read(d, id, false))).rejects.toThrow('Datenbank weg');
    expect(await together(db, ['1', '2'], (d, id) => read(d, id, true))).toEqual([[{ id: '1' }], []]);
  });

  it('works through long lists in parts and keeps the order', async () => {
    const sizes: number[] = [];
    const read = perPerson(async (_: DbClient, ids: string[]) => (sizes.push(ids.length), ids.map((id) => ({ id }))), (r) => r.id);
    const ids = Array.from({ length: 250 }, (_, i) => String(i));
    expect((await together(db, ids, async (d, id) => (await read(d, id))[0].id))).toEqual(ids);
    expect(sizes).toEqual([100, 100, 50]);
  });
});
