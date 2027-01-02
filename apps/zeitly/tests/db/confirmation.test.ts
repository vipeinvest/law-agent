import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as orgRoute from '@/app/api/admin/org/route';
import * as usersRoute from '@/app/api/admin/users/route';
import * as entries from '@/app/api/entries/route';
import * as entryById from '@/app/api/entries/[id]/route';
import * as journal from '@/app/api/export/journal/route';
import * as periods from '@/app/api/periods/route';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let admin: string;
let manager: string;
beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Manu Admin');
  manager = await b.addUser('manager', 'Nina Leitung');
});
afterAll(async () => {
  await b.close();
});

const RECORDS = 'Nach der Bestätigung geändert';
const FIGURES = 'seit der Bestätigung neu berechnet';
const period = (body: Record<string, unknown>) => b.call(periods.POST, { body: { year: 2026, month: 11, ...body } });

interface Case {
  user: string;
  /** 3.11. 08:00–10:00, 10:00–12:00, 12:30–16:30 and 5.11. 08:00–16:00 */
  ids: string[];
  patch(id: string, body: Record<string, unknown>): Promise<void>;
  add(body: Record<string, unknown>): Promise<string>;
}

/** The employee confirms November, then `change` happens, then the manager approves. */
async function confirmed(name: string, change: (c: Case) => Promise<unknown>, employment: Record<string, unknown> = {}) {
  const user = await b.addUser('employee', name, { startDate: '2026-11-01', ...employment }, manager);
  const ids = [await b.entry(user, '2026-11-03', '08:00', '10:00'), await b.entry(user, '2026-11-03', '10:00', '12:00'), await b.entry(user, '2026-11-03', '12:30', '16:30'), await b.entry(user, '2026-11-05', '08:00', '16:00', 30)];
  await b.as(user);
  expect((await period({ action: 'submit', note: 'Nur ein Teil gebucht' })).status).toBe(200);
  await b.as(manager);
  await change({
    user,
    ids,
    async patch(id, body) {
      expect((await b.call(entryById.PATCH, { method: 'PATCH', params: { id }, body })).status).toBe(200);
    },
    async add(body) {
      const r = await b.call(entries.POST, { body: { userId: user, breakMinutes: 0, ...body } });
      expect(r.status).toBe(201);
      return r.body.entry?.id ?? r.body.id;
    },
  });
  const read = async () => evaluateUserMonth(b.db, await b.org(), await b.user(user), 2026, 11);
  const before = await read();
  await b.as(manager);
  expect((await period({ action: 'approve', gapsSeen: true, userId: user })).status).toBe(200);
  const after = await read();
  await b.as(admin);
  const pdf = await pdfText(new Uint8Array(await (await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=11&userId=${user}` })).res.arrayBuffer()));
  expect(pdf).toContain(`Elektronisch bestätigt durch ${name}`);
  // the note is the same before and after the approval
  expect([after.changedAfterSubmission, after.recalculatedAfterSubmission]).toEqual([before.changedAfterSubmission, before.recalculatedAfterSubmission]);
  expect(pdf.includes(RECORDS)).toBe(after.changedAfterSubmission);
  expect(pdf.includes(FIGURES)).toBe(after.recalculatedAfterSubmission);
  return { records: after.changedAfterSubmission, figures: after.recalculatedAfterSubmission };
}

const RECORDS_ONLY = { records: true, figures: false };
const NOTHING = { records: false, figures: false };

describe('bookings and absences changed after the confirmation', () => {
  it('nothing changed: nothing noted', async () => {
    expect(await confirmed('Bert Gleich', async () => undefined)).toEqual(NOTHING);
  });
  it('times in the middle of the day', async () => {
    expect(
      await confirmed('Bert Mitte', async ({ ids, patch }) => {
        await patch(ids[1], { end: '11:30' });
        await patch(ids[2], { start: '12:00' });
      }),
    ).toEqual(RECORDS_ONLY);
  });
  it.each([
    ['Ort', { location: 'remote' }],
    ['Notiz', { note: 'vom Chef geändert' }],
    ['Reise', { type: 'travel' }],
  ])('%s', async (name, body) => {
    expect(await confirmed(`Bert ${name}`, ({ ids, patch }) => patch(ids[3], body))).toEqual(RECORDS_ONLY);
  });
  it('on-call time within the working day', async () => {
    expect(await confirmed('Bert Bereit', ({ add }) => add({ date: '2026-11-05', start: '10:00', end: '14:00', type: 'oncall', location: 'office' }))).toEqual(RECORDS_ONLY);
  });
  it('an absence on a day without target hours', async () => {
    expect(await confirmed('Bert Krank', async ({ user }) => expect((await b.call(absences.POST, { body: { userId: user, dateFrom: '2026-11-07', dateTo: '2026-11-07', type: 'sick' } })).status).toBe(201))).toEqual(RECORDS_ONLY);
  });
  it('a change that was taken back leaves no note', async () => {
    expect(
      await confirmed('Bert Zurueck', async ({ ids, patch }) => {
        await patch(ids[3], { end: '15:00' });
        await patch(ids[3], { end: '16:00' });
      }),
    ).toEqual(NOTHING);
  });
});

describe('only the calculation changed after the confirmation', () => {
  const hours = (weeklyMinutes: number) => async ({ user }: Case) => {
    await b.as(admin);
    const { employment } = await b.user(user);
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: user, employment: { ...employment, weeklyMinutes } } })).status).toBe(200);
  };
  it('another contract', async () => {
    expect(await confirmed('Vera Vertrag', hours(1800))).toEqual({ records: false, figures: true });
  });
  it('another holiday rule', async () => {
    expect(
      await confirmed('Vera Regel', async () => {
        await b.as(admin);
        expect((await b.call(orgRoute.PATCH, { method: 'PATCH', body: { rules: { extraHolidays: { '11-10': 1 } } } })).status).toBe(200);
      }),
    ).toEqual({ records: false, figures: true });
    await b.db.query(`update zt_orgs set settings = '{"normalWeeklyMinutes":2400}' where id = $1`, [b.orgId]);
  });
  it('contract and a booking: both are named', async () => {
    expect(
      await confirmed('Vera Beides', async (c) => {
        await c.patch(c.ids[3], { end: '15:00' });
        await hours(1800)(c);
      }),
    ).toEqual({ records: true, figures: true });
  });
});

it('months submitted before the bookings were remembered are compared by day', async () => {
  const forget = (user: string) => b.db.query(`update zt_periods set summary = summary - 'records' where user_id = $1`, [user]);
  expect(await confirmed('Alma Alt', ({ user }) => forget(user))).toEqual(NOTHING);
  expect(
    await confirmed('Alma Altvertrag', async ({ user }) => {
      await forget(user);
      await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [user]);
    }),
  ).toEqual({ records: false, figures: true });
  expect(
    await confirmed('Alma Altbuchung', async ({ user, ids, patch }) => {
      await forget(user);
      await patch(ids[3], { end: '15:00' });
    }),
  ).toEqual(RECORDS_ONLY);
});
