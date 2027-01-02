import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as availabilityApi from '@/app/api/availability/route';
import * as offersApi from '@/app/api/shift-offers/[id]/route';
import * as exportApi from '@/app/api/me/export/route';
import { apiSession } from '@/lib/auth';
import { guestsOf } from '@/lib/guests';
import { runHousekeeping } from '@/lib/maintenance';
import { offersFor, unfilledShifts, type Candidate, type Replacement } from '@/lib/replacement';
import { evaluateMonth } from '@/lib/period';
import { weekPlan } from '@/lib/roster';

/** Somebody drops out: who may take the shift, giving it away, and asking several people at once. */
let b: Bench;
let boss: string, nina: string, sick: string, eva: string, tom: string, far: string;
const MON = '2027-02-01';
const TUE = '2027-02-02';

type Body = { action: string; id?: string; seen?: string; [k: string]: unknown };
/** Like the dialog: what is given away or asked for is the shift as it was shown. */
const post = async (body: Body) => {
  const seen = ['assign', 'ask'].includes(body.action) && body.seen === undefined ? ((await b.call(shiftsApi.POST, { body: { action: 'candidates', id: body.id } })).body.seen ?? '') : undefined;
  return b.call(shiftsApi.POST, { body: seen === undefined ? body : { ...body, seen } });
};
const shift = async (user: string, date: string, start: string, end: string, status: 'published' | 'draft' = 'published', breakMinutes = 30) =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,$3,$4,$5,$6,'office',$7,$8) returning id`, [b.orgId, user, date, start, end, breakMinutes, status, nina])).rows[0].id;
const off = (user: string, date: string, more: { type?: string; status?: string; half?: boolean } = {}) =>
  b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,$3,$3,$4,$5,$6)`, [b.orgId, user, date, more.type ?? 'sick', more.status ?? 'approved', more.half ?? false]);
