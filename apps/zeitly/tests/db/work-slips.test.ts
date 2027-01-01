/** Work slips: filled in at the customer's, signed there on the phone, billed by the office. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as office from '@/app/api/admin/slips/route';
import * as org from '@/app/api/admin/org/route';
import * as all from '@/app/api/export/slips/route';
import * as one from '@/app/api/slips/[id]/route';
import * as own from '@/app/api/slips/route';
import { addDays, toISODate } from '@/domain/time';
import { runRetention } from '@/lib/maintenance';
import { bookedJobs, listSlips, missingHours } from '@/lib/work-slips';

let b: Bench;
let owner: string, andi: string, dejan: string, lead: string, berger: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
const STROKES = [[10, 100, 80, 40, 150, 120], [200, 100, 260, 90]];
const SLIP = () => ({
  request: randomUUID(),
  date: TODAY,
  projectId: berger as string | null,
  customer: 'Familie Berger',
  done: 'Siphon getauscht, Dichtheit geprüft',
  material: ['1 Siphon 5/4"', '2 Eckventile'],
  lines: [{ label: 'Arbeit', minutes: 90 }, { label: 'Fahrt', minutes: 30 }],
  signature: { name: 'Eva Berger', strokes: STROKES, at: new Date().toISOString() } as object | null,
});
const save = async (who: string, change: object = {}) => {
  await b.as(who);
  return b.call(own.POST, { body: { ...SLIP(), ...change } });
};
const allow = async (on: boolean) => {
  await b.as(owner);
  expect((await b.call(org.PATCH, { body: { workSlips: on } })).status).toBe(200);
};
const pdf = async (res: Response) => pdfText(Buffer.from(await res.arrayBuffer()));
const get = (route: { GET: typeof one.GET }, url = 'http://localhost/', params: Record<string, string> = {}) => route.GET(new Request(url), { params });

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Thomas Wagner');
  lead = await b.addUser('manager', 'Lea Leitung');
  andi = await b.addUser('employee', 'Andreas Pichler');
  dejan = await b.addUser('employee', 'Dejan Jovanović');
  berger = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name, customer, hourly_rate) values ($1,'B-1','Bad Berger','Familie Berger',95) returning id`, [b.orgId])).rows[0].id;
});
beforeEach(async () => {
  await b.db.query(`delete from zt_work_slips where org_id = $1`, [b.orgId]);
  await b.db.query(`delete from zt_time_entries where org_id = $1`, [b.orgId]);
  await allow(true);
});
afterAll(() => b.close());

it('a signed slip gets a number, and the customer reads on it what was done', async () => {
  const r = await save(andi);
  expect([r.status, r.body.slip]).toEqual([201, { id: expect.any(String), no: 1 }]);
  expect((await save(dejan)).body.slip.no).toBe(2);
  await b.as(andi);
  const res = await get(one, undefined, { id: r.body.slip.id });
  expect([res.status, res.headers.get('content-disposition')]).toEqual([200, `inline; filename="Arbeitsschein_1_${TODAY}.pdf"`]);
  const text = await pdf(res);
  for (const x of ['Arbeitsschein Nr. 1', 'Familie Berger', 'Bad Berger (B-1)', 'Andreas Pichler', 'Siphon getauscht', '2 Eckventile', 'Arbeit', '1:30 h', 'Fahrt', '2:00 h', 'Eva Berger']) expect(text).toContain(x);
  // what an hour costs is for the office
  expect(text).not.toContain('95');
});

it('sent twice after a lost answer it is one slip', async () => {
  const slip = SLIP();
  const [x, y] = [await save(andi, slip), await save(andi, slip)];
  expect([x.status, y.status, y.body.slip]).toEqual([201, 200, x.body.slip]);
  // the same key of somebody else is not theirs
  expect((await save(dejan, slip)).body.slip.no).toBe(2);
});

it('without the customer there it is kept without a signature', async () => {
  const { id } = (await save(andi, { signature: null })).body.slip;
  await b.as(andi);
  expect(await pdf(await get(one, undefined, { id }))).toContain('Ohne Unterschrift');
});

it('what makes no slip is refused', async () => {
  const now = Date.now();
  const at = (ms: number) => ({ name: 'Eva Berger', strokes: STROKES, at: new Date(now + ms).toISOString() });
  for (const bad of [
    { projectId: null, customer: '' }, // for whom?
    { done: '', material: [], lines: [] },
    { signature: { ...at(0), strokes: [] } },
    { signature: { ...at(0), name: ' ' } },
    { signature: { ...at(0), strokes: [[1, 2, 3]] } },
    { signature: { ...at(0), strokes: [[1, 2, 900, 2]] } },
    { lines: [{ label: 'Arbeit', minutes: 1500 }] },
    { date: addDays(TODAY, 1) },
    { date: addDays(TODAY, -40) },
    { projectId: randomUUID() },
  ]) expect((await save(andi, bad)).status, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
  expect((await listSlips(b.db, b.orgId, {})).length).toBe(0);
  // a phone whose clock is wrong: the time of arrival counts
  const { id } = (await save(andi, { signature: at(86_400_000) })).body.slip;
  expect(new Date((await listSlips(b.db, b.orgId, {})).find((x) => x.id === id)!.signedAt!).getTime()).toBeLessThan(Date.now() + 5000);
});

it('a company without projects writes down the customer', async () => {
  const { id } = (await save(andi, { projectId: null, customer: 'Maier OG' })).body.slip;
  expect((await listSlips(b.db, b.orgId, {}))[0]).toMatchObject({ id, customer: 'Maier OG', project: null });
});

it('only where the company wants it, and only own ones are seen', async () => {
  const { id } = (await save(andi)).body.slip;
  for (const [who, status] of [[dejan, 404], [lead, 404], [andi, 200], [owner, 200]] as const) {
    await b.as(who);
    expect((await get(one, undefined, { id })).status).toBe(status);
  }
  await allow(false);
  expect((await save(andi)).status).toBe(403);
  await b.as(andi);
  expect((await get(one, undefined, { id })).status).toBe(200);
});

it('a slip stays as it was signed when the project changes later', async () => {
  const { id } = (await save(andi)).body.slip;
  await b.db.query(`update zt_projects set name = 'Bad Neu', customer = 'Jemand anderer' where id = $1`, [berger]);
  await b.as(andi);
  const text = await pdf(await get(one, undefined, { id }));
  await b.db.query(`update zt_projects set name = 'Bad Berger', customer = 'Familie Berger' where id = $1`, [berger]);
  expect(text).toContain('Bad Berger');
  expect(text).not.toContain('Jemand anderer');
});

it('the office marks what is on an invoice, prints the open ones together and takes out a wrong one', async () => {
  const ids = [(await save(andi)).body.slip.id, (await save(dejan, { done: 'Therme gewartet' })).body.slip.id, (await save(dejan, { done: 'Falscher Kunde' })).body.slip.id];
  await b.as(andi);
  expect((await b.call(office.PATCH, { body: { ids, billed: true } })).status).toBe(401);
  await b.as(owner);
  expect((await b.call(office.PATCH, { body: { ids: [ids[0]], billed: true } })).body).toEqual({ changed: 1 });
  expect((await b.call(office.DELETE, { body: { id: ids[2] } })).status).toBe(200);
  expect((await listSlips(b.db, b.orgId, { open: true })).map((x) => x.id)).toEqual([ids[1]]);
  const text = await pdf(await get(all, 'http://localhost/?offen=1'));
  expect(text).toContain('Therme gewartet');
  expect(text).not.toContain('Arbeitsschein Nr. 1');
  // one that is on an invoice is not taken out
  expect((await b.call(office.DELETE, { body: { id: ids[0] } })).status).toBe(409);
  expect((await b.call(office.PATCH, { body: { ids: [ids[0]], billed: false } })).body).toEqual({ changed: 1 });
  // the number of the one taken out is not given again
  expect((await save(andi)).body.slip.no).toBe(4);
  const { rows } = await b.db.query<{ action: string }>(`select action from zt_audit_log where org_id = $1 and action like 'slip.%' order by id`, [b.orgId]);
  expect(rows.map((r) => r.action).slice(-5)).toEqual(['slip.create', 'slip.billed', 'slip.delete', 'slip.billed', 'slip.create']);
});

it('offers what was booked on the job that day', async () => {
  const add = (user: string, type: string, start: string, end: string, note: string | null, project: string | null = berger) =>
    b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, project_id, note, source) values ($1,$2,$3,$4::timestamp at time zone 'Europe/Vienna',$5::timestamp at time zone 'Europe/Vienna',0,$6,'field',$7,$8,'manual')`, [b.orgId, user, TODAY, `${TODAY} ${start}`, `${TODAY} ${end}`, type, project, note]);
  await add(andi, 'work', '08:00', '09:30', 'Siphon getauscht');
  await add(andi, 'travel', '07:30', '08:00', null);
  await add(andi, 'work', '10:00', '11:00', null, null);
  await add(dejan, 'work', '08:00', '12:00', 'nicht meines');
  const jobs = await bookedJobs(b.db, await b.org(), await b.user(andi), addDays(TODAY, -7), TODAY);
  expect(jobs).toEqual([{ date: TODAY, projectId: berger, work: 90, travel: 30, done: 'Siphon getauscht', written: false }]);
  // the office hears of hours that are on paper but not in the records, and of no other
  const same = (await save(andi, { lines: [{ label: 'Arbeit', minutes: 95 }, { label: 'Fahrt', minutes: 30 }, { label: 'Helfer', minutes: 300 }] })).body.slip.id;
  const wrong = (await save(dejan)).body.slip.id;
  // one slip for the visit is enough, whoever of the two wrote it
  expect((await bookedJobs(b.db, await b.org(), await b.user(dejan), addDays(TODAY, -7), TODAY)).map((j) => j.written)).toEqual([true]);
  const check = async () => missingHours(b.db, await b.org(), await listSlips(b.db, b.orgId, {}));
  expect([...(await check())]).toEqual([[wrong, 240]]);
  // a second visit on the same day counts together with the first
  const second = (await save(andi, { lines: [{ label: 'Arbeit', minutes: 60 }] })).body.slip.id;
  expect(new Set((await check()).keys())).toEqual(new Set([same, second, wrong]));
});

it('goes when the papers of an invoice may go', async () => {
  const old = `${Number(TODAY.slice(0, 4)) - 9}-05-04`;
  const some = `${Number(TODAY.slice(0, 4)) - 4}-05-04`;
  const ids = [(await save(andi)).body.slip.id, (await save(andi)).body.slip.id];
  await b.db.query(`update zt_work_slips set date = $2 where id = $1`, [ids[0], old]);
  await b.db.query(`update zt_work_slips set date = $2 where id = $1`, [ids[1], some]);
  await runRetention(b.db, b.orgId, { id: owner, email: null, ip: null });
  expect((await listSlips(b.db, b.orgId, {})).map((x) => x.id)).toEqual([ids[1]]);
});
