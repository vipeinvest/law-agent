import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as journal from '@/app/api/export/journal/route';
import * as periods from '@/app/api/periods/route';
import { createDb } from '@/db/client';
import { migrate } from '@/db/migrate';
import { MIGRATIONS } from '@/db/migrations';
import { seedDemo } from '@/db/seed-demo';
import { getOrgBySlug, type UserRow } from '@/lib/org';
import { evaluateUserMonth } from '@/lib/period';
import { backfillSnapshots, listBackfillDifferences } from '@/lib/period-backfill';

describe('months approved before snapshots existed', () => {
  let b: Bench;
  let admin: string;
  beforeAll(async () => {
    b = await createBench();
    admin = await b.addUser('admin', 'Manu Admin');
  });
  afterAll(async () => {
    await b.close();
  });
  const read = async (u: string, m: number) => evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, m);
  async function approve(u: string, m: number) {
    await b.as(admin);
    expect((await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: u, year: 2026, month: m } })).status).toBe(200);
  }
  /** Turns the row into what the earlier version stored. */
  const asBefore = (u: string, summary?: string) => b.db.query(`update zt_periods set snapshot = null, summary = coalesce($2::jsonb, summary - 'oncallMinutes' - 'oncallDays') where user_id = $1`, [u, summary ?? null]);

  it('a month the version before opened and approved again is stored anew', async () => {
    const u = await b.addUser('employee', 'Rück Schritt', { startDate: '2026-09-01' });
    await approve(u, 9);
    // that version writes the status and its own figures and leaves what it does not know
    await b.db.query(`update zt_periods set status = 'reopened' where user_id = $1`, [u]);
    await b.entry(u, '2026-09-07', '08:00', '16:30', 30);
    await b.db.query(`update zt_periods set status = 'approved', approved_at = now(), balance_end = balance_start + 480, summary = summary || '{"workedMinutes":480}' where user_id = $1`, [u]);
    expect((await backfillSnapshots(b.db)).frozen).toBe(1);
    expect((await read(u, 9)).summary).toMatchObject({ workedMinutes: 480 });
    await b.db.query(`update zt_periods set status = 'exported' where user_id = $1`, [u]); // still closed
    expect((await b.db.query<{ kept: boolean }>(`select snapshot is not null as kept from zt_periods where user_id = $1`, [u])).rows).toEqual([{ kept: true }]);
    for (const t of [`zt_periods where user_id = '${u}'`, `zt_audit_log where action = 'period.backfill'`]) await b.db.query(`delete from ${t}`);
  });

  it('keeps the approved figures, lists what would differ today and runs once', async () => {
    const u = await b.addUser('employee', 'Alt Bestand', { startDate: '2026-09-01' });
    await b.entry(u, '2026-09-07', '08:00', '16:30', 30);
    await approve(u, 9);
    const same = await b.addUser('employee', 'Gleich Geblieben', { startDate: '2026-09-01' });
    await approve(same, 9);
    const before = (await read(u, 9)).summary;
    await asBefore(u);
    await asBefore(same);
    // since the approval: other contract, and a sick note that reached the month
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [u]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-09-08','2026-09-09','sick','approved')`, [b.orgId, u]);

    const [one, two] = await Promise.all([backfillSnapshots(b.db), backfillSnapshots(b.db)]);
    expect(one.failed + two.failed).toBe(0);
    expect((await backfillSnapshots(b.db)).frozen).toBe(0);
    const log = await b.db.query(`select after from zt_audit_log where action = 'period.backfill'`);
    expect(log.rows).toHaveLength(2);

    const after = await read(u, 9);
    // week targets were not stored with the approval and are the only part taken from today's calculation
    const figures = (x: typeof before) => JSON.parse(JSON.stringify({ ...x, weeks: x.weeks.map((w) => ({ ...w, targetMinutes: null })) }));
    expect(figures(after.summary)).toEqual(figures(before));
    const list = await listBackfillDifferences(b.db, b.orgId);
    expect(list.map((x) => x.name)).toEqual(['Alt Bestand']);
    expect(list[0].differences).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 22 * 480, recalculated: 22 * 360 });
    expect(list[0].differences).toContainEqual({ field: 'sick', label: 'Krankenstand', unit: 'days', stored: 0, recalculated: 2 });
    // the document does not claim more than is on record
    await b.as(admin);
    const pdf = await pdfText(new Uint8Array(await (await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=9&userId=${u}` })).res.arrayBuffer()));
    expect(pdf).toContain('nachträglich ergänzt');
  });

  it('keeps the stored balance when no figures were stored with the approval', async () => {
    const u = await b.addUser('employee', 'Leer Gespeichert', { startDate: '2026-09-01' });
    await approve(u, 9);
    await b.db.query(`update zt_periods set balance_start = 0, balance_end = 185 where user_id = $1`, [u]);
    await asBefore(u, '{}');
    // read before the backfill got there: the month is completed on the spot
    const { summary, differences } = await read(u, 9);
    expect(summary.balanceEndMinutes).toBe(185);
    expect(summary.targetMinutes).toBe(22 * 480);
    expect(differences.map((d) => d.field)).toContain('balanceChange');
    expect((await read(u, 10)).summary.balanceStartMinutes).toBe(185);
  });

  it('keeps the carried balance when an earlier month was never closed', async () => {
    const u = await b.addUser('employee', 'Luecke Davor', { startDate: '2026-08-01' });
    await approve(u, 10); // August and September stay open: -21*8 -22*8 h
    const start = (await read(u, 11)).summary.balanceStartMinutes;
    await asBefore(u);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [u]);
    expect((await read(u, 11)).summary.balanceStartMinutes).toBe(start);
    // closing the missing months later corrects it
    await approve(u, 8);
    await approve(u, 9);
    const nov = (await read(u, 11)).summary;
    expect(nov.balanceStartMinutes).toBe(start + (21 + 22) * 120);
    expect(nov.balanceCorrectionMinutes).toBe((21 + 22) * 120);
  });
});

describe('migration of existing months', () => {
  it('takes the submitter from the audit log and removes dates that were never given', async () => {
    const db = await createDb({ kind: 'pglite' });
    for (const m of MIGRATIONS.filter((x) => x.name < '0003')) await db.exec(m.sql);
    const id = async (sql: string, p: unknown[] = []) => (await db.query<{ id: string }>(sql, p)).rows[0].id;
    const org = await id(`insert into zt_orgs (slug, name) values ('alt','Alt') returning id`);
    const emp = await id(`insert into zt_users (org_id, email, name, role) values ($1,'e@example.at','E','employee') returning id`, [org]);
    const boss = await id(`insert into zt_users (org_id, email, name, role) values ($1,'b@example.at','B','manager') returning id`, [org]);
    let t = 0;
    const row = (month: number, status: string) => id(`insert into zt_periods (org_id, user_id, year, month, status, submitted_at, approved_by, approved_at) values ($1,$2,2026,$3,$4,'2026-10-01','${boss}','2026-10-02') returning id`, [org, emp, month, status]);
    const log = (p: string, action: string, actor: string, before: string | null) => db.query(`insert into zt_audit_log (org_id, actor_id, action, entity, entity_id, before, at) values ($1,$2,$3,'period',$4,$5, timestamptz '2026-10-01' + $6 * interval '1 minute')`, [org, actor, action, p, before, ++t]);
    const own = await row(1, 'approved');
    await log(own, 'period.submit', emp, null);
    await log(own, 'period.approve', boss, '{}');
    const onBehalf = await row(2, 'exported');
    await log(onBehalf, 'period.submit', boss, null);
    const direct = await row(3, 'approved');
    await log(direct, 'period.approve', boss, null);
    const reopened = await row(4, 'reopened');
    await log(reopened, 'period.submit', emp, null);
    await log(reopened, 'period.reopen', boss, '{}');
    const again = await row(5, 'submitted');
    await log(again, 'period.approve', boss, null);
    await log(again, 'period.reopen', boss, '{}');
    await log(again, 'period.submit', emp, '{}');
    const noLog = await row(6, 'approved');

    await db.exec(MIGRATIONS.find((x) => x.name.startsWith('0003'))!.sql);
    const { rows } = await db.query<{ id: string; submitted_by: string | null; submitted: boolean; approved: boolean }>(`select id, submitted_by, submitted_at is not null as submitted, approved_at is not null as approved from zt_periods`);
    const got = (x: string) => {
      const { submitted_by, submitted, approved } = rows.find((r) => r.id === x)!;
      return [submitted_by === emp ? 'emp' : submitted_by === boss ? 'boss' : null, submitted, approved];
    };
    expect(got(own)).toEqual(['emp', true, true]);
    expect(got(onBehalf)).toEqual(['boss', true, true]);
    expect(got(direct)).toEqual([null, false, true]);
    expect(got(reopened)).toEqual([null, false, false]);
    expect(got(again)).toEqual(['emp', true, false]);
    expect(got(noLog)).toEqual([null, true, true]); // nothing on record: stays as it is
    await db.close();
  });
});

describe('migration after an earlier retention run', () => {
  it('starts the time account with the first month left', async () => {
    const db = await createDb({ kind: 'pglite' });
    for (const m of MIGRATIONS.filter((x) => x.name < '0003')) await db.exec(m.sql);
    const id = async (sql: string, p: unknown[] = []) => (await db.query<{ id: string }>(sql, p)).rows[0].id;
    const company = (slug: string) => id(`insert into zt_orgs (slug, name) values ($1,$1) returning id`, [slug]);
    const person = (org: string, name: string, startDate: string) => id(`insert into zt_users (org_id, email, name, role, employment) values ($1,$2,$2,'employee',$3) returning id`, [org, `${name}@example.at`, JSON.stringify({ startDate, openingBalanceMinutes: 60 })]);
    const month = (org: string, user: string, year: number, start: number) => db.query(`insert into zt_periods (org_id, user_id, year, month, status, balance_start, balance_end) values ($1,$2,$3,1,'approved',$4,$4 + 10)`, [org, user, year, start]);
    const [cleaned, other] = [await company('gelöscht'), await company('ohne')];
    await db.query(`insert into zt_audit_log (org_id, action, entity, after) values ($1,'retention.run','org','{"cutoffDate":"2018-12-31"}')`, [cleaned]);
    const users = { cut: await person(cleaned, 'cut', '2015-03-01'), later: await person(cleaned, 'later', '2020-01-01'), none: await person(other, 'none', '2015-03-01') };
    await month(cleaned, users.cut, 2020, 480);
    await month(cleaned, users.cut, 2019, 300);
    await month(cleaned, users.later, 2020, 60);
    await month(other, users.none, 2019, 60);
    const run = async () => {
      for (const m of MIGRATIONS.filter((x) => x.name.startsWith('0003'))) await db.exec(m.sql);
      return Object.fromEntries((await db.query<{ name: string; history_cut: unknown }>(`select name, history_cut from zt_users`)).rows.map((r) => [r.name.split('@')[0], r.history_cut]));
    };
    const expected = { cut: { year: 2019, month: 1, balance: 300, openingBalance: 60 }, later: null, none: null };
    expect(await run()).toEqual(expected);
    expect(await run()).toEqual(expected);
    await db.close();
  });
});

describe('demo data', () => {
  it('has months that were really submitted and approved', async () => {
    const db = await createDb({ kind: 'pglite' });
    await migrate(db);
    await seedDemo(db);
    const { rows } = await db.query<{ id: string; user_id: string; year: number; month: number; submitted_by: string; days: number; origin: string }>(`select id, user_id, year, month, submitted_by, jsonb_array_length(snapshot->'summary'->'days') as days, snapshot->>'origin' as origin from zt_periods where status = 'approved' and org_id = (select id from zt_orgs where slug = 'steinerfood')`);
    expect(rows).toHaveLength(2);
    const org = (await getOrgBySlug(db, 'steinerfood'))!;
    for (const p of rows) {
      expect(p.days).toBeGreaterThan(27);
      expect(p.origin).toBe('approval');
      expect(p.submitted_by).toBe(p.user_id);
      const user = (await db.query<UserRow>(`select * from zt_users where id = $1`, [p.user_id])).rows[0];
      const { summary: s, submission } = await evaluateUserMonth(db, org, user, p.year, p.month);
      expect(submission).toEqual({ by: 'employee', name: user.name });
      expect(s.workedMinutes).toBeGreaterThan(0);
      expect(s.balanceEndMinutes).toBe(s.days.reduce((a, d) => a + d.workedMinutes + d.creditMinutes - d.targetMinutes, s.balanceStartMinutes));
    }
    expect(await listBackfillDifferences(db, org.id)).toEqual([]);
    await db.close();
  });
});