const wish = (user: string, more: object) => b.db.query(`insert into zt_availability (org_id, user_id, kind, weekday, time_from, time_to) select $1, $2, x.kind, x.weekday, x.time_from, x.time_to from jsonb_to_record($3::jsonb) as x(kind text, weekday smallint, time_from text, time_to text)`, [b.orgId, user, JSON.stringify(more)]);
const find = async (id: string): Promise<Replacement & { of: (u: string) => Candidate | undefined }> => {
  const r = await post({ action: 'candidates', id });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...r.body, of: (u: string) => (r.body as Replacement).candidates.find((c) => c.userId === u) };
};
const row = async (id: string) => (await b.db.query<{ user_id: string; status: string; published: unknown }>(`select user_id, status, published from zt_shifts where id = $1`, [id])).rows[0];
const mails = async () => (await b.db.query<{ to_email: string; template: string; subject: string }>(`select to_email, template, subject from zt_mail_log order by to_email, template`)).rows;
const email = async (u: string) => (await b.user(u)).email!;
const offers = async () => (await b.db.query<{ id: string; user_id: string; status: string }>(`select id, user_id, status from zt_shift_offers order by created_at`)).rows;
const answer = async (u: string, yes: boolean) => {
  const mine = (await offers()).filter((o) => o.user_id === u).at(-1)!;
  await b.as(u);
  return b.call(offersApi.POST, { params: { id: mine.id }, body: { yes } });
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-01T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  sick = await b.addUser('employee', 'Sarah Krank', {}, nina);
  eva = await b.addUser('employee', 'Eva Frei', { weeklyMinutes: 1200 }, nina);
  tom = await b.addUser('employee', 'Tom Voll', {}, nina);
  far = await b.addUser('employee', 'Fritz Fremd', {}, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  vi.setSystemTime('2027-02-01T05:00:00Z');
  for (const t of ['zt_shift_offers', 'zt_availability', 'zt_shifts', 'zt_absences', 'zt_time_entries', 'zt_timers', 'zt_periods', 'zt_mail_log', 'zt_audit_log']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(nina);
});

describe('people of other teams', () => {
  const others = async (id: string) => (await post({ action: 'candidates', id, others: true })).body as Replacement;
  /** Somebody who is in the plan of another team. */
  const planned = async (name: string, lead: string, role: 'employee' | 'manager' = 'employee') => {
    const id = await b.addUser(role, name, {}, lead);
    await shift(id, '2027-01-20', '08:00', '12:00');
    return id;
  };
  it('are looked for when asked to, with the name and team, and nothing about why somebody cannot', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    expect((await find(id)).others).toBeUndefined();
    const lead = await b.addUser('manager', 'Lena Leitung');
    const [free, away, unsure] = [await planned('Franz Frei', lead), await planned('Willi Weg', lead), await planned('Vera Vielleicht', lead)];
    const office = await b.addUser('employee', 'Olga Ohne Plan', {}, lead);
    await b.db.query(`update zt_users set phone = '+43 664 1234567' where id = $1`, [free]);
    await off(away, TUE, { type: 'sick' });
    await wish(unsure, { kind: 'no', weekday: 2 });
    const r = await others(id);
    const of = (u: string) => r.others!.find((c) => c.userId === u);
    expect(of(free)).toEqual({ userId: free, name: 'Franz Frei', fit: 'ok', lead: 'Lena Leitung', department: null, hasEmail: true, offer: null, shares: [] });
    expect(of(unsure)).toMatchObject({ fit: 'ask' });
    expect(of(away)).toBeUndefined();
    expect(of(eva)).toBeUndefined(); // already in the own list
    for (const u of [office, lead, boss]) expect(of(u)).toBeUndefined(); // not in any plan
    // ids are random and may have any number in them
    expect(JSON.stringify(r.others!.map(({ userId: _id, ...o }) => o))).not.toMatch(/Kranken|kann nicht|664|Woche/);
    // an admin plans for everybody
    await b.as(boss);
    expect((await others(id)).others).toEqual([]);
    await b.db.query(`update zt_users set active = false where id = any($1::uuid[])`, [[lead, free, away, unsure, office]]);
  });
  it('are asked, not put into the plan; who agrees has the shift, and both managers hear it', async () => {
    const lead = await b.addUser('manager', 'Lena Leitung');
    const free = await planned('Franz Frei', lead);
    const [dep] = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,'Nord') returning id`, [b.orgId])).rows;
    await b.db.query(`update zt_users set department_id = $2 where id = $1`, [sick, dep.id]);
    await b.as(nina);
    const id = await shift(sick, TUE, '08:00', '16:00');
    expect((await post({ action: 'assign', id, userId: free })).status).toBe(404);
    expect((await post({ action: 'ask', id, userIds: [free, eva] })).body).toMatchObject({ asked: expect.arrayContaining(['Franz Frei', 'Eva Frei']), left: [] });
    expect((await others(id)).others!.find((c) => c.userId === free)).toMatchObject({ offer: 'open' });
    await b.db.query(`delete from zt_mail_log`);
    expect((await answer(free, true)).body).toMatchObject({ accepted: true });
    const { rows } = await b.db.query<{ user_id: string; department_id: string }>(`select user_id, department_id from zt_shifts where id = $1`, [id]);
    expect(rows).toEqual([{ user_id: free, department_id: dep.id }]); // still work for the team it was given from
    expect((await mails()).filter((m) => m.template === 'shift_offer_answer').map((m) => m.to_email).sort()).toEqual([await email(lead), await email(nina)].sort());
    await b.as(nina);
    expect((await guestsOf(b.db, (await apiSession())!, TUE, TUE)).map((g) => [g.name, g.start])).toEqual([['Franz Frei', '08:00']]);
    await b.db.query(`update zt_users set department_id = null`);
    expect((await guestsOf(b.db, (await apiSession())!, TUE, TUE)).map((g) => g.name)).toEqual(['Franz Frei']); // also without departments: nina had asked
    await b.db.query(`update zt_users set active = false where id = any($1::uuid[])`, [[lead, free]]);
    await b.db.query(`delete from zt_departments where id = $1`, [dep.id]);
  });
  it('who cannot any more is left out without a reason', async () => {
    const lead = await b.addUser('manager', 'Lena Leitung');
    const free = await planned('Franz Frei', lead);
    await b.as(nina);
    const id = await shift(sick, TUE, '08:00', '16:00');
    await off(free, TUE, { type: 'sick' });
    expect((await post({ action: 'ask', id, userIds: [free] })).body).toEqual({ asked: [], left: ['Franz Frei: kann diese Schicht nicht übernehmen'] });
    await b.db.query(`update zt_users set email = null where id = $1`, [free]);
    await b.db.query(`delete from zt_absences`);
    expect((await post({ action: 'ask', id, userIds: [free] })).body).toEqual({ asked: [], left: ['Franz Frei: keine E-Mail-Adresse, bitte über Lena Leitung fragen'] });
    await b.db.query(`update zt_users set active = false where id = any($1::uuid[])`, [[lead, free]]);
  });
});

describe('who can take a shift', () => {
  it('only the own team, without the person who drops out', async () => {
    const r = await find(await shift(sick, TUE, '08:00', '16:00'));
    expect(r.candidates.map((c) => c.userId).sort()).toEqual([nina, eva, tom].sort());
    expect(r.shift).toMatchObject({ person: 'Sarah Krank', away: null, known: true, started: false, over: false });
    expect(r.candidates.every((c) => c.fit === 'ok')).toBe(true);
  });

  it('whoever works that day by contract is named after those who are free, people with a roster are not', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"targetMode":"plan"}' where id = $1`, [tom]);
    const r = await find(await shift(sick, TUE, '08:00', '16:00'));
    expect([r.of(tom)!.worksAnyway, r.of(eva)!.worksAnyway]).toEqual([false, true]);
    expect(r.candidates[0].userId).toBe(tom);
    // Saturday is free for everybody
    expect((await find(await shift(sick, '2027-02-06', '08:00', '12:00'))).candidates.some((c) => c.worksAnyway)).toBe(false);
    await b.db.query(`update zt_users set employment = employment - 'targetMode' where id = $1`, [tom]);
    await b.as(boss);
    expect((await find(r.shift.id)).of(far)).toMatchObject({ fit: 'ok' });
  });
  it('nobody who is away, has another shift then, or works at that hour', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await off(sick, TUE);
    await off(eva, TUE, { type: 'vacation' });
    await shift(tom, TUE, '15:00', '20:00', 'draft');
    const r = await find(id);
    expect(r.shift.away).toBe('Krankenstand');
    expect(r.of(eva)).toMatchObject({ fit: 'no', reasons: ['abwesend (Urlaub)'] });
    expect(r.of(tom)).toMatchObject({ fit: 'no', reasons: ['schon eingeteilt 15:00–20:00'] });
    for (const u of [eva, tom]) expect((await post({ action: 'assign', id, userId: u })).status).toBe(409);
    expect((await row(id)).user_id).toBe(sick);
  });
  it('nobody whose rest or hours the law would not allow', async () => {
    await shift(eva, MON, '14:00', '23:00'); // 9 h of rest until 08:00
    await shift(tom, TUE, '17:00', '22:00'); // 13 hours in one day
    const r = await find(await shift(sick, TUE, '08:00', '16:30'));
    expect(r.of(eva)?.fit).toBe('no');
    expect(r.of(eva)?.reasons.join()).toMatch(/Ruhezeit.*§ 12/);
    expect(r.of(tom)?.fit).toBe('no');
    expect(r.of(tom)?.reasons.join()).toMatch(/§ 9/);
  });
  it('what somebody has really worked counts as well as the plan', async () => {
    vi.setSystemTime('2027-02-02T05:00:00Z');
    await b.entry(eva, MON, '14:00', '23:30', 30);
    expect((await find(await shift(sick, TUE, '08:00', '16:00'))).of(eva)?.fit).toBe('no');
  });
  it('a booking earlier in the day does not hide the shift that is still to come', async () => {
    await b.entry(eva, MON, '06:00', '07:00');
    vi.setSystemTime('2027-02-01T07:00:00Z');
    await shift(eva, MON, '14:00', '22:00');
    expect((await find(await shift(sick, MON, '16:00', '20:00', 'published', 0))).of(eva)).toMatchObject({ fit: 'no', reasons: ['schon eingeteilt 14:00–22:00'] });
    expect((await find(await shift(sick, TUE, '06:00', '12:00', 'published', 0))).of(eva)?.reasons.join()).toMatch(/Ruhezeit/);
    // booked up to now, the rest of the shift still counts; booked as a whole, it does not count twice
    await b.entry(tom, MON, '05:00', '08:00');
    await shift(tom, MON, '05:00', '13:00');
    expect((await find(await shift(sick, MON, '12:00', '15:00', 'published', 0))).of(tom)).toMatchObject({ fit: 'no', reasons: ['schon eingeteilt 08:00–13:00'] });
    await b.entry(tom, MON, '08:00', '13:00');
    expect((await find(await shift(sick, MON, '15:00', '17:00', 'published', 0))).of(tom)).toMatchObject({ weekMinutes: 600 });
  });
  it('a clock counts until now, or until the end of its shift', async () => {
    const clock = (u: string, at: string) => b.db.query(`insert into zt_timers (user_id, org_id, started_at, type, location) values ($1,$2,$3,'work','office')`, [u, b.orgId, at]);
    vi.setSystemTime('2027-02-01T21:30:00Z'); // 22:30 here
    await shift(eva, MON, '12:00', '19:00');
    await clock(eva, '2027-02-01T11:00:00Z');
    expect((await find(await shift(sick, TUE, '06:30', '12:00', 'published', 0))).of(eva)?.reasons.join()).toMatch(/Ruhezeit/);
    vi.setSystemTime('2027-02-01T09:00:00Z');
    await shift(tom, MON, '08:00', '16:00');
    await clock(tom, '2027-02-01T06:55:00Z');
    expect((await find(await shift(sick, MON, '14:00', '18:00', 'published', 0))).of(tom)).toMatchObject({ fit: 'no', reasons: ['schon eingeteilt 07:55–16:00'] });
    expect((await find(await shift(sick, MON, '09:00', '12:00', 'published', 0))).of(tom)).toMatchObject({ reasons: ['ist gerade eingestempelt'] });
  });
  it('a shift that has changed but is still in the known plan keeps the person from a second one', async () => {
    const own = await shift(eva, TUE, '10:00', '18:00');
    await post({ action: 'upsert', shift: { id: own, userId: tom, date: TUE, start: '10:00', end: '18:00', breakMinutes: 30 } });
    const id = await shift(sick, TUE, '08:00', '16:00');
    expect((await find(id)).of(eva)).toMatchObject({ fit: 'no', reasons: ['kennt noch die Schicht 10:00–18:00, die Änderung ist nicht veröffentlicht'] });
    expect((await post({ action: 'ask', id, userIds: [eva] })).body.asked).toEqual([]);
    // as long as nobody knows the shift either, it is something to know and no obstacle
    expect((await find(await shift(sick, TUE, '08:00', '16:00', 'draft'))).of(eva)).toMatchObject({ fit: 'ask' });
    await post({ action: 'publish', monday: MON, force: true, notify: false });
    expect((await find(id)).of(eva)).toMatchObject({ fit: 'ok' });
  });
  it('what is wrong with the shift itself is said once and is no reason against anybody', async () => {
    const r = await find(await shift(sick, TUE, '08:00', '16:00', 'published', 0));
    expect(r.shift.problems.join()).toMatch(/§ 11/);
    expect(r.candidates.map((c) => c.fit)).toEqual(['ok', 'ok', 'ok']);
    expect((await find(await shift(sick, '2027-02-03', '08:00', '16:00'))).shift.problems).toEqual([]);
  });
  it('trouble the person has anyway is not blamed on this shift', async () => {
    await shift(eva, '2027-02-04', '14:00', '23:00');
    await shift(eva, '2027-02-05', '06:00', '12:00'); // too little rest, but not because of Tuesday
    expect((await find(await shift(sick, TUE, '08:00', '16:00'))).of(eva)).toMatchObject({ fit: 'ok' });
  });
  it('wishes and open requests are named, but decide nothing', async () => {
    await wish(eva, { kind: 'no', weekday: 2, time_from: '14:00' });
    await off(tom, TUE, { type: 'vacation', status: 'requested' });
    const id = await shift(sick, TUE, '08:00', '16:00');
    const r = await find(id);
    expect(r.of(eva)).toMatchObject({ fit: 'ask', reasons: ['kann nicht: jeden Dienstag ab 14:00'] });
    expect(r.of(tom)).toMatchObject({ fit: 'ask', reasons: ['Urlaub beantragt'] });
    expect((await post({ action: 'assign', id, userId: eva })).status).toBe(200);
  });
  it('those who would like to come first, then those with hours left', async () => {
    for (const d of ['2027-02-03', '2027-02-04']) await shift(tom, d, '08:00', '16:30');
    const id = await shift(sick, TUE, '08:00', '16:30');
    expect((await find(id)).of(tom)).toMatchObject({ weekMinutes: 1440, contractMinutes: 2400 });
    expect((await find(id)).candidates.map((c) => c.userId)).toEqual([nina, tom, eva]);
    await wish(eva, { kind: 'yes', weekday: 2 });
    expect((await find(id)).candidates[0]).toMatchObject({ userId: eva, wants: true });
  });
});

