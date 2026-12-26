/** Who is on call when: planned by managers in turns, told to the people, taken over into the records afterwards. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as admin from '@/app/api/admin/oncall/route';
import * as calendar from '@/app/api/calendar/dienstplan.ics/route';
import * as own from '@/app/api/oncall/route';
import { addDays, toISODate, weekStart } from '@/domain/time';
import { getSession } from '@/lib/auth';
import { createCalendarLink } from '@/lib/calendar-link';
import * as mail from '@/lib/mail';
import { dutyPlan, ownDuties, uncoveredDuties } from '@/lib/oncall';
import { teamWeek } from '@/lib/team-roster';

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
    expect(news()[0].text).toMatch(/deine Rufbereitschaft wurde geändert:\nentfällt: .+ 17:00 [^]+\nneu: .+ 18:00 /);
  });

  it('says before saving who is away and who is on call too often, and changes nothing', async () => {
    await away(anna, addDays(MONDAY, 2), addDays(MONDAY, 3), 'requested');
    await b.db.query(`update zt_users set employment = employment || jsonb_build_object('endDate', $2::text) where id = $1`, [bert, addDays(MONDAY, 11)]);
    await b.as(nina);
    const r = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 6, people: [anna], start: '17:00', end: '08:00', daysOff: 'whole' } });
    expect(r.body.blocks).toHaveLength(6);
    expect(r.body.hints[0]).toMatch(/^Anna Arm ist abwesend oder hat frei beantragt: /);
    expect(r.body.hints.join('\n')).toMatch(/Anna Arm: \d\d Tage Rufbereitschaft im .+, erlaubt sind 10 \(AZG § 20a\)\.\nAnna Arm: Rufbereitschaft in [345] Wochenruhen im .+, erlaubt sind 2 \(ARG § 6a\)\./);
    const two = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 2, people: [anna, bert], start: '17:00', end: '08:00', daysOff: 'whole' } });
    expect(two.body.hints.filter((h: string) => h.startsWith('Bert'))).toEqual([expect.stringMatching(/^Bert Bein ist da nicht im Betrieb beschäftigt: /)]);
    expect(await days(anna)).toEqual([]);
    await plan(nina);
    const again = await b.call(admin.POST, { body: { action: 'preview', from: MONDAY, weeks: 1, people: [bert], start: '17:00', end: '08:00', daysOff: 'whole' } });
    expect(again.body.hints).toContain('An diesen Tagen ist auch schon eingeteilt: Anna Arm');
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
    expect((await uncoveredDuties(b.db, s)).map((x) => [x.name, x.missing])).toEqual([['Anna Arm', [addDays(MONDAY, 5), addDays(MONDAY, 6)]]]);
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

  it('a month that was handed in stays as it is', async () => {
    await plan(nina, { from: BEFORE, weeks: 1, people: [anna] });
    const [y, m] = [Number(BEFORE.slice(0, 4)), Number(BEFORE.slice(5, 7))];
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,$3,$4,'submitted')`, [b.orgId, anna, y, m]);
    expect((await mine(anna))[0].state).toBe('closed');
    expect((await b.call(own.POST, { body: { dates: [BEFORE] } })).status).toBe(409);
    expect((await b.db.query(`select 1 from zt_time_entries`)).rows).toEqual([]);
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
  const week = await teamWeek(b.db, org, s.user, addDays(MONDAY, 7));
  expect(week.days.map((d) => d.oncall.map((x) => [x.name, x.own]))).toEqual(Array(7).fill([['Bert Bein', false]]));
  await away(bert, addDays(MONDAY, 7), addDays(MONDAY, 7));
  expect((await teamWeek(b.db, org, s.user, addDays(MONDAY, 7))).days[0].oncall).toEqual([]);
});
