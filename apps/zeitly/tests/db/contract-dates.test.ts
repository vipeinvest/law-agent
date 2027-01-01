import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { DELETE, PATCH, POST, PUT } from '@/app/api/admin/contract-dates/route';
import * as users from '@/app/api/admin/users/route';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import { datesAhead, listContractDates, mailContractDates } from '@/lib/contract-dates';
import * as mail from '@/lib/mail';
import { runHousekeeping } from '@/lib/maintenance';
import { checkWeek } from '@/lib/roster';

/** Ends of trial periods and fixed terms: who hears of them, when, and how often. */
const mails = mail.getLastMails();
let b: Bench;
let boss: string, anna: string, nina: string, eva: string, office: string;
const TODAY = '2027-02-01'; // Monday

const save = async (body: object) => (await b.call(POST, { body: { userId: eva, lead: 14, ...body } })).status;
const list = (id = eva) => listContractDates(b.db, b.orgId, [id]);
const ahead = async (id: string, today = TODAY) => (await datesAhead(b.db, await b.session(id), today)).map((d) => `${d.name} ${d.label ?? d.kind} ${d.due}`);
const at = (day: string) => vi.setSystemTime(`${day}T05:00:00Z`);
const run = async (day: string) => {
  at(day);
  mails.length = 0;
  const r = await mailContractDates(b.db);
  return { ...r, to: mails.map((m) => m.to).sort() };
};
const email = async (id: string) => (await b.user(id)).email!;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T05:00:00Z`) });
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  anna = await b.addUser('admin', 'Anna Admin');
  nina = await b.addUser('manager', 'Nina Leitung');
  eva = await b.addUser('employee', 'Eva Frei', {}, nina);
  office = await b.addUser('payroll', 'Paula Lohn');
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
beforeEach(async () => {
  at(TODAY);
  await b.db.query(`delete from zt_contract_dates`);
  await b.as(boss);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('is entered by admins only, once for each kind, and not for a day that is over', async () => {
  for (const id of [nina, eva, office]) {
    await b.as(id);
    expect([401, 403]).toContain(await save({ kind: 'probation', due: '2027-02-10' }));
  }
  await b.as(anna);
  expect(await save({ kind: 'probation', due: '2027-01-31' })).toBe(400);
  expect(await save({ kind: 'probation', due: '2027-02-30' })).toBe(400);
  expect(await save({ kind: 'other', due: '2027-02-10' })).toBe(400);
  expect(await save({ kind: 'probation', due: '2027-02-10', userId: '00000000-0000-4000-8000-000000000000' })).toBe(404);
  expect(await save({ kind: 'probation', due: '2027-02-10' })).toBe(200);
  expect(await save({ kind: 'probation', due: '2027-02-28' })).toBe(409); // an old tab does not write over it
  expect(await save({ id: (await list())[0].id, kind: 'probation', due: '2027-02-28' })).toBe(200);
  expect(await save({ kind: 'probation', due: '2027-02-28', userId: office })).toBe(404);
  expect(await list()).toMatchObject([{ kind: 'probation', due: '2027-02-28', remindOn: '2027-02-14', done: false }]);
  const log = (await b.db.query<{ after: object }>(`select after from zt_audit_log where action = 'contract_date.set' order by id desc limit 1`)).rows[0].after;
  expect(log).toEqual({ kind: 'probation', due: '2027-02-28' });
});

it('shows whoever leads the team its trial periods and terms, and the rest only to admins', async () => {
  await save({ kind: 'probation', due: '2027-02-10' });
  await save({ kind: 'fixed_term', due: '2027-06-30', lead: 42 });
  await save({ kind: 'other', label: 'Dienstwagen', due: '2027-02-12' });
  await save({ kind: 'probation', due: '2027-02-11', userId: nina });
  expect(await ahead(boss)).toEqual(['Eva Frei probation 2027-02-10', 'Nina Leitung probation 2027-02-11', 'Eva Frei Dienstwagen 2027-02-12']);
  expect(await ahead(nina)).toEqual(['Eva Frei probation 2027-02-10']);
  expect(await ahead(nina, '2027-05-19')).toEqual(['Eva Frei probation 2027-02-10', 'Eva Frei fixed_term 2027-06-30']);
});

it('comes once by mail, on a working day, and again when the day changes', async () => {
  await save({ kind: 'probation', due: '2027-02-21' }); // from Sunday the 7th on
  await save({ kind: 'other', label: 'Dienstwagen', due: '2027-02-21' });
  expect((await run('2027-02-05')).sent).toBe(0);
  expect((await run('2027-02-07')).sent).toBe(0);
  const monday = await run('2027-02-08');
  expect(monday).toEqual({ sent: 3, failed: 0, to: [await email(boss), await email(anna), await email(nina)].sort() });
  expect(mails.find((m) => m.text.startsWith('Hallo Inge,'))!.text).toContain('• Eva Frei: Probezeit endet am 21.2.2027 (in 13 Tagen)\n• Eva Frei: Dienstwagen: 21.2.2027 (in 13 Tagen)');
  expect(mails.find((m) => m.text.startsWith('Hallo Nina,'))!.text).not.toContain('Dienstwagen');
  expect((await run('2027-02-09')).sent).toBe(0);
  const probation = (await list()).find((d) => d.kind === 'probation')!;
  expect(await save({ id: probation.id, kind: 'probation', due: '2027-02-22' })).toBe(200);
  expect((await run('2027-02-10')).sent).toBe(3);
  // put off without another day: it comes once more
  expect(await save({ id: probation.id, kind: 'probation', due: '2027-02-22', lead: 7 })).toBe(200);
  expect((await run('2027-02-11')).sent).toBe(0);
  expect((await run('2027-02-15')).sent).toBe(3);
  // sooner than it came anyway: nothing new
  expect(await save({ id: probation.id, kind: 'probation', due: '2027-02-22', lead: 14 })).toBe(200);
  expect(await save({ id: probation.id, kind: 'probation', due: '2027-02-22', lead: 7 })).toBe(200);
  expect((await run('2027-02-16')).sent).toBe(0);
});

it('leaves alone what is changed while the mails go out, and two runs send one each', async () => {
  await save({ kind: 'probation', due: '2027-02-10' });
  const [d] = await list();
  const real = mail.mailTo;
  let n = 0;
  const spy = vi.spyOn(mail, 'mailTo').mockImplementation(async (...a) => {
    if (!n++) await save({ id: d.id, kind: 'probation', due: '2027-03-31' });
    return real(...a);
  });
  expect((await run(TODAY)).sent).toBe(1);
  expect((await run('2027-03-17')).sent).toBe(3);
  await b.db.query(`update zt_contract_dates set told_to = '{}'`);
  n = 0;
  spy.mockImplementation(async (...a) => {
    if (!n++) await b.call(PATCH, { method: 'PATCH', body: { id: d.id, done: true } });
    return real(...a);
  });
  expect((await run('2027-03-18')).sent).toBe(1);
  spy.mockRestore();
  await b.db.query(`update zt_contract_dates set told_to = '{}', done_at = null`);
  mails.length = 0;
  await Promise.all([mailContractDates(b.db), mailContractDates(b.db)]);
  expect(mails.map((m) => m.to).sort()).toEqual([await email(boss), await email(anna), await email(nina)].sort());
});

it('waits for the day after a public holiday, and comes to oneself when there is no other admin', async () => {
  await save({ kind: 'other', label: 'Dienstwagen', due: '2027-02-10' });
  await b.db.query(`update zt_orgs set settings = settings || '{"extraHolidays":{"02-01":1}}' where id = $1`, [b.orgId]);
  expect((await run(TODAY)).sent).toBe(0);
  await b.db.query(`update zt_orgs set settings = settings - 'extraHolidays' where id = $1`, [b.orgId]);
  expect((await run(TODAY)).sent).toBe(2);
  await b.db.query(`delete from zt_contract_dates`);
  await save({ kind: 'fixed_term', due: '2027-02-10', userId: boss });
  expect(await ahead(boss)).toHaveLength(1);
  expect((await run(TODAY)).to).toEqual([await email(anna)]);
  await b.db.query(`update zt_contract_dates set told_to = '{}'`);
  await b.db.query(`update zt_users set role = 'manager' where id = $1`, [anna]);
  expect((await run(TODAY)).to).toEqual([await email(boss)]);
  await b.db.query(`update zt_users set role = 'admin' where id = $1`, [anna]);
});

it('belongs to one company, keeps its label out of the log, and goes when somebody only does payroll', async () => {
  const other = (await b.db.query<{ id: string }>(`insert into zt_orgs (name, slug) values ('Andere', 'andere') returning id`)).rows[0].id;
  const theirs = (await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role, employment) values ($1,'x@andere.test','Xaver','employee','{}') returning id`, [other])).rows[0].id;
  const id = (await b.db.query<{ id: string }>(`insert into zt_contract_dates (org_id, user_id, kind, label, due, remind_on) values ($1,$2,'other','Fremd','2027-02-10','2027-01-10') returning id`, [other, theirs])).rows[0].id;
  expect(await save({ kind: 'probation', due: '2027-02-10', userId: theirs })).toBe(404);
  expect((await b.call(PATCH, { method: 'PATCH', body: { id, done: true } })).status).toBe(404);
  await b.call(DELETE, { method: 'DELETE', body: { id } });
  expect((await b.db.query(`select done_at from zt_contract_dates where id = $1`, [id])).rows).toEqual([{ done_at: null }]);
  await b.db.query(`delete from zt_orgs where id = $1`, [other]);

  const paul = await b.addUser('employee', 'Paul Wechsel');
  await save({ kind: 'other', label: 'Geheimsache', due: '2027-02-10', userId: paul });
  const [d] = await list(paul);
  for (const done of [true, false]) await b.call(PATCH, { method: 'PATCH', body: { id: d.id, done } });
  const r = await b.call(users.PATCH, { method: 'PATCH', body: { id: paul, role: 'payroll' } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(await list(paul)).toEqual([]);
  const log = (await b.db.query(`select action, before, after from zt_audit_log where entity_id = $1 and action like 'contract_date.%' order by id`, [paul])).rows;
  expect(log).toHaveLength(4);
  expect(JSON.stringify(log)).not.toContain('Geheimsache');
});