describe('what the person who drops out can do', () => {
  const learn = async (name: string, ...who: Array<[string, string | null]>) => {
    const { rows } = await b.db.query<{ id: string }>(`insert into zt_qualifications (org_id, name) values ($1,$2) returning id`, [b.orgId, name]);
    for (const [u, until] of who) await b.db.query(`insert into zt_user_qualifications (org_id, user_id, qualification_id, valid_until) values ($1,$2,$3,$4)`, [b.orgId, u, rows[0].id, until]);
  };
  afterEach(() => b.db.query(`delete from zt_qualifications where org_id = $1`, [b.orgId]));

  it('puts those first who can do the same, and says what', async () => {
    const id = await shift(sick, TUE, '17:30', '19:00', 'published', 0);
    expect((await find(id)).candidates.map((c) => c.userId)).toEqual([nina, tom, eva]); // most hours left
    await learn('Yoga', [sick, null], [tom, null], [eva, '2027-01-31']); // hers has run out
    await learn('Kranschein', [eva, null]);
    const r = await find(id);
    expect(r.candidates.map((c) => [c.userId, c.shares])).toEqual([[tom, ['Yoga']], [nina, []], [eva, []]]);
    expect(r.shift.skills).toEqual(['Yoga']);
  });
  it('does not count against anybody', async () => {
    await learn('Yoga', [sick, null]);
    const r = await find(await shift(sick, TUE, '17:30', '19:00', 'published', 0));
    expect([r.shift.skills, r.of(eva)]).toMatchObject([['Yoga'], { fit: 'ok', shares: [] }]);
  });
  it('in other teams as well', async () => {
    await learn('Yoga', [sick, null], [far, null]);
    const gero = await b.addUser('employee', 'Gero Auch', {}, boss);
    const id = await shift(sick, TUE, '17:30', '19:00', 'published', 0);
    for (const u of [gero, far]) await shift(u, '2027-02-04', '08:00', '12:00');
    await shift(far, '2027-02-05', '08:00', '12:00');
    const r = (await post({ action: 'candidates', id, others: true })).body as Replacement;
    expect(r.others!.map((c) => [c.userId, c.shares])).toEqual([[far, ['Yoga']], [gero, []]]);
    await b.db.query(`update zt_users set active = false where id = $1`, [gero]);
  });
  it('is not asked where the shift itself says what it needs, or nobody has it yet', async () => {
    await learn('Yoga', [sick, null], [tom, null]);
    const id = await shift(sick, TUE, '17:30', '19:00', 'published', 0);
    await b.db.query(`update zt_shifts set needs = array(select id from zt_qualifications where org_id = $2) where id = $1`, [id, b.orgId]);
    const r = await find(id);
    expect([r.shift.skills, r.of(tom)?.shares, r.of(eva)?.fit]).toEqual([[], [], 'no']);
  });
});

