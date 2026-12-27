/** Who has not clocked in for a shift that has begun hears about it once, and so does the manager. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { addOrg, addUser, mails as sent, openTestDb, provider } from '../support/app';
import type { Db } from '@/db/client';
import { tellOfLate } from '@/lib/late';

vi.setConfig({ testTimeout: 30_000 });
const EMP = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5, 6, 7], targetMode: 'plan', startDate: '2026-01-01' };
let db: Db;
let org: string;
let lead: string;
const news = () => sent.splice(0).reverse();
const at = (time: string, day = '10') => vi.setSystemTime(new Date(`2026-11-${day}T${time}:00+01:00`));
const person = async (name: string, more: object = {}) => {
  const id = await addUser(db, org, `${name.toLowerCase()}@firma.at`, { name, employment: EMP, ...more });
  await db.query(`update zt_users set manager_id = $2, last_login_at = '2026-11-01', phone = '0664 1' where id = $1`, [id, lead]);
  return id;
};
const shift = (id: string, start: string, end: string, status = 'published') => db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) values ($1,$2,'2026-11-10',$3,$4,0,$5)`, [org, id, start, end, status]);
const to = (mails: ReturnType<typeof news>) => mails.map((m) => `${m.to} ${m.subject}`).sort();

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date('2026-11-10T02:00:00Z'), toFake: ['Date'] });
  db = await openTestDb();
});
afterAll(async () => {
  vi.useRealTimers();
  await db.close();
});
beforeEach(async () => {
  provider.ok = true;
  await db.exec(`delete from zt_orgs; delete from zt_audit_log; delete from zt_rate_limits`);
  org = await addOrg(db, 'baeckerei');
  await db.query(`update zt_orgs set settings = settings || '{"tellLate":true}' where id = $1`, [org]);
  lead = await addUser(db, org, 'chefin@firma.at', { name: 'Hanna Brot', role: 'owner', employment: { ...EMP, recordsTime: false } });
  news();
});

it('tells both once, a quarter of an hour after the start and in the language of the person', async () => {
  const lukas = await person('Lukas');
  const ayse = await person('Ayse', { lang: 'tr' });
  await db.query(`update zt_users set lang = 'tr' where id = $1`, [ayse]);
  await shift(lukas, '03:00', '11:00');
  await shift(ayse, '03:00', '11:00');
  at('03:14');
  expect(await tellOfLate(db)).toEqual({ told: 0, failed: 0 });
  at('03:15');
  expect(await tellOfLate(db)).toEqual({ told: 3, failed: 0 });
  const mails = news();
  expect(to(mails)).toEqual(['ayse@firma.at Henüz giriş yapmadın', 'chefin@firma.at Nicht eingestempelt: 2 Personen', 'lukas@firma.at Noch nicht eingestempelt']);
  expect(mails.find((m) => m.to === 'chefin@firma.at')!.text).toContain('Lukas  geplant 03:00–11:00, Tel. 0664 1');
  at('03:20');
  expect(await tellOfLate(db)).toEqual({ told: 0, failed: 0 });
  expect((await db.query(`select 1 from zt_audit_log where action = 'timer.late_told'`)).rows).toHaveLength(4); // each mail about each person
});

it('leaves everybody alone who is there, away, not planned, by hand or without a way to clock in', async () => {
  const names = ['Da', 'Fertig', 'Krank', 'Halb', 'Gefragt', 'Entwurf', 'Hand', 'Plan', 'Fremd', 'Weg'];
  const ids: Record<string, string> = {};
  for (const n of names) ids[n] = await person(n, n === 'Plan' ? { employment: { ...EMP, autoAdoptPlan: true } } : {});
  for (const n of names) await shift(ids[n], '03:00', '11:00', n === 'Entwurf' ? 'draft' : 'published');
  await db.query(`insert into zt_timers (org_id, user_id, started_at) values ($1,$2,'2026-11-10T02:05:00Z')`, [org, ids.Da]);
  await db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,'2026-11-10','2026-11-10T01:55:00Z','2026-11-10T02:10:00Z',0,'work','office','timer')`, [org, ids.Fertig]);
  for (const [n, type, half, status] of [['Krank', 'sick', false, 'approved'], ['Halb', 'vacation', true, 'approved'], ['Gefragt', 'vacation', false, 'requested']]) await db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, half_day, status) values ($1,$2,'2026-11-10','2026-11-10',$3,$4,$5)`, [org, ids[n as string], type, half, status]);
  for (const d of ['03', '04', '05']) await db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, break_minutes, type, location, source) values ($1,$2,$3,480,0,'work','office','manual')`, [org, ids.Hand, `2026-11-${d}`]);
  await db.query(`update zt_users set last_login_at = null, invited_at = null where id = $1`, [ids.Fremd]);
  await db.query(`update zt_users set active = false where id = $1`, [ids.Weg]);
  at('03:30');
  expect(await tellOfLate(db)).toEqual({ told: 0, failed: 0 });
  expect(news()).toEqual([]);
});

it('says nothing without the setting, after the trial and long after the start', async () => {
  await shift(await person('Lukas'), '03:00', '11:00');
  at('04:16');
  expect((await tellOfLate(db)).told).toBe(0);
  at('03:30');
  await db.query(`update zt_orgs set trial_ends_at = '2026-11-01' where id = $1`, [org]);
  expect((await tellOfLate(db)).told).toBe(0);
  await db.query(`update zt_orgs set trial_ends_at = null, settings = settings - 'tellLate' where id = $1`, [org]);
  expect((await tellOfLate(db)).told).toBe(0);
});

it('the second part of the day counts on its own, somebody without an address is reported to the manager, and a failed mail is sent again', async () => {
  const mia = await person('Mia');
  await db.query(`update zt_users set email = null where id = $1`, [mia]);
  await shift(mia, '03:00', '06:00');
  await shift(mia, '08:00', '11:00');
  at('03:20');
  expect((await tellOfLate(db)).told).toBe(0); // neither address nor PIN: cannot clock in
  await db.query(`insert into zt_pins (user_id, org_id, pin_hash) values ($1,$2,'x')`, [mia, org]);
  provider.ok = false;
  expect(await tellOfLate(db)).toEqual({ told: 0, failed: 1 });
  provider.ok = true;
  news();
  expect((await tellOfLate(db)).told).toBe(1);
  expect(to(news())).toEqual(['chefin@firma.at Nicht eingestempelt: Mia']);
  at('08:20');
  expect((await tellOfLate(db)).told).toBe(1);
  expect(news()[0].text).toContain('geplant 08:00–11:00');
});

it('the shift people know counts, not a change that is still to be published', async () => {
  const lukas = await person('Lukas');
  await shift(lukas, '05:00', '11:00', 'draft');
  await db.query(`update zt_shifts set published = $1`, [JSON.stringify({ userId: lukas, date: '2026-11-10', start: '03:00', end: '11:00', breakMinutes: 0, location: 'office', projectId: null, note: null })]);
  at('03:20');
  expect((await tellOfLate(db)).told).toBe(2);
  at('05:20');
  expect((await tellOfLate(db)).told).toBe(0);
});

it('leaves out who has left, and a clock forgotten yesterday hides nobody', async () => {
  await shift(await person('Weg', { employment: { ...EMP, endDate: '2026-11-09' } }), '03:00', '11:00');
  const lukas = await person('Lukas');
  await shift(lukas, '03:00', '11:00');
  await db.query(`insert into zt_timers (org_id, user_id, started_at) values ($1,$2,'2026-11-09T04:00:00Z')`, [org, lukas]);
  at('03:20');
  await tellOfLate(db);
  expect(to(news())).toEqual(['chefin@firma.at Nicht eingestempelt: Lukas', 'lukas@firma.at Noch nicht eingestempelt']);
});

it('counts real minutes in the night the clocks change', async () => {
  const lukas = await person('Lukas');
  await db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) values ($1,$2,'2027-03-28','02:00','10:00',0,'published')`, [org, lukas]);
  vi.setSystemTime(new Date('2027-03-28T01:05:00Z')); // 03:05, five minutes after 02:00 would have been
  expect((await tellOfLate(db)).told).toBe(0);
  vi.setSystemTime(new Date('2027-03-28T01:20:00Z'));
  expect((await tellOfLate(db)).told).toBe(2);
  vi.setSystemTime(new Date('2026-11-10T02:00:00Z'));
});

it('an error half-way loses no mail to the manager', async () => {
  for (const n of ['Anna', 'Bert', 'Cora']) await shift(await person(n), '03:00', '11:00');
  at('03:20');
  let looks = 0;
  const broken = new Proxy(db, { get: (d, k) => (k === 'query' ? (q: string, v: unknown[]) => (q.includes('from zt_timers') && ++looks === 4 ? Promise.reject(new Error('gone')) : d.query(q, v)) : Reflect.get(d, k)) });
  vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
  expect(await tellOfLate(broken)).toEqual({ told: 2, failed: 1 });
  news();
  expect(await tellOfLate(db)).toEqual({ told: 2, failed: 0 });
  expect(to(news())).toEqual(['chefin@firma.at Nicht eingestempelt: 3 Personen', 'cora@firma.at Noch nicht eingestempelt']);
});

it('leaves out who clocks in while the mails go out, and gives up on an address that is refused', async () => {
  const anna = await person('Anna');
  await shift(anna, '03:00', '11:00');
  const bert = await person('Bert');
  await shift(bert, '03:00', '11:00');
  at('03:20');
  let looks = 0;
  const later = new Proxy(db, { get: (d, k) => (k === 'query' ? async (q: string, v: unknown[]) => {
    if (q.includes('from zt_timers') && ++looks === 3) await d.query(`insert into zt_timers (org_id, user_id, started_at) values ($1,$2,'2026-11-10T02:19:00Z')`, [org, bert]);
    return d.query(q, v);
  } : Reflect.get(d, k)) });
  await tellOfLate(later);
  expect(to(news())).toEqual(['anna@firma.at Noch nicht eingestempelt', 'chefin@firma.at Nicht eingestempelt: Anna']);

  await db.exec(`delete from zt_timers; delete from zt_rate_limits`);
  provider.ok = false;
  const failed = [];
  for (let i = 0; i < 5; i++) failed.push((await tellOfLate(db)).failed);
  expect(failed).toEqual([3, 3, 3, 0, 0]);
});
