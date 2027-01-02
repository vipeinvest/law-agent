import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/import/route';
import { listImports } from '@/lib/import';

/** Columns: date, employee, start, end, break, duration, project, note */
const mapping = { sheet: 'CSV', date: 0, employee: 1, start: 2, end: 3, breakMinutes: 4, duration: 5, project: 6, note: 7, defaultUserId: null, defaultLocation: 'office' };
let b: Bench;
let owner: string, lukas: string, mia: string;

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  lukas = await b.addUser('employee', 'Lukas Brandstätter');
  mia = await b.addUser('employee', 'Mia Maier');
  await b.addUser('employee', 'Eva Doppelt');
  await b.db.query(`insert into zt_users (org_id, email, name) values ($1, 'eva2@example.at', 'Eva Doppelt')`, [b.orgId]);
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_time_entries', 'zt_periods', 'zt_import_jobs', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.as(owner);
});
const row = (...cells: string[]) => [...cells, ...Array(8 - cells.length).fill('')];
const run = async (rows: string[][], dryRun = false) => (await b.call(api.POST, { body: { filename: 'dez.csv', mapping: { ...mapping, dryRun }, rows } })).body;
const undo = (id: string) => b.call(api.DELETE, { method: 'DELETE', url: `/?id=${id}` });
const present = async () => (await b.db.query<{ n: number }>(`select count(*)::int as n from zt_time_entries where deleted_at is null`)).rows[0].n;

const FILE = [
  row('01.12.2026', 'Lukas Brandstätter', '08:00', '16:30', '30', '', '', 'Büro'),
  row('02.12.2026', 'Brandstätter, Lukas', '22:00', '06:00', '0:30'),
  row('01.12.2026', 'mia maier', '', '', '', '8'),
  row('02.12.2026', 'Maier Mia', '-', '-', '', '7:30', '', 'Lager'),
  row('02.12.2026', 'Maier Mia', '', '', '', '7:30', '', 'Lager'),
];