describe('giving the shift to somebody', () => {
  it('one the team knows: both plans change at once and both get a mail', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    const r = await post({ action: 'assign', id, userId: eva });
    expect(r.body).toEqual({ name: 'Eva Frei', told: true, notSent: [], noAddress: [] });
    expect(await row(id)).toEqual({ user_id: eva, status: 'published', published: null });
    expect((await mails()).map((m) => m.to_email)).toEqual([await email(sick), await email(eva)].sort());
    expect((await b.db.query(`select action from zt_audit_log where entity = 'shift'`)).rows).toEqual([{ action: 'shift.assign' }]);
  });
  it('a draft stays a draft and nobody is told', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00', 'draft');
    expect((await post({ action: 'assign', id, userId: eva })).body).toMatchObject({ told: false });
    expect(await row(id)).toMatchObject({ user_id: eva, status: 'draft' });
    expect(await mails()).toEqual([]);
  });
  it('not from a list that is out of date: the shift stays with the one who agreed', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    const { seen } = await find(id);
    await post({ action: 'assign', id, userId: eva });
    for (const late of [{ action: 'assign', userId: tom }, { action: 'ask', userIds: [tom] }]) expect((await post({ ...late, id, seen })).body.error).toMatch(/inzwischen geändert/);
    expect((await row(id)).user_id).toBe(eva);
    expect((await mails()).filter((m) => m.template === 'shift_offer')).toEqual([]);
  });
  it('the sick day keeps the hours of the shift, also with a target from the roster', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"targetMode":"plan"}'::jsonb where id = $1`, [sick]);
    const month = async () => {
      const s = await evaluateMonth(b.db, await b.org(), await b.user(sick), 2027, 2, 0, null);
      return [s.absenceDays.sick, s.targetMinutes, s.creditMinutes];
    };
    for (const d of ['2027-02-03', '2027-02-04', '2027-02-05']) await shift(sick, d, '08:00', '16:30');
    const id = await shift(sick, '2027-02-06', '08:00', '16:30'); // a Saturday, no day of the contract
    await off(sick, '2027-02-06');
    const before = await month();
    expect(before).toEqual([1, 1920, 480]);
    await post({ action: 'assign', id, userId: eva });
    expect(await month()).toEqual(before);
    // well again after all: the absence goes and the hours with it
    await b.db.query(`update zt_absences set deleted_at = now()`);
    expect(await month()).toEqual([0, 1440, 0]);
    await b.db.query(`update zt_users set employment = employment - 'targetMode' where id = $1`, [sick]);
  });
  it('while it runs, but not once it is over', async () => {
    const id = await shift(sick, MON, '08:00', '16:00');
    vi.setSystemTime('2027-02-01T08:00:00Z');
    expect((await post({ action: 'assign', id, userId: eva })).status).toBe(200);
    vi.setSystemTime('2027-02-01T15:30:00Z');
    expect((await post({ action: 'assign', id, userId: tom })).body.error).toBe('Die Schicht ist schon vorbei.');
  });
  it('nobody outside the team, and no shift of another team', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    expect((await post({ action: 'assign', id, userId: far })).status).toBe(404);
    const theirs = await shift(far, TUE, '08:00', '16:00');
    for (const body of [{ action: 'candidates' }, { action: 'assign', userId: eva }, { action: 'ask', userIds: [eva] }, { action: 'unask' }]) expect([403, 404]).toContain((await post({ ...body, id: theirs })).status);
    await b.as(eva);
    expect([401, 403]).toContain((await post({ action: 'assign', id, userId: eva })).status);
    expect(await mails()).toEqual([]);
  });
});

