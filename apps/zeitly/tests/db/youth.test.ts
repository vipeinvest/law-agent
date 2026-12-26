import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as usersApi from '@/app/api/admin/users/route';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import type { Replacement } from '@/lib/replacement';
import type { PublishCheck } from '@/lib/roster';

/** The limits under 18 count when the week is planned and when somebody is looked for, not only in the month. */
let b: Bench;
let boss: string, lena: string, max: string;
const MON = '2027-02-01';

const post = (body: Record<string, unknown>) => b.call(shiftsApi.POST, { body });
const shift = async (user: string | null, date: string, start: string, end: string, breakMinutes = 30) =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location) values ($1,$2,$3,$4,$5,$6,'office') returning id`, [b.orgId, user, date, start, end, breakMinutes])).rows[0].id;
const checks = async (user: string) => ((await post({ action: 'check', monday: MON })).body.checks as PublishCheck[]).find((c) => c.userId === user)?.violations.map((v) => `${v.date.slice(8)} ${v.code}`);
const employment = async (id: string) => (await b.user(id)).employment as { birthDate?: string | null };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-01T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  lena = await b.addUser('employee', 'Lena Lehrling', { birthDate: '2010-01-15' }, boss);
  max = await b.addUser('employee', 'Max Erwachsen', {}, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences']) await b.db.query(`delete from ${t}`);
  await b.as(boss);
});

describe('people under 18 in the roster', () => {
  it('publishing a week names what is not allowed for them', async () => {
    for (const u of [lena, max]) {
      await shift(u, '2027-02-02', '13:00', '21:30');
      await shift(u, '2027-02-03', '08:30', '14:30', 0);
    }
    expect(await checks(lena)).toEqual(['02 YOUTH_NIGHT', '03 YOUTH_BREAK', '03 YOUTH_REST']);
    expect(await checks(max)).toEqual([]);
  });

  it('days at vocational school count for the week', async () => {
    for (const d of ['01', '02', '03', '04']) await shift(lena, `2027-02-${d}`, '08:00', '17:00');
    expect(await checks(lena)).not.toContain('07 YOUTH_WEEKLY');
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-05','2027-02-05','training','approved')`, [b.orgId, lena]);
    expect(await checks(lena)).toContain('07 YOUTH_WEEKLY');
  });

  it('days at vocational school count when somebody is looked for, too', async () => {
    for (const d of ['01', '02', '03', '04']) await shift(lena, `2027-02-${d}`, '08:00', '16:30');
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-05','2027-02-05','training','approved')`, [b.orgId, lena]);
    const id = await shift(null, '2027-02-06', '08:00', '16:30');
    const { candidates } = (await post({ action: 'candidates', id })).body as Replacement;
    expect(candidates.find((c) => c.userId === lena)).toMatchObject({ fit: 'ask', reasons: [expect.stringContaining('48:00 h in der Woche samt Berufsschule')] });
  });

  it('are not offered a shift they may not work, whoever had it', async () => {
    const fit = async (id: string) => {
      const r = (await post({ action: 'candidates', id })).body as Replacement;
      return { problems: r.shift.problems, of: Object.fromEntries(r.candidates.map((c) => [c.name, [c.fit, ...c.reasons]])) };
    };
    const night = await fit(await shift(null, '2027-02-02', '18:00', '01:00'));
    expect(night.of['Max Erwachsen']).toEqual(['ok']);
    expect(night.of['Lena Lehrling']).toEqual(['no', 'Unter 18: Arbeit zwischen 23:00 und 4:00 Uhr ist grundsätzlich nicht erlaubt. (KJBG § 17)']);
    const evening = await fit(await shift(null, '2027-02-03', '17:00', '21:00', 0));
    expect(evening.of['Lena Lehrling'][0]).toBe('ask');
    // what was wrong for Lena is nothing against the shift itself
    const hers = await fit(await shift(lena, '2027-02-04', '18:00', '23:30', 0));
    expect(hers.problems).toEqual([]);
    expect(hers.of['Max Erwachsen']).toEqual(['ok']);
  });
});

describe('the date of birth', () => {
  it('is kept for people under 18 only, and an old form does not remove it', async () => {
    const save = async (id: string, birthDate?: string | null) => {
      const r = await b.call(usersApi.PATCH, { body: { id, employment: { ...DEFAULT_EMPLOYMENT, ...(birthDate === undefined ? {} : { birthDate }) } } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (await employment(id)).birthDate;
    };
    expect(await save(max, '1990-05-01')).toBe(null);
    expect(await save(max, '2009-06-01')).toBe('2009-06-01');
    expect(await save(max)).toBe('2009-06-01');
    vi.setSystemTime('2027-08-01T05:00:00Z');
    expect(await save(max, '2009-06-01')).toBe('2009-06-01'); // months before the birthday still need it
    expect(await save(max, null)).toBe(null);
    vi.setSystemTime('2027-02-01T05:00:00Z');
  });
});