it('is tried again when no mail went out', async () => {
  await save({ kind: 'probation', due: '2027-02-10' });
  const broken = vi.spyOn(mail, 'mailTo').mockResolvedValue(false);
  expect(await run(TODAY)).toMatchObject({ sent: 0, failed: 3 });
  broken.mockRestore();
  expect(await run('2027-02-02')).toMatchObject({ sent: 3, failed: 0 });
});

it('is tried again for whoever was not reached', async () => {
  await save({ kind: 'probation', due: '2027-02-10' });
  const real = mail.mailTo;
  const partly = vi.spyOn(mail, 'mailTo').mockImplementation(async (...a) => (a[1] === (await email(nina)) ? real(...a) : false));
  expect(await run(TODAY)).toMatchObject({ sent: 1, failed: 2 });
  partly.mockRestore();
  expect((await run('2027-02-02')).to).toEqual([await email(boss), await email(anna)].sort());
  expect((await run('2027-02-03')).sent).toBe(0);
});

it('is told after a weekend, but not weeks later', async () => {
  at('2027-02-05'); // Friday
  await save({ kind: 'fixed_term', due: '2027-02-07' });
  expect((await run('2027-02-08')).sent).toBe(3);
  expect(mails[0].text).toContain('Befristung war am 7.2.2027 zu Ende');
  await b.db.query(`update zt_contract_dates set told_to = '{}'`);
  expect((await run('2027-02-15')).sent).toBe(0);
  expect(await ahead(boss, '2027-02-15')).toHaveLength(1); // stays on the start page
});