describe('import', () => {
  it('the same file twice: everything once, then nothing', async () => {
    expect(await run(FILE, true)).toMatchObject({ dryRun: true, ok: 5, duplicates: 0, errorCount: 0 });
    expect(await present()).toBe(0);
    expect(await run(FILE)).toMatchObject({ ok: 5, duplicates: 0, errorCount: 0 });
    expect(await run(FILE, true)).toMatchObject({ ok: 0, duplicates: 5, errorCount: 0 });
    expect(await run(FILE)).toMatchObject({ ok: 0, duplicates: 5, errorCount: 0 });
    expect(await present()).toBe(5);
    const { rows } = await b.db.query(`select date, start_at, end_at, break_minutes, duration_minutes, source, note, created_by from zt_time_entries where user_id = $1 order by date`, [lukas]);
    expect(rows).toEqual([
      { date: '2026-12-01', start_at: '2026-12-01T07:00:00.000Z', end_at: '2026-12-01T15:30:00.000Z', break_minutes: 30, duration_minutes: null, source: 'import', note: 'Büro', created_by: owner },
      { date: '2026-12-02', start_at: '2026-12-02T21:00:00.000Z', end_at: '2026-12-03T05:00:00.000Z', break_minutes: 30, duration_minutes: null, source: 'import', note: null, created_by: owner },
    ]);
  });
  it('two clicks at the same time import once', async () => {
    const rs = await Promise.all([run(FILE), run(FILE)]);
    expect(rs.map((r) => r.ok).sort()).toEqual([0, 5]);
    expect(await present()).toBe(5);
  });
  it('the preview names every problem and the import skips the same rows', async () => {
    const bad = [
      row('31.02.2026', 'Mia Maier', '', '', '', '8'),
      row('03.12.2026', 'Niemand', '', '', '', '8'),
      row('03.12.2026', 'Eva Doppelt', '', '', '', '8'),
      row('03.12.2026', 'Mia Maier', '08:00'),
      row('03.12.2026', 'Mia Maier', 'früh', '16:00'),
      row('03.12.2026', 'Mia Maier', '08:00', '09:00', '60'),
      row('03.12.2026', 'Mia Maier'),
      row('03.12.2026', 'Mia Maier', '08:00', '12:00'),
      row('03.12.2026', 'Mia Maier', '11:00', '14:00'),
      row('03.12.2026', 'Mia Maier', '12:00', '14:00'),
    ];
    const preview = await run(bad, true);
    expect(preview).toMatchObject({ ok: 2, duplicates: 0, errorCount: 8 });
    expect(preview.errors.map((e: { row: number; error: string }) => [e.row, e.error.split(/[:.]/)[0]])).toEqual([
      [2, 'Datum nicht erkannt oder nicht im Kalender'],
      [3, 'Mitarbeiter'],
      [4, 'Mehrere Personen passen zu „Eva Doppelt“'],
      [5, 'Ende fehlt'],
      [6, 'Beginn nicht erkannt'],
      [7, 'Die Pause ist so lang wie die Arbeitszeit oder länger'],
      [8, 'Weder Beginn/Ende noch Dauer vorhanden'],
      [10, 'Überschneidet sich mit einer anderen Zeile der Datei'],
    ]);
    const done = await run(bad);
    expect([done.ok, done.errors]).toEqual([2, preview.errors]);
    expect((await run([row('03.12.2026', 'Mia Maier', '13:00', '15:00')], true)).errors[0].error).toContain('vorhandenen Buchung');
  });
  it('rows of a closed month are left out and named', async () => {
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,11,'approved')`, [b.orgId, mia]);
    const r = await run([row('30.11.2026', 'Mia Maier', '', '', '', '8'), row('01.12.2026', 'Mia Maier', '', '', '', '8')]);
    expect(r).toMatchObject({ ok: 1, errors: [{ row: 2, error: 'November 2026 ist freigegeben und gesperrt.' }] });
  });
  it('undo removes the import as a whole, once, and it can be imported again', async () => {
    await b.entry(mia, '2026-12-05', '08:00', '12:00');
    const { jobId } = await run(FILE);
    expect(await listImports(b.db, b.orgId)).toMatchObject([{ id: jobId, filename: 'dez.csv', rows_imported: 5, present: 5, undone_at: null, by_name: 'Inge Chefin' }]);
    expect((await undo(jobId)).body).toEqual({ removed: 5 });
    expect(await present()).toBe(1);
    expect((await undo(jobId)).status).toBe(409);
    expect((await listImports(b.db, b.orgId))[0]).toMatchObject({ present: 0, undone_at: expect.any(String) });
    const { rows } = await b.db.query(`select action, count(*)::int as n from zt_audit_log where entity in ('time_entry','import') group by 1 order by 1`);
    expect(rows).toEqual([{ action: 'entry.create', n: 5 }, { action: 'entry.delete', n: 5 }, { action: 'import.run', n: 1 }, { action: 'import.undo', n: 1 }]);
    expect(await run(FILE)).toMatchObject({ ok: 5 });
  });
  it('undo is refused as a whole when a month is closed, and for others', async () => {
    const { jobId } = await run(FILE);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,12,'approved')`, [b.orgId, mia]);
    const r = await undo(jobId);
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('Dezember 2026 ist freigegeben')]);
    expect(await present()).toBe(5);
    await b.as(lukas);
    expect((await undo(jobId)).status).toBe(401);
    await b.as(owner);
    expect((await undo(crypto.randomUUID())).status).toBe(404);
  });
  it('a year of 25 people goes in at once', async () => {
    const people = await Promise.all(Array.from({ length: 25 }, (_, i) => b.addUser('employee', `Person ${i} Test`)));
    const rows = people.flatMap((_, i) => Array.from({ length: 250 }, (_, d) => row(new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10), `Person ${i} Test`, '08:00', '16:30', '30')));
    expect(await run(rows)).toMatchObject({ ok: 6250, duplicates: 0, errorCount: 0 });
    expect(await run(rows, true)).toMatchObject({ ok: 0, duplicates: 6250 });
  });
});
