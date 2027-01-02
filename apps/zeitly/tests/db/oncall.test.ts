/** Who is on call when: planned by managers in turns, told to the people, taken over into the records afterwards. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as admin from '@/app/api/admin/oncall/route';
import * as calendar from '@/app/api/calendar/dienstplan.ics/route';
import * as own from '@/app/api/oncall/route';
import { addDays, localDateTimeToInstant, toISODate, weekStart } from '@/domain/time';
import { getSession } from '@/lib/auth';
import { createCalendarLink } from '@/lib/calendar-link';
import * as mail from '@/lib/mail';
import { dutyPlan, ownDuties, uncoveredDuties, lastHours } from '@/lib/oncall';
import { restOver } from '@/lib/resting';
import { canSwap } from '@/lib/swaps';
import { showsTeamRoster, teamWeek } from '@/lib/team-roster';

let b: Bench;
let owner: string, nina: string, anna: string, bert: string, fremd: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
const MONDAY = addDays(weekStart(TODAY), 14);
const BEFORE = addDays(weekStart(TODAY), -7);
let seen = 0;
const news = () => {
  const all = [...mail.getLastMails()].reverse();
  const out = all.slice(seen);
  seen = all.length;
  return out;
};
const plan = async (who: string, more: Record<string, unknown> = {}) => {
  await b.as(who);
  return b.call(admin.POST, { body: { action: 'save', from: MONDAY, weeks: 2, people: [anna, bert], start: '17:00', end: '08:00', daysOff: 'whole', ...more } });
};
const change = async (who: string, body: Record<string, unknown>) => {
  await b.as(who);
  return b.call(admin.POST, { body: { action: 'change', userId: anna, to: null, ...body } });
};
const days = async (u: string) => (await b.db.query<{ d: string }>(`select to_char(date, 'YYYY-MM-DD') || ' ' || start_time || '-' || end_time as d from zt_oncall where user_id = $1 order by date`, [u])).rows.map((r) => r.d);
const mine = async (u: string, from = addDays(TODAY, -31), to = addDays(TODAY, 60)) => {
  await b.as(u);
  return ownDuties(b.db, (await getSession())!, from, to);
};
const away = (u: string, from: string, to: string, status = 'approved') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'vacation',$5)`, [b.orgId, u, from, to, status]);

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  anna = await b.addUser('employee', 'Anna Arm', {}, nina);
  bert = await b.addUser('employee', 'Bert Bein', {}, nina);
  fremd = await b.addUser('employee', 'Franz Fremd');
});
afterAll(() => b.close());
beforeEach(async () => {
  for (const t of ['zt_oncall', 'zt_absences', 'zt_time_entries', 'zt_periods']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_users set lang = null, employment = employment - 'endDate'`);
  news();
});

describe('planning', () => {
  it('a week each in turn; everybody gets the own days, nobody is told twice', async () => {
    expect((await plan(nina)).body).toEqual({ days: 14, notTold: [] });
    expect((await days(anna)).slice(3)).toEqual([`${addDays(MONDAY, 3)} 17:00-08:00`, `${addDays(MONDAY, 4)} 17:00-08:00`, `${addDays(MONDAY, 5)} 08:00-08:00`, `${addDays(MONDAY, 6)} 08:00-08:00`].map((x, i) => (i < 2 ? expect.stringContaining(x.slice(0, 10)) : x)));
    const sent = news();
    expect(sent.map((m) => m.to)).toEqual([(await b.user(anna)).email, (await b.user(bert)).email]);
    expect(sent[0].text).toContain('du bist für Rufbereitschaft eingeteilt:');
    expect(sent[0].text).not.toContain('Bert');
    await plan(nina);
    expect(news()).toEqual([]); // the same plan again
    await plan(nina, { start: '18:00' });
    expect(news()[0].text).toMatch(/deine Rufbereitschaft wurde geändert:\nentfällt: .+ 17:00–08:00[^]*\nneu: .+ 18:00–08:00/);
  });

  it('the next plan begins with the hours of the last one, a shorter Friday for itself', async () => {
    expect((await plan(nina, { from: addDays(MONDAY, 4), weeks: 1, people: [anna], start: '16:30', end: '07:00', friday: '12:00' })).status).toBe(200);
    expect(await lastHours(b.db, b.orgId)).toEqual({ start: '16:30', end: '07:00', friday: '12:00' });
    await b.db.query(`delete from zt_oncall`);
    await plan(nina);
    expect(await lastHours(b.db, b.orgId)).toEqual({ start: '17:00', end: '08:00' });
  });

  it('says before saving who is away and who is on call too often, and changes nothing', async () => {
    await away(anna, addDays(MONDAY, 2), addDays(MONDAY, 3), 'requested');
    await b.db.query(`update zt_users set employment = employment || jsonb_build_object('endDate', $2::text) where id = $1`, [bert, addDays(MONDAY, 11)]);
    await b.as(nina);
    const r = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 6, people: [anna], start: '17:00', end: '08:00', daysOff: 'whole' } });
    expect(r.body.blocks).toHaveLength(6);
    expect(r.body.hints[0]).toMatch(/^Anna Arm ist abwesend oder hat frei beantragt: /);
    expect(r.body.hints.join('\n')).toMatch(/Anna Arm: mehr als 10 Tage Rufbereitschaft im .+ \(\d\d Tage\).*\. Erlaubt sind 10 \(AZG § 20a\)\.\nAnna Arm: Rufbereitschaft in mehr als 2 Wochenruhen im .+ \([345] Wochenruhen\).*\. Erlaubt sind 2 \(ARG § 6a\)\./);
    const early = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 1, people: [anna], start: '17:00', end: '08:00', friday: '07:30', daysOff: 'whole' } });
    expect([early.status, early.body.error]).toEqual([400, 'Freitags muss der Beginn nach dem Ende der Nacht davor liegen.']);
    const two = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 2, people: [anna, bert], start: '17:00', end: '08:00', daysOff: 'whole' } });
    expect(two.body.hints.filter((h: string) => h.startsWith('Bert'))).toEqual([expect.stringMatching(/^Bert Bein ist da nicht im Betrieb beschäftigt: /)]);
    expect(await days(anna)).toEqual([]);
    await plan(nina);
    const again = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 1, people: [bert], start: '17:00', end: '08:00', daysOff: 'whole' } });
    expect(again.body.hints).toContain('An diesen Tagen ist auch schon eingeteilt: Anna Arm');
  });

  it('a night every few days goes round person by person', async () => {
    const rota = { from: MONDAY, weeks: 3, people: [anna, bert], every: 5, start: '18:00', end: '08:00', daysOff: 'same' };
    await b.as(nina);
    const seen = (await b.call(admin.POST, { body: { action: 'preview', ...rota } })).body.blocks;
    expect(seen.map((x: { name: string }) => x.name.split(' ')[0])).toEqual(['Anna', 'Bert', 'Anna', 'Bert', 'Anna']);
    expect((await plan(nina, rota)).body.days).toBe(5);
    expect(await days(bert)).toHaveLength(2);
    expect((await plan(nina, { ...rota, every: 0 })).status).toBe(400);
  });

  it('only for the own team, and by nobody else', async () => {
    expect((await plan(nina, { people: [anna, fremd] })).status).toBe(404);
    expect((await plan(anna)).status).toBe(401);
    expect((await plan(owner, { people: [anna, fremd] })).status).toBe(200);
    expect((await change(nina, { userId: fremd, dates: [addDays(MONDAY, 7)] })).status).toBe(404);
    expect((await change(nina, { dates: [MONDAY], to: fremd })).status).toBe(404);
    expect(await days(fremd)).toHaveLength(7);
    expect((await plan(nina, { people: [anna, anna] })).status).toBe(400);
    expect((await plan(nina, { from: addDays(TODAY, -40) })).status).toBe(400);
    expect((await plan(nina, { from: addDays(TODAY, 400) })).status).toBe(400);
  });

  it('days go to somebody else, and both hear of it in their language', async () => {
    await plan(nina, { weeks: 1, people: [anna] });
    await b.db.query(`update zt_users set lang = 'tr' where id = $1`, [bert]);
    news();
    const two = [addDays(MONDAY, 1), addDays(MONDAY, 2)];
    expect((await change(nina, { dates: two, to: bert })).body).toEqual({ notTold: [] });
    expect([await days(anna), await days(bert)].map((d) => d.length)).toEqual([5, 2]);
    const [less, more] = news();
    expect(less.text).toMatch(/entfällt: .+17:00/);
    expect(more.subject).toMatch(/^Çağrı nöbetin – /);
    expect((await change(nina, { dates: two, to: bert })).status).toBe(409); // gone already
    expect((await change(nina, { dates: [MONDAY] })).status).toBe(200);
    expect(await days(anna)).toHaveLength(4);
    await plan(nina, { weeks: 1, people: [bert], from: addDays(MONDAY, 7) });
    await plan(nina, { weeks: 1, people: [anna], from: addDays(MONDAY, 7) });
    expect((await change(nina, { dates: [addDays(MONDAY, 7)], to: bert })).status).toBe(409); // has that day
    expect(await days(anna)).toHaveLength(11);
  });

  it('who cannot be reached by mail is named, and the plan stands', async () => {
    const broken = vi.spyOn(mail, 'sendMail').mockRejectedValue(new Error('no connection'));
    expect((await plan(nina)).body).toEqual({ days: 14, notTold: ['Anna Arm', 'Bert Bein'] });
    broken.mockRestore();
    expect(await days(anna)).toHaveLength(7);
  });

  it('the start page names whoever is on call and will not be there', async () => {
    await plan(nina);
    await b.as(nina);
    const s = (await getSession())!;
    expect(await uncoveredDuties(b.db, s)).toEqual([]);
    await away(anna, addDays(MONDAY, 5), addDays(MONDAY, 12));
    expect((await uncoveredDuties(b.db, s)).map((x) => [x.name, x.text])).toEqual([['Anna Arm', expect.stringMatching(/^Sa, \S+ – So, \S+, 08:00–08:00 \(24 h\)$/)]]);
  });

  it('the days of somebody who is deactivated need somebody else, and can be given away', async () => {
    await plan(nina, { weeks: 1, people: [anna] });
    await b.db.query(`update zt_users set active = false where id = $1`, [anna]);
    try {
      await b.as(nina);
      const s = (await getSession())!;
      const { people, blocks } = await dutyPlan(b.db, s, TODAY, addDays(MONDAY, 30));
      expect(people.map((u) => u.id)).not.toContain(anna);
      expect(blocks.map((x) => [x.name, x.missing.length, x.mailed])).toEqual([['Anna Arm', 7, false]]);
      expect(await uncoveredDuties(b.db, s)).toHaveLength(1);
      news();
      expect((await change(nina, { dates: blocks[0].missing, to: bert })).body).toEqual({ notTold: [] });
      expect(news().map((m) => m.to)).toEqual([(await b.user(bert)).email]);
      expect((await change(nina, { userId: bert, dates: [MONDAY], to: anna })).status).toBe(404);
      expect([await days(anna), await days(bert)].map((d) => d.length)).toEqual([0, 7]);
    } finally {
      await b.db.query(`update zt_users set active = true where id = $1`, [anna]);
    }
  });

  it('who reports sick is missing on call as well, and the mail says so', async () => {
    await plan(nina, { weeks: 1, people: [anna], from: TODAY });
    news();
    await b.as(anna);
    expect((await b.call(absences.POST, { body: { type: 'sick', dateFrom: TODAY, dateTo: addDays(TODAY, 1) } })).status).toBeLessThan(300);
    const [m] = news();
    expect(m.to).toBe((await b.user(nina)).email);
    expect(m.text).toMatch(/In Rufbereitschaft eingeteilt:\n.+\n\nJemand anderen einteilen: \S+\/admin\/rufbereitschaft\n\nDetails: /);
  });

  it('a month that is closed keeps its plan', async () => {
    await plan(nina, { weeks: 1, people: [anna] });
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,$3,$4,'approved')`, [b.orgId, anna, Number(MONDAY.slice(0, 4)), Number(MONDAY.slice(5, 7))]);
    expect((await change(nina, { dates: [MONDAY] })).status).toBe(409);
    expect((await plan(nina, { weeks: 1, people: [anna], start: '18:00' })).status).toBe(409);
    expect((await plan(nina, { weeks: 1, people: [bert] })).status).toBe(200);
    expect(await days(anna)).toHaveLength(7);
  });
});

describe('afterwards', () => {
  it('days that are over become records once, without days off and closed months', async () => {
    await plan(nina, { from: BEFORE, weeks: 1, people: [anna] });
    await away(anna, addDays(BEFORE, 1), addDays(BEFORE, 1));
    const known = await mine(anna);
    expect(known.map((d) => d.state)).toEqual(['due', 'off', ...known.slice(2).map((d) => (d.date < addDays(TODAY, -1) ? 'due' : d.state))]);
    const due = known.filter((d) => d.state === 'due').map((d) => d.date);
    expect((await b.call(own.POST, { body: { dates: [...due, addDays(BEFORE, 1), addDays(MONDAY, 1)] } })).body).toEqual({ booked: due.length });
    expect((await b.call(own.POST, { body: { dates: due } })).body).toEqual({ booked: 0 });
    const { rows } = await b.db.query<{ type: string; h: number; d: string }>(`select type, (extract(epoch from end_at - start_at) / 3600)::int as h, to_char(date, 'YYYY-MM-DD') as d from zt_time_entries where user_id = $1 order by date`, [anna]);
    expect(rows.map((r) => r.d)).toEqual(due);
    expect(new Set(rows.map((r) => r.type))).toEqual(new Set(['oncall']));
    expect(rows.find((r) => r.d === addDays(BEFORE, 5))?.h).toBe(24);
    expect((await mine(anna)).filter((d) => d.state === 'booked')).toHaveLength(due.length);
    await b.as(nina);
    const { blocks } = await dutyPlan(b.db, (await getSession())!, BEFORE, addDays(BEFORE, 6));
    expect(blocks.map((x) => [x.name, x.booked, x.missing])).toEqual([['Anna Arm', due.length, [addDays(BEFORE, 1)]]]);
  });

  it('what somebody has recorded stays with them; a night in parts does not count for the next one', async () => {
    await plan(nina, { from: BEFORE, weeks: 1, people: [anna] });
    const book = (d: string, start: string, end: string) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type, location, source, created_by) values ($1,$2,$3::text::date,($3::text || ' ' || $4)::timestamp at time zone 'Europe/Vienna',($3::text || ' ' || $5)::timestamp at time zone 'Europe/Vienna','oncall','office','manual',$2)`, [b.orgId, anna, d, start, end]);
    await book(BEFORE, '17:00', '23:00');
    await book(addDays(BEFORE, 1), '02:00', '08:00');
    expect((await mine(anna)).slice(0, 2).map((d) => d.state)).toEqual(['booked', 'due']);
    const r = await change(nina, { dates: [BEFORE, addDays(BEFORE, 1)], to: bert });
    expect([r.status, r.body.error]).toEqual([409, expect.stringMatching(/^Anna Arm hat die Rufbereitschaft am \d+\.\d+\. schon in den Zeiten\./)]);
    expect((await change(nina, { dates: [addDays(BEFORE, 1)], to: bert })).status).toBe(200);
    expect(await days(anna)).toHaveLength(6);
  });

  it('a manager enters it for somebody who does not use the app, and for nobody else\'s people', async () => {
    await plan(owner, { from: BEFORE, weeks: 2, people: [anna, fremd] });
    const book = (who: string, userId: string) => b.as(who).then(() => b.call(admin.POST, { body: { action: 'book', userId, dates: [BEFORE] } }));
    expect((await book(anna, anna)).status).toBe(401);
    expect((await book(nina, fremd)).status).toBe(404);
    expect((await book(nina, anna)).body).toEqual({ booked: 1 });
    expect((await book(nina, anna)).body).toEqual({ booked: 0 });
    const { rows } = await b.db.query(`select user_id, type, created_by from zt_time_entries`);
    expect(rows).toEqual([{ user_id: anna, type: 'oncall', created_by: nina }]);
    await b.as(nina);
    expect((await dutyPlan(b.db, (await getSession())!, BEFORE, BEFORE)).blocks.map((x) => [x.booked, x.past, x.due])).toEqual([[1, 1, []]]);
  });

  it('a month that was handed in stays as it is', async () => {
    await plan(nina, { from: BEFORE, weeks: 1, people: [anna] });
    const [y, m] = [Number(BEFORE.slice(0, 4)), Number(BEFORE.slice(5, 7))];
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,$3,$4,'submitted')`, [b.orgId, anna, y, m]);
    expect((await mine(anna))[0].state).toBe('closed');
    expect((await b.call(own.POST, { body: { dates: [BEFORE] } })).status).toBe(409);
    expect((await b.db.query(`select 1 from zt_time_entries`)).rows).toEqual([]);
    // nor is it offered to the manager, who hears why
    await b.db.query(`update zt_periods set status = 'approved'`);
    await b.as(nina);
    const [block] = (await dutyPlan(b.db, (await getSession())!, BEFORE, addDays(BEFORE, 6))).blocks;
    expect([block.closed > 0, block.due.some((d) => d.slice(0, 7) === BEFORE.slice(0, 7))]).toEqual([true, false]);
  });
});

it('stands in the own calendar and in the plan of the team', async () => {
  await plan(nina);
  await b.as(anna);
  const s = (await getSession())!;
  const url = await createCalendarLink(b.db as never, s, { id: anna, email: null, ip: null } as never);
  const file = await (await b.call(calendar.GET, { url })).res.text();
  expect(file.match(/SUMMARY:Rufbereitschaft: /g)).toHaveLength(7);
  expect(file).not.toContain('Bert');
  const org = { ...(await b.org()), settings: { teamRoster: 'all' } } as never;
  // without a single shift
  expect([await showsTeamRoster(b.db, org, s.user), await canSwap(b.db, org, s.user)]).toEqual([true, false]);
  const week = await teamWeek(b.db, org, s.user, addDays(MONDAY, 7));
  expect(week.days.map((d) => d.oncall.map((x) => [x.name, x.own]))).toEqual(Array(7).fill([['Bert Bein', false]]));
  await away(bert, addDays(MONDAY, 7), addDays(MONDAY, 7));
  expect((await teamWeek(b.db, org, s.user, addDays(MONDAY, 7))).days[0].oncall).toEqual([]);
});

it('after a call-out at night the phone says from when on one may work again, before the duty is in the records', async () => {
  const tuesday = addDays(BEFORE, 1);
  const at = (d: string, time: string) => localDateTimeToInstant(d, time, 'Europe/Vienna');
  const book = (from: string, to: string) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type, source) values ($1,$2,$3,$4,$5,'work','timer')`, [b.orgId, anna, tuesday, from, to]);
  await book(at(tuesday, '07:00'), at(tuesday, '15:45'));
  await book(at(tuesday, '22:30'), at(addDays(tuesday, 1), '01:15'));
  const now = at(addDays(tuesday, 1), '01:16');
  const rest = async (plan = {}) => restOver(b.db, await b.org(), await b.user(anna), plan, now);
  expect(await rest()).toBe(at(addDays(tuesday, 1), '12:15')); // not on call: eleven hours
  await b.db.query(`insert into zt_oncall (org_id, user_id, date, start_time, end_time) values ($1,$2,$3,'16:00','07:00')`, [b.orgId, anna, tuesday]);
  expect(await rest()).toBe(at(addDays(tuesday, 1), '09:15'));
  // the second shift of a split day is no start after a rest, even for somebody who stopped only now
  await b.db.query(`delete from zt_time_entries where end_at > $1`, [at(tuesday, '23:00')]);
  await b.db.query(`delete from zt_oncall`);
  const afternoon = (plan: object) => b.org().then(async (org) => restOver(b.db, org, await b.user(anna), plan as never, at(tuesday, '15:46')));
  expect(await afternoon({ [tuesday]: [{ start: '18:00', absent: false }], [addDays(tuesday, 1)]: [{ start: '02:00', absent: false }] })).toBeNull();
  expect(await afternoon({ [tuesday]: [{ start: '07:00', absent: false }], [addDays(tuesday, 1)]: [{ start: '02:00', absent: false }] })).toBe(at(addDays(tuesday, 1), '02:45'));
});

it('a shift that begins late enough needs no word about the rest', async () => {
  const tuesday = addDays(BEFORE, 1);
  const at = (d: string, time: string) => localDateTimeToInstant(d, time, 'Europe/Vienna');
  await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type, source) values ($1,$2,$3,$4,$5,'work','timer')`, [b.orgId, anna, tuesday, at(tuesday, '18:00'), at(tuesday, '22:30')]);
  const rest = async (plan: object) => restOver(b.db, await b.org(), await b.user(anna), plan as never, at(tuesday, '22:31'));
  expect(await rest({ [addDays(tuesday, 1)]: [{ start: '08:00', absent: false }] })).toBe(at(addDays(tuesday, 1), '09:30'));
  expect(await rest({ [addDays(tuesday, 1)]: [{ start: '10:00', absent: false }] })).toBeNull();
});
