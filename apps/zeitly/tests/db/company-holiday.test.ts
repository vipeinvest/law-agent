import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as single from '@/app/api/absences/[id]/route';
import * as api from '@/app/api/admin/company-holiday/route';
import { companyHolidays, type HolidayPerson } from '@/lib/company-holiday';
import { vacationYear } from '@/lib/vacation';

let b: Bench;
let boss: string, nina: string, max: string, eva: string, paul: string, other: string, lohn: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss');
  nina = await b.addUser('manager', 'Nina Lead');
  lohn = await b.addUser('payroll', 'Lena Lohn');
  max = await b.addUser('employee', 'Max Muster', {}, nina);
  eva = await b.addUser('employee', 'Eva Ende', { endDate: '2026-12-29' }, nina);
  paul = await b.addUser('employee', 'Paul Plan', { recordsTime: false }, nina);
  other = await b.addUser('employee', 'Otto Anders');
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_notices', 'zt_absences', 'zt_shifts', 'zt_periods', 'zt_vacation_bookings', 'zt_mail_log', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.as(boss);
});

// Thursday 24 December to Wednesday 6 January: 25, 26 December, 1 and 6 January are holidays
const [FROM, TO] = ['2026-12-24', '2027-01-06'];
const preview = async (from = FROM, to = TO): Promise<Record<string, HolidayPerson>> => Object.fromEntries((await b.call(api.GET, { method: 'GET', url: `/x?from=${from}&to=${to}` })).body.people.map((p: HolidayPerson) => [p.name, p]));
const enter = (userIds: string[], more: object = {}) => b.call(api.POST, { body: { id: randomUUID(), from: FROM, to: TO, userIds, agreed: true, ...more } });
const undo = (id: string, notice: string | null = null) => b.call(api.DELETE, { method: 'DELETE', body: { id, notice } });
const absence = (user: string, from: string, to: string, more: { type?: string; status?: string; half?: boolean } = {}) =>
  b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,$3,$4,$5,$6,$7)`, [b.orgId, user, from, to, more.type ?? 'vacation', more.status ?? 'approved', more.half ?? false]);
const of = async (user: string) => (await b.db.query<{ date_from: string; date_to: string; type: string; status: string }>(`select * from zt_absences where user_id = $1 and deleted_at is null order by date_from`, [user])).rows.map((a) => `${a.date_from} ${a.date_to} ${a.type} ${a.status}`);
const close = (user: string, year: number, month: number, status = 'approved') => b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, snapshot) values ($1,$2,$3,$4,$5,'{}')`, [b.orgId, user, year, month, status]);
const start = (user: string, date: string, days: number) => b.db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days) values ($1,$2,'start',$3,$4)`, [b.orgId, user, date, days]);

describe('company holiday', () => {
  it('counts working days only and says what is left per year, as the account does afterwards', async () => {
    await start(max, '2026-12-01', 10);
    const p = await preview();
    // half of the 24th, 28, 29, 30, half of the 31st December; 4, 5 January
    expect(p['Max Muster']).toMatchObject({ status: 'open', days: 6, partly: false, noStart: false });
    expect(p['Eva Ende']).toMatchObject({ days: 2.5 }); // her last day is the 29th
    expect(p['Paul Plan']).toMatchObject({ status: 'open', days: 6 }); // no time recorded, but vacation
    expect((await enter([max, eva])).body).toMatchObject({ count: 2, skipped: [] });
    expect(await of(max)).toEqual([`${FROM} ${TO} vacation approved`]);
    expect(await of(eva)).toEqual([`${FROM} 2026-12-29 vacation approved`]);
    const [org, user] = [await b.org(), await b.user(max)];
    for (const l of p['Max Muster'].left) expect((await vacationYear(b.db, org, user, l.year, '2026-12-01')).left).toBe(l.days);
    expect(p['Max Muster'].left[0]).toEqual({ year: 2026, days: 6 });
  });

  it('leaves days alone on which somebody is off already', async () => {
    await absence(max, '2026-12-28', '2026-12-29', { type: 'sick' });
    await absence(paul, '2026-12-20', '2027-01-10', { status: 'requested' });
    await absence(other, '2026-12-24', '2026-12-24', { half: true });
    await absence(eva, FROM, TO, { status: 'rejected' });
    const p = await preview();
    expect(p['Max Muster']).toMatchObject({ days: 4, partly: true, requested: false });
    expect(p['Paul Plan']).toMatchObject({ status: 'away', days: 0, requested: true });
    expect(p['Otto Anders']).toMatchObject({ days: 5.5, partly: true });
    const r = await enter([max, paul, other, eva]);
    expect(r.body).toMatchObject({ count: 3, skipped: ['Paul Plan'] });
    expect(await of(max)).toEqual(['2026-12-24 2026-12-27 vacation approved', '2026-12-28 2026-12-29 sick approved', `2026-12-30 ${TO} vacation approved`]);
    expect(await of(paul)).toEqual(['2026-12-20 2027-01-10 vacation requested']);
    // nothing is left to enter
    expect((await enter([max, paul])).status).toBe(409);
  });

  it('points out who has too little vacation, and enters it when that is agreed', async () => {
    await start(max, '2026-12-01', 2);
    const p = await preview();
    expect(p['Max Muster']).toMatchObject({ status: 'short', left: [{ year: 2026, days: -2 }, { year: 2027 }] });
    // somebody who became short after the page was shown is left out
    expect((await enter([max, paul])).body).toMatchObject({ count: 1, skipped: ['Max Muster'] });
    expect((await enter([max], { shortIds: [max] })).body.count).toBe(1);
  });

  it('looks at the next year, which starts with what is left', async () => {
    await start(max, '2026-12-01', 4);
    await absence(max, '2027-07-01', '2027-08-06');
    const [org, user] = [await b.org(), await b.user(max)];
    const next = (await vacationYear(b.db, org, user, 2027, '2026-12-01')).left;
    expect(next).toBe(2);
    const p = (await preview('2026-12-28', '2026-12-30'))['Max Muster'];
    expect(p).toMatchObject({ status: 'short', left: [{ year: 2026, days: 1 }, { year: 2027, days: -1 }] });
    await enter([max], { from: '2026-12-28', to: '2026-12-30', shortIds: [max] });
    expect((await vacationYear(b.db, org, user, 2027, '2026-12-01')).left).toBe(-1);
  });

  it('days before the account starts are part of its number', async () => {
    await start(max, '2027-08-01', 10);
    const p = (await preview('2027-07-26', '2027-08-03'))['Max Muster'];
    expect(p).toMatchObject({ status: 'open', days: 7, left: [{ year: 2027, days: 8 }] });
  });

  it('takes the free half of a day', async () => {
    await absence(max, '2026-12-28', '2026-12-28', { half: true });
    expect((await preview('2026-12-28', '2026-12-28'))['Max Muster']).toMatchObject({ status: 'open', days: 0.5 });
    await enter([max], { from: '2026-12-28', to: '2026-12-29' });
    expect((await b.db.query(`select date_from, half_day from zt_absences where user_id = $1 order by date_from, half_day`, [max])).rows).toEqual([
      { date_from: '2026-12-28', half_day: true },
      { date_from: '2026-12-28', half_day: true },
      { date_from: '2026-12-29', half_day: false },
    ]);
  });

  it('with a roster, counts what the account counts', async () => {
    const rosa = await b.addUser('employee', 'Rosa Plan', { targetMode: 'plan' });
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,'2027-02-06','08:00','16:00','published')`, [b.orgId, rosa]);
    await absence(rosa, '2027-02-05', '2027-02-05');
    const p = (await preview('2027-02-01', '2027-02-04'))['Rosa Plan'];
    await enter([rosa], { from: '2027-02-01', to: '2027-02-04' });
    expect((await vacationYear(b.db, await b.org(), await b.user(rosa), 2027, '2026-12-01')).left).toBe(p.left[0].days);
    await b.db.query(`update zt_users set active = false where id = $1`, [rosa]);
  });

  it('leaves out closed months, and people without a working day', async () => {
    await close(max, 2026, 12);
    await close(eva, 2026, 11);
    const p = await preview();
    expect(p['Max Muster'].status).toBe('closed');
    expect(p['Eva Ende'].status).toBe('open');
    expect((await preview('2027-01-04', '2027-01-05'))['Eva Ende'].status).toBe('none');
    expect((await preview('2027-01-04', '2027-01-05'))['Max Muster'].status).toBe('open');
    expect((await enter([max, eva])).body).toMatchObject({ count: 1, skipped: ['Max Muster'] });
  });

  it('needs the agreement and a sensible period', async () => {
    expect((await enter([max], { agreed: false })).status).toBe(400);
    expect((await enter([])).status).toBe(400);
    expect((await enter([max], { to: '2026-12-01' })).status).toBe(400);
    expect((await enter([max], { to: '2027-12-24' })).status).toBe(400);
    expect((await b.call(api.GET, { method: 'GET', url: '/x?from=2026-12-24' })).status).toBe(400);
    expect(await of(max)).toEqual([]);
  });

  it('managers enter it for their team, not for themselves or others', async () => {
    await b.as(nina);
    const p = await preview();
    expect(Object.keys(p).sort()).toEqual(['Eva Ende', 'Max Muster', 'Nina Lead', 'Paul Plan']);
    expect(p['Nina Lead'].status).toBe('own');
    expect((await enter([max, other])).status).toBe(404);
    expect((await enter([max, nina])).body).toMatchObject({ count: 1, skipped: ['Nina Lead'] });
    for (const who of [max, lohn]) {
      await b.as(who);
      expect((await enter([max])).status).toBe(401);
      expect((await b.call(api.GET, { method: 'GET', url: `/x?from=${FROM}&to=${TO}` })).status).toBe(401);
      expect((await undo(randomUUID())).status).toBe(401);
    }
  });

  it('is there once when it is sent twice', async () => {
    const id = randomUUID();
    const first = (await enter([max, eva], { id, tell: true })).body;
    expect(first.told).toBe(2);
    expect((await enter([max, eva], { id, tell: true })).body).toEqual(first);
    expect(await of(max)).toHaveLength(1);
    expect((await b.db.query(`select 1 from zt_notices`)).rows).toHaveLength(1);
    // taken back meanwhile, a late repeat does not claim it is entered
    expect((await undo(id)).body.count).toBe(2);
    expect((await undo(id)).body.count).toBe(2);
    expect((await enter([max, eva], { id })).status).toBe(409);
  });

  it('taken back, the first notice is no longer shown', async () => {
    const id = randomUUID();
    const unread = async (who: string) => (await b.db.query<{ title: string }>(`select title from zt_notices n join zt_notice_recipients r on r.notice_id = n.id where r.user_id = $1 and n.withdrawn_at is null order by title`, [who])).rows.map((x) => x.title);
    await enter([max, other], { id, tell: true });
    await b.as(nina);
    await undo(id, randomUUID());
    expect(await unread(max)).toEqual(['Betriebsurlaub zurückgenommen']);
    expect(await unread(other)).toEqual(['Betriebsurlaub']);
    // the entry of one person taken out by hand
    await b.as(boss);
    const mine = (await b.db.query<{ id: string }>(`select id from zt_absences where user_id = $1 and deleted_at is null`, [other])).rows[0].id;
    expect((await b.call(single.DELETE, { method: 'DELETE', params: { id: mine } })).status).toBe(200);
    expect(await unread(other)).toEqual([]);
  });

  it('what was rejected since, and what a manager cannot take back, is not part of it', async () => {
    const id = randomUUID();
    await enter([max, eva, nina], { id });
    await b.db.query(`update zt_absences set status = 'rejected' where user_id = $1`, [eva]);
    await b.as(nina);
    expect(await companyHolidays(b.db, await b.session(nina))).toMatchObject([{ people: 1 }]);
    expect((await undo(id)).body).toMatchObject({ count: 1, left: [] });
    expect(await companyHolidays(b.db, await b.session(nina))).toEqual([]);
    expect(await of(nina)).toHaveLength(1);
    expect(await of(eva)).toHaveLength(1);
  });

  it('tells the people, to be confirmed as read', async () => {
    const r = await enter([max, eva, boss], { tell: true });
    expect(r.body).toMatchObject({ count: 3, told: 2 }); // nobody writes to themselves
    expect(await preview()).not.toHaveProperty('Lena Lohn');
    const { rows } = await b.db.query<{ title: string; body: string; n: number }>(`select title, body, (select count(*)::int from zt_notice_recipients where notice_id = n.id) as n from zt_notices n`);
    expect(rows).toEqual([{ title: 'Betriebsurlaub', body: expect.stringContaining('Vom 24.12.2026 bis 6.1.2027 ist Betriebsurlaub.'), n: 2 }]);
    await vi.waitFor(async () => expect((await b.db.query(`select 1 from zt_notice_recipients where mail = 'open'`)).rows).toHaveLength(0));
  });

  it('counts the shifts that nobody would work', async () => {
    const plan = (user: string, date: string, published: boolean) => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'08:00','16:00',$4)`, [b.orgId, user, date, published ? 'published' : 'draft']);
    await plan(max, '2026-12-28', true);
    await plan(max, '2026-12-29', false);
    await plan(max, '2027-01-08', true);
    expect((await preview())['Max Muster'].shifts).toBe(1);
  });

  it('is taken back as a whole, other vacation stays', async () => {
    await absence(max, '2026-12-14', '2026-12-15');
    const id = randomUUID();
    await enter([max, eva, other], { id });
    expect(await companyHolidays(b.db, await b.session(boss))).toEqual([{ id, from: FROM, to: TO, people: 3 }]);
    // a manager sees and takes back the part of the team
    await b.as(nina);
    expect(await companyHolidays(b.db, await b.session(nina))).toMatchObject([{ people: 2 }]);
    await close(eva, 2026, 12);
    const notice = randomUUID();
    expect((await undo(id, notice)).body).toEqual({ count: 1, left: ['Eva Ende'], told: 1 });
    expect(await of(max)).toEqual(['2026-12-14 2026-12-15 vacation approved']);
    expect(await of(other)).toHaveLength(1);
    expect((await undo(id)).body).toMatchObject({ left: ['Eva Ende'] });
    await b.as(boss);
    expect((await undo(randomUUID())).body).toEqual({ count: 0, left: [], told: 0 });
    expect((await undo(id)).body).toMatchObject({ count: 1, left: ['Eva Ende'] });
    expect((await b.db.query(`select 1 from zt_audit_log where action = 'absence.delete'`)).rows).toHaveLength(2);
  });
});