it('is over once it is done or the last day is entered, and nobody hears of their own contract', async () => {
  await save({ kind: 'probation', due: '2027-02-10' });
  await save({ kind: 'probation', due: '2027-02-10', userId: anna });
  await save({ kind: 'other', label: 'Schlüssel', due: '2027-02-12' });
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-02-10"}' where id = $1`, [eva]);
  expect(await ahead(anna)).toEqual(['Eva Frei Schlüssel 2027-02-12']);
  expect(await run(TODAY)).toMatchObject({ to: [await email(boss), await email(anna)].sort() });
  expect(mails.find((m) => m.text.startsWith('Hallo Anna,'))!.text).not.toContain('Probezeit');
  const own = (await list(anna))[0].id;
  await b.as(anna);
  expect((await b.call(PATCH, { method: 'PATCH', body: { id: own, done: true } })).status).toBe(403);
  expect((await b.call(DELETE, { method: 'DELETE', body: { id: own } })).status).toBe(403);
  expect(await save({ kind: 'fixed_term', due: '2027-05-10', userId: anna })).toBe(403);
  await b.as(boss);
  await b.db.query(`delete from zt_contract_dates where kind = 'other'`);
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-02-11"}' where id = $1`, [eva]);
  expect(await ahead(anna)).toHaveLength(1);
  expect(await ahead(anna, '2027-02-12')).toEqual([]); // left in the meantime
  const [d] = await list();
  const done = (v: boolean) => b.call(PATCH, { method: 'PATCH', body: { id: d.id, done: v } });
  expect((await done(true)).status).toBe(200);
  expect(await ahead(anna)).toEqual([]);
  expect((await done(false)).status).toBe(200);
  expect(await ahead(anna)).toHaveLength(1);
  await done(true);
  await save({ kind: 'probation', due: '2027-02-20' });
  expect((await done(false)).status).toBe(409);
  expect((await b.call(DELETE, { method: 'DELETE', body: { id: d.id } })).status).toBe(200);
  expect((await done(false)).status).toBe(404);
  await b.db.query(`update zt_users set employment = employment - 'endDate' where id = $1`, [eva]);
});

