import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as vacation from '@/app/api/admin/vacation/route';
import * as users from '@/app/api/admin/users/route';
import { handler } from '@/lib/api';
import { recordsOf } from '@/lib/remove-person';

let b: Bench;
let owner: string;
let admin: string;
beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  admin = await b.addUser('admin', 'Ada Admin');
});
afterAll(async () => {
  await b.close();
});
/** An account nobody has signed in to. */
const fresh = async (name: string, role: 'employee' | 'manager' | 'owner' = 'employee') => {
  const id = await b.addUser(role, name);
  await b.db.query(`delete from zt_sessions where user_id = $1`, [id]);
  return id;
};
const remove = (ids: string[]) => b.call(users.DELETE, { method: 'DELETE', body: { ids } });

it('an account created by mistake goes with everything that came with it, and the log no longer names the person', async () => {
  await b.as(admin);
  const made = await b.call(users.POST, { body: { email: 'irr@example.at', name: 'Ines Irrtum', role: 'employee', employment: { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2020-01-01' }, sendInvite: true, sendOnboarding: false } });
  const id = made.body.user.id as string;
  expect((await b.call(vacation.POST, { body: { userId: id, kind: 'start', date: '2026-09-01', days: 5, note: null } })).status).toBe(201);
  expect((await b.db.query(`select 1 from zt_mail_log where to_email = 'irr@example.at'`)).rows).toHaveLength(1);
  expect((await remove([id])).body).toEqual({ removed: [id], kept: [] });
  expect((await b.db.query(`select 1 from zt_users where id = $1`, [id])).rows).toEqual([]);
  expect((await b.db.query(`select 1 from zt_mail_log where to_email = 'irr@example.at'`)).rows).toEqual([]);
  const { rows: log } = await b.db.query<{ action: string; before: unknown; after: unknown }>(`select action, before, after from zt_audit_log where entity = 'user' and entity_id = $1 order by id`, [id]);
  expect(log.map((l) => l.action)).toContain('user.remove');
  expect(log.every((l) => l.before === null && l.after === null)).toBe(true);
});

it('whoever has records, signed in or leads a team stays, and the others of the list go', async () => {
  await b.as(admin);
  const [clean, worked, away, planned, seen, boss, held] = [await fresh('Clara Leer'), await fresh('Willi Werk'), await fresh('Alma Abwesend'), await fresh('Paula Plan'), await fresh('Lea Login'), await fresh('Boris Boss', 'manager'), await fresh('Hanna Halt')];
  await b.entry(worked, '2026-09-07', '08:00', '12:00');
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'sick','2026-09-07','2026-09-07','approved')`, [b.orgId, away]);
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time) values ($1,$2,'2026-09-07','06:00','12:00')`, [b.orgId, planned]);
  await b.db.query(`update zt_users set last_login_at = now() where id = $1`, [seen]);
  await b.db.query(`update zt_users set manager_id = $2 where id = $1`, [worked, boss]);
  await b.db.query(`update zt_users set retention_hold = 'Verfahren' where id = $1`, [held]);
  const r = (await remove([clean, worked, away, planned, seen, boss, held])).body;
  expect(r.removed).toEqual([clean]);
  expect(Object.fromEntries(r.kept.map((k: { name: string; reason: string }) => [k.name, k.reason]))).toEqual({
    'Alma Abwesend': 'Es gibt schon Abwesenheiten.',
    'Boris Boss': 'Es gibt schon ein Team, für das sie Führungskraft ist.',
    'Hanna Halt': 'Es gilt eine Löschsperre.',
    'Lea Login': 'Die Person hat sich schon angemeldet.',
    'Paula Plan': 'Es gibt schon Schichten im Dienstplan.',
    'Willi Werk': 'Es gibt schon Zeiten.',
  });
  // a deleted entry is still a record
  await b.db.query(`update zt_time_entries set deleted_at = now() where user_id = $1`, [worked]);
  expect((await recordsOf(b.db, b.orgId, [worked])).size).toBe(1);
});

it('stays where the plan, a notice or the log still needs the person', async () => {
  await b.as(admin);
  const [moved, offered, reminded, renamed] = [await fresh('Mona Verschoben'), await fresh('Ole Angebot'), await fresh('Rita Hinweis'), await fresh('Udo Umbenannt')];
  const other = await fresh('Berta Bleibt');
  // published for one person, then given to another in the draft
  const { rows: shift } = await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, published) values ($1,$2,'2026-09-08','06:00','12:00',$3) returning id`, [b.orgId, other, JSON.stringify({ userId: moved })]);
  await b.db.query(`insert into zt_shift_offers (org_id, shift_id, user_id, offered) values ($1,$2,$3,$4)`, [b.orgId, shift[0].id, other, JSON.stringify({ userId: offered })]);
  const { rows: notices } = await b.db.query<{ id: string }>(`insert into zt_notices (id, org_id, title, body, audience, vacation_year) values (gen_random_uuid(),$1,'Alter Urlaub','…','{}',2026), (gen_random_uuid(),$1,'Betriebsausflug','…','{}',null) returning id`, [b.orgId]);
  const clean = await fresh('Nora Namenlos');
  await b.db.query(`insert into zt_notice_recipients (notice_id, user_id) values ($1,$2), ($3,$4)`, [notices[0].id, reminded, notices[1].id, clean]);
  await b.db.query(`insert into zt_audit_log (org_id, actor_id, action, entity) values ($1,$2,'login','session')`, [b.orgId, renamed]);
  const r = (await remove([moved, offered, reminded, renamed, clean])).body;
  expect(r.removed).toEqual([clean]);
  expect(r.kept.map((k: { name: string; reason: string }) => `${k.name}: ${k.reason}`)).toEqual(['Mona Verschoben: Es gibt schon Schichten im Dienstplan.', 'Ole Angebot: Es gibt schon Schichten im Dienstplan.', 'Rita Hinweis: Es gibt schon Mitteilungen, die ein Nachweis sind.', 'Udo Umbenannt: Die Person hat die App schon benutzt.']);
  // a notice that only went to the removed account goes as well
  expect((await b.db.query(`select title from zt_notices where org_id = $1`, [b.orgId])).rows).toEqual([{ title: 'Alter Urlaub' }]);
});

it('other entries of the log no longer mention the person, unless somebody else has the name', async () => {
  await b.as(admin);
  const [gone, twice] = [await fresh('Nora Namenlos'), await fresh('Eva Doppelt')];
  await fresh('Eva Doppelt');
  await b.db.query(`insert into zt_audit_log (org_id, actor_id, action, entity, after) values ($1,$2,'department.create','department',$3)`, [b.orgId, admin, JSON.stringify({ name: 'Küche', people_added: ['Nora Namenlos', 'Eva Doppelt'] })]);
  expect((await remove([gone, twice])).body.removed).toHaveLength(2);
  const { rows } = await b.db.query<{ after: { name: string; people_added: string[] } }>(`select after from zt_audit_log where entity = 'department'`);
  expect([rows[0].after.name, rows[0].after.people_added[1], JSON.stringify(rows).includes('Nora')]).toEqual(['Küche', 'Eva Doppelt', false]);
});

it('a record for somebody who has just been removed is refused in plain words', async () => {
  const res = await handler(async () => {
    await b.entry('00000000-0000-4000-8000-000000000000', '2026-09-07', '08:00', '12:00');
    return new Response();
  })(new Request('http://localhost/x', { method: 'POST' }), { params: {} });
  expect([res.status, (await res.json()).error]).toEqual([409, 'Das gibt es inzwischen nicht mehr. Bitte die Seite neu laden.']);
});

it('is for admins, not for oneself, owners only by owners, and nobody of another company', async () => {
  const id = await fresh('Mia Muster');
  const second = await fresh('Otto Inhaber', 'owner');
  await b.as(await b.addUser('manager', 'Nina Leitung'));
  expect((await remove([id])).status).toBe(401);
  await b.as(admin);
  expect((await remove([admin])).status).toBe(400);
  expect((await remove([second])).status).toBe(403);
  const { rows } = await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere') returning id`);
  const { rows: other } = await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role) values ($1,'x@example.at','Xaver Fremd','employee') returning id`, [rows[0].id]);
  expect((await remove([other[0].id])).body).toEqual({ removed: [], kept: [] });
  await b.as(owner);
  expect((await remove([second, id])).body.removed).toHaveLength(2);
});