describe('asking several people', () => {
  const ask = async (id: string, ...userIds: string[]) => {
    await b.as(nina);
    const r = await post({ action: 'ask', id, userIds });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { asked: string[]; left: string[] };
  };

  it('the first who agrees has the shift; the other one hears that it is gone', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    expect((await ask(id, eva, tom)).asked.sort()).toEqual(['Eva Frei', 'Tom Voll']);
    expect((await mails()).map((m) => m.template)).toEqual(['shift_offer', 'shift_offer']);
    expect(await offersFor(b.db, await b.session(tom))).toMatchObject([{ state: 'open', date: TUE, start: '08:00' }]);
    await b.db.query(`delete from zt_mail_log`);
    expect((await answer(tom, true)).body).toEqual({ accepted: true });
    expect(await row(id)).toMatchObject({ user_id: tom, status: 'published' });
    expect((await mails()).map((m) => [m.to_email, m.template])).toEqual([[await email(nina), 'shift_offer_answer'], [await email(sick), 'roster_published'], [await email(tom), 'roster_published']].sort());
    expect((await answer(eva, true)).status).toBe(409);
    expect((await row(id)).user_id).toBe(tom);
    // agreeing twice is no error
    expect((await answer(tom, true)).body).toEqual({ accepted: true });
    const evas = (await offers()).find((o) => o.user_id === eva)!;
    expect(await offersFor(b.db, await b.session(eva))).toEqual([]);
    expect(await offersFor(b.db, await b.session(eva), evas.id)).toMatchObject([{ state: 'gone' }]);
  });
  it('two at the same moment: one gets it', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await ask(id, eva, tom);
    const { answerOffer } = await import('@/lib/replacement');
    const all = await offers();
    const go = async (u: string) => answerOffer(b.db, await b.session(u), { id: u, email: null }, all.find((o) => o.user_id === u)!.id, true).then(() => u, () => null);
    const won = (await Promise.all([go(eva), go(tom)])).filter(Boolean);
    expect(won).toHaveLength(1);
    expect((await row(id)).user_id).toBe(won[0]);
    expect((await offers()).filter((o) => o.status === 'accepted')).toHaveLength(1);
  });
  it('when all have said no the manager hears it once', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await ask(id, eva, tom);
    await b.db.query(`delete from zt_mail_log`);
    await answer(eva, false);
    expect(await mails()).toEqual([]);
    await answer(tom, false);
    await answer(tom, false);
    expect((await mails()).map((m) => [m.to_email, m.template])).toEqual([[await email(nina), 'shift_offer_answer']]);
    await b.as(nina);
    expect((await find(id)).of(eva)).toMatchObject({ offer: 'declined' });
    // a no can be followed by asking again
    expect((await ask(id, eva)).asked).toEqual(['Eva Frei']);
    expect((await answer(eva, true)).status).toBe(200);
  });
  it('whoever decides now hears it when the one who asked is away or not responsible any more', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await ask(id, eva);
    await b.db.query(`delete from zt_mail_log`);
    const [today, bossMail] = [new Date().toISOString().slice(0, 10), await email(boss)];
    await off(nina, today);
    await answer(eva, false);
    expect((await mails()).map((m) => m.to_email).sort()).toEqual([await email(nina), bossMail].sort());
    await ask(id, eva);
    await b.db.query(`delete from zt_mail_log`);
    await b.db.query(`update zt_users set manager_id = null where id = $1`, [sick]);
    await answer(eva, false);
    await b.db.query(`update zt_users set manager_id = $2 where id = $1`, [sick, nina]);
    expect((await mails()).map((m) => m.to_email)).toEqual([bossMail]);
  });
  it('a changed shift, another absence or the begin of the shift end an offer', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await ask(id, eva, tom);
    await off(tom, TUE);
    expect((await answer(tom, true)).body.error).toMatch(/nicht mehr übernehmen/);
    await b.as(nina);
    await post({ action: 'upsert', shift: { id, userId: sick, date: TUE, start: '09:00', end: '17:00', breakMinutes: 30 } });
    expect((await answer(eva, true)).status).toBe(409);
    expect(await offersFor(b.db, await b.session(eva))).toEqual([]);
    expect((await ask(id, eva)).asked).toEqual(['Eva Frei']);
    vi.setSystemTime('2027-02-02T08:30:00Z');
    expect((await answer(eva, true)).body).toMatchObject({ error: 'Die Schicht hat schon begonnen.', details: { gone: true } });
    await b.as(nina);
    expect((await post({ action: 'ask', id, userIds: [tom] })).status).toBe(409);
    expect((await row(id)).user_id).toBe(sick);
  });
  it('leaves out who has no address or cannot come, and asks nobody twice', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await off(tom, TUE);
    const saved = await email(eva);
    await b.db.query(`update zt_users set email = null where id = $1`, [eva]);
    expect((await ask(id, eva, tom)).left).toEqual(['Eva Frei: keine E-Mail-Adresse, bitte anrufen', 'Tom Voll: abwesend (Krankenstand)']);
    await b.db.query(`update zt_users set email = $2 where id = $1`, [eva, saved]);
    await ask(id, eva);
    expect((await ask(id, eva)).asked).toEqual([]);
    expect(await offers()).toHaveLength(1);
    await b.as(nina);
    expect((await post({ action: 'unask', id })).body).toEqual({ count: 1, others: 0 });
    expect((await answer(eva, true)).status).toBe(409);
  });
  it('an offer that is taken back while somebody agrees gives nothing away', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await ask(id, eva);
    const [o] = await offers();
    const { answerOffer, withdrawOffers } = await import('@/lib/replacement');
    const [taken, gone] = await Promise.all([withdrawOffers(b.db, await b.session(nina), { id: nina, email: null }, id), answerOffer(b.db, await b.session(eva), { id: eva, email: null }, o.id, true).then(() => 'has it', () => 'gone')]);
    expect([taken.count, gone, (await row(id)).user_id]).toEqual(taken.count ? [1, 'gone', sick] : [0, 'has it', eva]);
  });
  it('only the person who was asked can answer', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await ask(id, eva);
    const [o] = await offers();
    for (const u of [tom, nina, boss]) {
      await b.as(u);
      expect((await b.call(offersApi.POST, { params: { id: o.id }, body: { yes: true } })).status).toBe(404);
    }
    expect((await row(id)).user_id).toBe(sick);
  });
});