it('comes with somebody new, and moves along with the first day', async () => {
  const add = (email: string, dates: object[], role = 'employee') => b.call(users.POST, { body: { email, name: 'Neu Neuer', role, employment: { ...DEFAULT_EMPLOYMENT, startDate: '2027-02-01' }, sendInvite: false, sendOnboarding: false, dates } });
  const r = await add('neu@firma.test', [{ kind: 'probation', due: '2027-02-28' }, { kind: 'fixed_term', due: '2027-07-31' }]);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.user.id;
  expect((await list(id)).map((d) => [d.kind, d.due, d.remindOn])).toEqual([['probation', '2027-02-28', '2027-02-14'], ['fixed_term', '2027-07-31', '2027-06-19']]);
  const moved = await b.call(users.PATCH, { method: 'PATCH', body: { id, employment: { ...r.body.user.employment, startDate: '2027-02-15' } } });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  expect((await list(id)).map((d) => d.due)).toEqual(['2027-03-14', '2027-07-31']);
  // also when it is taken out in between; a day that is long over leaves nothing behind
  const first = async (startDate: string | null) => {
    const { employment } = await b.user(id);
    const r2 = await b.call(users.PATCH, { method: 'PATCH', body: { id, employment: { ...employment, startDate } } });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
  };
  await first(null);
  const [kept] = await list(id);
  expect(await save({ id: kept.id, userId: id, kind: 'probation', due: kept.due, lead: 7 })).toBe(200);
  await first('2027-03-01');
  expect((await list(id)).map((d) => d.due)).toEqual(['2027-03-31', '2027-07-31']);
  await first('2026-03-01');
  expect((await list(id)).map((d) => d.due)).toEqual(['2027-07-31']);
  expect((await b.db.query(`select 1 from zt_audit_log where entity_id = $1 and action like 'contract_date.%'`, [id])).rows).toHaveLength(6);
  expect((await add('frueh@firma.test', [{ kind: 'fixed_term', due: '2027-02-01' }])).status).toBe(201);
  expect((await b.call(users.POST, { body: { email: 'spaet@firma.test', name: 'Spät Start', role: 'employee', employment: { ...DEFAULT_EMPLOYMENT, startDate: '2027-12-01' }, sendInvite: false, sendOnboarding: false, dates: [{ kind: 'fixed_term', due: '2027-02-28' }] } })).status).toBe(400);
  // an admin does not move their own along
  await save({ kind: 'probation', due: '2027-02-28', userId: anna });
  await b.db.query(`update zt_contract_dates set reckoned = '1m' where user_id = $1`, [anna]);
  await b.as(anna);
  const own = await b.user(anna);
  expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: anna, employment: { ...own.employment, startDate: '2026-01-01' } } })).status).toBe(200);
  expect((await list(anna)).map((d) => d.due)).toEqual(['2027-02-28']);
  await b.as(boss);
  const lohn = await add('lohn@firma.test', [{ kind: 'probation', due: '2027-02-28' }], 'payroll');
  expect(await list(lohn.body.user.id)).toEqual([]);
});

