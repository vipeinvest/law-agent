import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as orgApi from '@/app/api/admin/org/route';
import { checkWeek } from '@/lib/roster';
import { showsTeamRoster, teamWeek } from '@/lib/team-roster';

/** Colleagues see who works when, if the company wants it, and nothing else about each other. */
let b: Bench;
let boss: string, eva: string, max: string, ina: string, pay: string;
const MON = '2027-03-01';
const set = (teamRoster: string) => b.call(orgApi.PATCH, { body: { teamRoster } });
const seen = async (who: string, week = MON) => {
  const r = await teamWeek(b.db, await b.org(), await b.user(who), week);
  return r.days.flatMap((d) => d.shifts.map((x) => `${d.date.slice(5)} ${x.name.split(' ')[0]}${x.own ? '*' : ''} ${x.start}`));
};
const shift = (user: string, date: string, start: string, status = 'published', published: unknown = null) =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, published, note) values ($1,$2,$3,$4,'18:00',30,'office',$5,$6,'privat')`, [b.orgId, user, date, start, status, published ? JSON.stringify(published) : null]);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-03T09:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Olga Oben');
  [eva, max, ina] = [await b.addUser('employee', 'Eva Eins'), await b.addUser('employee', 'Max Zwei'), await b.addUser('employee', 'Ina Lager')];
  pay = await b.addUser('payroll', 'Paul Payroll');
  const { rows } = await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,'Service') returning id`, [b.orgId]);
  await b.db.query(`update zt_users set department_id = $1 where id = any($2::uuid[])`, [rows[0].id, [eva, max]]);
  await shift(eva, '2027-03-02', '09:00');
  await shift(max, '2027-03-02', '08:00');
  await shift(ina, '2027-03-02', '07:00');
  await shift(max, '2027-03-04', '08:00', 'draft');
  // moved since it was published: colleagues see what Max knows
  await shift(max, '2027-03-06', '12:00', 'draft', { userId: max, date: '2027-03-05', start: '10:00', end: '18:00', breakMinutes: 30, location: 'office', projectId: null, note: null });
  await shift(eva, '2027-03-04', '09:00');
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-03-04','2027-03-04','sick','approved')`, [b.orgId, eva]);
  await b.as(boss);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

describe('the plan of the team', () => {
  it('is closed until the company opens it, and never open for payroll', async () => {
    await expect(seen(eva)).rejects.toThrow('Nicht gefunden');
    expect(await showsTeamRoster(b.db, await b.org(), await b.user(eva))).toBe(false);
    expect((await set('everyone')).status).toBe(400);
    await set('all');
    expect(await showsTeamRoster(b.db, await b.org(), await b.user(eva))).toBe(true);
    await expect(seen(pay)).rejects.toThrow('Nicht gefunden');
  });
  it('shows the published version without anybody who is off', async () => {
    await set('all');
    expect(await seen(eva)).toEqual(['03-02 Ina 07:00', '03-02 Max 08:00', '03-02 Eva* 09:00', '03-05 Max 10:00']);
    expect(JSON.stringify(await teamWeek(b.db, await b.org(), await b.user(eva), MON))).not.toContain('privat');
  });
  it('is over with the last day of work, for the person and for their shifts', async () => {
    await set('all');
    const last = (id: string, day: string | null) => b.db.query(`update zt_users set employment = employment || jsonb_build_object('endDate', $2::text) where id = $1`, [id, day]);
    await last(max, '2027-03-04');
    expect((await seen(eva)).filter((x) => x.includes('Max'))).toEqual(['03-02 Max 08:00']);
    expect(await showsTeamRoster(b.db, await b.org(), await b.user(max))).toBe(true);
    await last(max, '2027-03-02');
    expect(await showsTeamRoster(b.db, await b.org(), await b.user(max))).toBe(false);
    await expect(seen(max)).rejects.toThrow('Nicht gefunden');
    await last(max, null);
  });
  it('can end at the department', async () => {
    await set('department');
    expect(await seen(eva)).toEqual(['03-02 Max 08:00', '03-02 Eva* 09:00', '03-05 Max 10:00']);
    expect(await seen(ina)).toEqual(['03-02 Ina* 07:00']);
  });
  it('does not go back to weeks that are over', async () => {
    expect((await teamWeek(b.db, await b.org(), await b.user(eva), '2027-02-10')).monday).toBe(MON);
  });
});

describe('the check of the plan where weekend work is allowed', () => {
  it('knows that a rest across Sunday already belongs to the week before', async () => {
    await b.call(orgApi.PATCH, { body: { rules: { weekendWork: true } } });
    const ida = await b.addUser('employee', 'Ida Immer');
    // off on the 5th and on the 11th and 12th of April only, the 5th without 36 hours
    await shift(ida, '2027-04-04', '15:00');
    await b.db.query(`update zt_shifts set end_time = '23:30' where user_id = $1`, [ida]);
    for (const d of ['06', '07', '08', '09', '10', '13', '14', '15', '16', '17', '18', '19']) await shift(ida, `2027-04-${d}`, d === '06' ? '07:00' : '10:00');
    const found = async (monday: string) => (await checkWeek(b.db, await b.session(boss), monday)).find((c) => c.userId === ida)!.violations.filter((v) => v.code.includes('REST')).map((v) => `${v.date} ${v.code}`);
    expect(await found('2027-04-05')).toEqual([]);
    expect(await found('2027-04-12')).toEqual(['2027-04-18 WEEKEND_REST_SHORT']);
  });
  it('offers the rules for restaurants and for shifts only where they take a finding away', async () => {
    const helps = async (birthDate: string, date: string, start: string, end: string) => {
      const id = await b.addUser('employee', `Jugend ${birthDate} ${start}`, { birthDate });
      await shift(id, date, start);
      await b.db.query(`update zt_shifts set end_time = $2 where user_id = $1`, [id, end]);
      const found = (await checkWeek(b.db, await b.session(boss), date === '2027-05-09' ? '2027-05-03' : '2027-05-10')).find((c) => c.userId === id)!;
      expect(found.violations.some((v) => /^YOUTH_(NIGHT|SUNDAY)$/.test(v.code))).toBe(true);
      return [found.hospitality, found.youthShifts];
    };
    expect(await helps('2010-02-01', '2027-05-11', '18:00', '22:00')).toEqual([true, true]);
    expect(await helps('2010-02-01', '2027-05-11', '19:00', '23:00')).toEqual([true, undefined]);
    expect(await helps('2010-02-01', '2027-05-09', '10:00', '14:00')).toEqual([true, undefined]);
    // before six in the morning, or at 15, it changes nothing
    expect(await helps('2010-02-01', '2027-05-11', '05:00', '09:00')).toEqual([undefined, undefined]);
    expect(await helps('2011-08-01', '2027-05-11', '18:00', '21:00')).toEqual([undefined, undefined]);
  });
});