describe('shifts without anybody', () => {
  it('are listed for the team, and a sick note tells the manager at once', async () => {
    const id = await shift(sick, TUE, '08:00', '16:00');
    await shift(sick, '2027-02-04', '08:00', '16:00');
    await shift(far, TUE, '08:00', '16:00');
    await off(far, TUE);
    expect(await unfilledShifts(b.db, await b.session(nina))).toEqual([]);
    await b.as(sick);
    const r = await b.call(absences.POST, { body: { dateFrom: MON, dateTo: TUE, type: 'sick' } });
    expect(r.body).toMatchObject({ unfilled: 1, told: true });
    expect((await mails()).map((m) => [m.to_email, m.template])).toEqual([[await email(nina), 'shift_unfilled']]);
    expect(await unfilledShifts(b.db, await b.session(nina))).toMatchObject([{ id, person: 'Sarah Krank', away: 'Krankenstand', asked: 0 }]);
    expect(await unfilledShifts(b.db, await b.session(boss))).toHaveLength(2);
    await b.as(nina);
    await post({ action: 'assign', id, userId: eva });
    expect(await unfilledShifts(b.db, await b.session(nina))).toEqual([]);
  });
  it('a sick note names only shifts that still need somebody', async () => {
    await post({ action: 'delete', id: await shift(sick, MON, '08:00', '16:00') });
    const moved = await shift(sick, TUE, '08:00', '16:00');
    await post({ action: 'upsert', shift: { id: moved, userId: tom, date: TUE, start: '08:00', end: '16:00', breakMinutes: 30 } });
    await b.as(sick);
    expect((await b.call(absences.POST, { body: { dateFrom: MON, dateTo: TUE, type: 'sick' } })).body.unfilled).toBeUndefined();
    expect((await mails()).map((m) => m.template)).toEqual(['absence_reported']);
  });
  it('without a manager to reach the admins hear it; without anybody the person is told', async () => {
    await shift(sick, TUE, '08:00', '16:00');
    await shift(sick, '2027-02-03', '08:00', '16:00');
    await b.db.query(`update zt_users set active = false where id = $1`, [nina]);
    await b.as(sick);
    expect((await b.call(absences.POST, { body: { dateFrom: TUE, dateTo: TUE, type: 'sick' } })).body).toMatchObject({ unfilled: 1, told: true });
    expect((await mails()).map((m) => m.to_email)).toEqual([await email(boss)]);
    await b.db.query(`update zt_users set active = false where id = $1`, [boss]);
    expect((await b.call(absences.POST, { body: { dateFrom: '2027-02-03', dateTo: '2027-02-03', type: 'sick' } })).body).toMatchObject({ unfilled: 1, told: false });
    await b.db.query(`update zt_users set active = true where id = any($1::uuid[])`, [[nina, boss]]);
  });
  it('a sick note without a planned shift is told without any shifts', async () => {
    await b.as(sick);
    await b.call(absences.POST, { body: { dateFrom: MON, dateTo: TUE, type: 'sick' } });
    expect((await mails()).map((m) => m.template)).toEqual(['absence_reported']);
  });
});