it('goes 90 days after it was done, or after somebody has left', async () => {
  vi.useRealTimers(); // the database goes by its own clock
  const put = (kind: string, due: string, done: string | null, user = eva) => b.db.query(`insert into zt_contract_dates (org_id, user_id, kind, label, due, remind_on, done_at) values ($1,$2,'other',$3,current_date - $4::int,current_date - $4::int,now() - $5::interval)`, [b.orgId, user, kind, due, done]);
  await put('old done', '200', '91 days');
  await put('new done', '200', '80 days');
  await put('open', '200', null);
  const held = await b.addUser('employee', 'Hanna Hold');
  await b.db.query(`update zt_users set retention_hold = 'Verfahren' where id = $1`, [held]);
  await put('held', '200', '91 days', held);
  const gone = await b.addUser('employee', 'Gerd Gegangen');
  await b.db.query(`update zt_users set active = false where id = $1`, [gone]);
  await put('left', '200', null, gone);
  await put('left lately', '20', null, gone);
  await runHousekeeping(b.db);
  expect((await b.db.query<{ label: string }>(`select label from zt_contract_dates order by label`)).rows.map((r) => r.label)).toEqual(['held', 'left lately', 'new done', 'open']);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T05:00:00Z`) });
});

it('a term becomes the last day of work, for several people at once', async () => {
  const [ida, udo] = [await b.addUser('employee', 'Ida Saison', { startDate: '2026-12-05' }, nina), await b.addUser('employee', 'Udo Saison', { startDate: '2026-12-05' }, nina)];
  for (const userId of [ida, udo]) expect(await save({ userId, kind: 'fixed_term', due: '2027-04-04' })).toBe(200);
  await save({ kind: 'probation', due: '2027-02-10' });
  await save({ userId: anna, kind: 'fixed_term', due: '2027-04-04' });
  const id = async (u: string) => (await list(u))[0].id;
  const leave = async (ids: string[]) => {
    const r = await b.call(PUT, { body: { ids } });
    return [r.status, r.body.done];
  };
  const end = async (u: string) => (await b.user(u)).employment?.endDate ?? null;
  const all = [await id(ida), await id(udo)];
  for (const who of [nina, ida]) {
    await b.as(who);
    expect([401, 403]).toContain((await leave(all))[0]);
  }
  // nobody enters the end of their own job, and a trial period is no term
  await b.as(anna);
  expect((await leave([await id(anna)]))[0]).toBe(403);
  expect(await leave([await id(eva)])).toEqual([200, 0]);
  expect(await leave(all)).toEqual([200, 2]);
  expect([await end(ida), await end(udo), await end(eva)]).toEqual(['2027-04-04', '2027-04-04', null]);
  expect(await ahead(boss, '2027-03-25')).toEqual(['Eva Frei probation 2027-02-10', 'Anna Admin fixed_term 2027-04-04']);
  const log = (await b.db.query<{ entity_id: string; before: object; after: { employment: object } }>(`select entity_id, after from zt_audit_log where action = 'user.update' order by id desc limit 2`)).rows;
  expect(log.map((l) => l.entity_id).sort()).toEqual([ida, udo].sort());
  expect(log[0].after.employment).toMatchObject({ endDate: '2027-04-04' });
  // somebody who already has a last day keeps it
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-02-28"}' where id = $1`, [udo]);
  expect(await leave(all)).toEqual([200, 0]);
  expect(await end(udo)).toBe('2027-02-28');
  await b.db.query(`update zt_users set deleted_at = now() where id = any($1::uuid[])`, [[ida, udo]]);
});

it('a term of an owner is left for owners, and the others in the list still get their last day', async () => {
  const [ada, jan] = [await b.addUser('owner', 'Ada Zweite', { startDate: '2026-12-05' }), await b.addUser('employee', 'Jan Jung', { startDate: '2026-12-05', birthDate: '2009-12-24' }, nina)];
  await b.as(boss);
  for (const userId of [ada, jan]) expect(await save({ userId, kind: 'fixed_term', due: '2027-04-04' })).toBe(200);
  await b.db.query(`insert into zt_youth_records (user_id, org_id) values ($1,$2)`, [jan, b.orgId]);
  const ids = [(await list(ada))[0].id, (await list(jan))[0].id];
  await b.as(anna);
  expect((await b.call(PUT, { body: { ids: [ids[0]] } })).status).toBe(403);
  const r = await b.call(PUT, { body: { ids } });
  expect([r.status, r.body.done]).toEqual([200, 1]);
  const ends = async () => [(await b.user(ada)).employment?.endDate ?? null, (await b.user(jan)).employment?.endDate ?? null];
  expect(await ends()).toEqual([null, '2027-04-04']);
  // the register of young people knows when they leave, as after a change in the form
  expect((await b.db.query(`select former_until::text from zt_youth_records where user_id = $1`, [jan])).rows).toEqual([{ former_until: null }]);
  await b.db.query(`update zt_users set deleted_at = now() where id = any($1::uuid[])`, [[ada, jan]]);
});

it('the plan says when a shift lies outside the contract', async () => {
  const max = await b.addUser('employee', 'Max Winter', { startDate: '2027-02-10', targetMode: 'plan' }, nina);
  await save({ userId: max, kind: 'fixed_term', due: '2027-02-18' });
  for (const date of ['2027-02-09', '2027-02-10', '2027-02-18', '2027-02-19'])
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) values ($1,$2,$3,'08:00','12:00',0,'draft')`, [b.orgId, max, date]);
  const found = async () => {
    const s = await b.session(boss);
    return (await Promise.all(['2027-02-08', '2027-02-15'].map((m) => checkWeek(b.db, s, m)))).flat().filter((c) => c.userId === max).flatMap((c) => c.violations.filter((v) => v.code === 'PLAN_OUTSIDE_CONTRACT').map((v) => `${v.date} ${v.message}`));
  };
  expect(await found()).toEqual(['2027-02-09 Schicht 08:00–12:00 liegt vor dem Eintritt am 10.2.2027.', '2027-02-19 Schicht 08:00–12:00 liegt nach dem Ende der Befristung am 18.2.2027.']);
  // whoever stays has no term left, whoever leaves has a last day
  await b.db.query(`update zt_contract_dates set done_at = now() where user_id = $1`, [max]);
  expect(await found()).toHaveLength(1);
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-02-17"}' where id = $1`, [max]);
  expect((await found()).slice(1)).toEqual(['2027-02-18 Schicht 08:00–12:00 liegt nach dem letzten Arbeitstag am 17.2.2027.', '2027-02-19 Schicht 08:00–12:00 liegt nach dem letzten Arbeitstag am 17.2.2027.']);
  await b.db.query(`update zt_shifts set deleted_at = now() where user_id = $1`, [max]);
});