describe('availability', () => {
  const add = (body: object) => b.call(availabilityApi.POST, { body: { kind: 'no', weekday: null, from: null, to: null, start: null, end: null, ...body } });

  it('entered by the person, seen in the planner and warned about before publishing', async () => {
    await b.as(eva);
    expect((await add({ weekday: 2 })).status).toBe(201);
    await add({ weekday: 2 });
    expect((await b.db.query(`select 1 from zt_availability`)).rows).toHaveLength(1);
    await b.as(nina);
    expect((await weekPlan(b.db, await b.session(nina), MON)).availability[eva]).toMatchObject([{ kind: 'no', weekday: 2 }]);
    await shift(eva, TUE, '08:00', '16:00', 'draft');
    const stopped = await post({ action: 'publish', monday: MON });
    expect(stopped.body).toMatchObject({ stopped: true });
    expect(JSON.stringify(stopped.body)).toContain('kann (jeden Dienstag)');
    expect((await post({ action: 'publish', monday: MON, force: true })).body).toMatchObject({ published: 1 });
    // the person knows it now; a later check of the week does not bring it up again
    expect(JSON.stringify((await post({ action: 'check', monday: MON })).body)).not.toContain('jeden Dienstag');
  });
  it('says when the person is planned already', async () => {
    await shift(eva, TUE, '08:00', '16:00');
    await b.as(eva);
    expect((await add({ from: TUE, to: TUE })).body.planned).toEqual([{ date: TUE, start: '08:00', end: '16:00' }]);
    expect((await add({ from: TUE, to: TUE, start: '17:00' })).body.planned).toEqual([]);
  });
  it('refuses what makes no sense', async () => {
    await b.as(eva);
    for (const bad of [{}, { from: TUE }, { from: TUE, to: MON }, { weekday: 8 }, { weekday: 1, start: '12:00', end: '09:00' }, { from: '2027-01-04', to: '2027-01-05' }, { from: TUE, to: '2029-02-02' }]) expect((await add(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await b.db.query(`select 1 from zt_availability`)).rows).toEqual([]);
  });
  it('is in the own data export and goes when it is long over', async () => {
    await b.as(eva);
    await add({ from: TUE, to: TUE });
    await add({ weekday: 3 });
    expect((await b.call(exportApi.GET, { url: '/?format=json' })).body.availability).toHaveLength(2);
    expect((await b.call(exportApi.GET, { url: '/?format=xlsx' })).status).toBe(200);
    await b.db.query(`update zt_availability set date_from = current_date - 40, date_to = current_date - 31 where weekday is null`);
    await runHousekeeping(b.db);
    expect((await b.db.query(`select weekday from zt_availability`)).rows).toEqual([{ weekday: 3 }]);
  });
});

it('a driver needs a longer break than the others: the shift does not suit them, and is not given to them', async () => {
  const dora = await b.addUser('employee', 'Dora Diesel', { euDriver: true }, nina);
  const long = await shift(sick, TUE, '06:00', '15:45');
  const r = await find(long);
  expect(r.of(dora)).toMatchObject({ fit: 'no', reasons: [expect.stringContaining('mindestens 45 Minuten')] });
  expect(r.of(tom)).toMatchObject({ fit: 'ok' });
  expect((await post({ action: 'assign', id: long, userId: dora })).status).toBe(409);
  expect((await find(await shift(sick, '2027-02-03', '06:00', '16:00', 'published', 45))).of(dora)).toMatchObject({ fit: 'ok' });
  // without any break it is wrong for everybody, and that is said with the shift
  expect((await find(await shift(sick, '2027-02-04', '06:00', '15:45', 'published', 0))).of(dora)).toMatchObject({ fit: 'ok' });
  await b.db.query(`update zt_users set active = false where id = $1`, [dora]);
});
