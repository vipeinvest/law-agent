import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/youth/route';
import * as pdfApi from '@/app/api/export/youth/route';
import * as meExport from '@/app/api/me/export/route';
import * as usersApi from '@/app/api/admin/users/route';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import { contractVersion } from '@/lib/org';
import { runHousekeeping } from '@/lib/maintenance';
import { youthRegister } from '@/lib/youth-register';

/** The list of people under 18 (§ 26 KJBG). */
let b: Bench;
let boss: string, nina: string, lena: string, adult: string;
const DETAILS = { residence: 'Hauptstraße 1, 4020 Linz', job: 'Lehrling Einzelhandel', guardians: 'Maria und Karl Lehner', guardiansResidence: 'Hauptstraße 1, 4020 Linz' };

const register = async (dep?: string) => youthRegister(b.db, await b.org(), dep);
const save = (userId: string, more: object = {}) => b.call(api.POST, { body: { userId, ...DETAILS, ...more } });
const patch = (id: string, employment: object) => b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [id, JSON.stringify(employment)]);
/** Changes the contract the way the form does. */
const contract = async (id: string, employment: object, status = 200) => {
  const r = await b.call(usersApi.PATCH, { body: { id, employment: { ...DEFAULT_EMPLOYMENT, ...(await b.user(id)).employment, ...employment } } });
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as { error?: string };
};
const kept = async () => (await b.db.query(`select 1 from zt_youth_records`)).rows.length;
const old = () => b.db.query(`update zt_youth_records set updated_at = now() - interval '3 years'`);
const vacation = (id: string, from: string, to: string, status = 'approved', type = 'vacation') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,$5,$6)`, [b.orgId, id, from, to, type, status]);
const pdf = async (url = '/api/export/youth') => {
  const r = await b.call(pdfApi.GET, { url });
  return { status: r.status, text: r.status === 200 ? await pdfText(new Uint8Array(await r.res.arrayBuffer())) : '' };
};
const at = async (time: string) => {
  vi.setSystemTime(time);
  await b.db.query(`update zt_sessions set expires_at = '2040-01-01', last_seen_at = $1`, [time]);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-03-01T09:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss');
  nina = await b.addUser('manager', 'Nina Leitung');
  lena = await b.addUser('employee', 'Lena Lehner', {}, nina);
  adult = await b.addUser('employee', 'Adam Alt', { birthDate: '1990-01-01', startDate: '2020-01-01' });
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await b.db.close();
});
beforeEach(async () => {
  await at('2027-03-01T09:00:00Z');
  await patch(lena, { birthDate: '2010-05-10', startDate: '2026-09-01', endDate: null });
  await b.as(boss);
});
afterEach(async () => {
  await b.db.query(`update zt_users set active = true, retention_hold = null`);
  for (const t of ['zt_youth_records', 'zt_absences', 'zt_employee_profiles', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
});

describe('who is on it', () => {
  it('people under 18, until their birthday, and two more years among the earlier ones', async () => {
    expect((await register()).map((e) => [e.name, e.former, e.offSince])).toEqual([['Lena Lehner', false, null]]);
    await at('2028-05-09T09:00:00Z');
    expect((await register())[0].former).toBe(false);
    await at('2028-05-10T09:00:00Z');
    expect((await register())[0]).toMatchObject({ former: true, offSince: '2028-05-10' });
    await at('2030-05-09T09:00:00Z');
    expect(await register()).toHaveLength(1);
    await at('2030-05-10T09:00:00Z');
    expect(await register()).toEqual([]);
  });

  it('goes by the last day of work; somebody without access and without a last day is asked for it', async () => {
    await patch(lena, { endDate: '2027-02-28' });
    expect((await register())[0]).toMatchObject({ former: true, offSince: '2027-03-01' });
    await patch(lena, { endDate: '2027-03-01' });
    expect((await register())[0].former).toBe(false);
    await patch(lena, { endDate: null, startDate: null });
    await b.db.query(`update zt_users set active = false where id = $1`, [lena]);
    expect((await register())[0]).toMatchObject({ former: true, offSince: null });
    expect((await register())[0].missing.slice(0, 2)).toEqual(['Tag des Eintritts', 'Letzter Tag im Betrieb']);
  });

  it('the last day entered decides, not the end of the access; one before the first day is left over from earlier', async () => {
    await patch(lena, { endDate: '2027-03-01' });
    await b.db.query(`update zt_users set active = false where id = $1`, [lena]);
    expect((await register())[0]).toMatchObject({ former: false, offSince: null });
    expect((await register())[0].missing).not.toContain('Letzter Tag im Betrieb');
    await b.db.query(`update zt_users set active = true where id = $1`, [lena]);
    await patch(lena, { startDate: '2027-02-01', endDate: '2026-10-31' });
    expect((await register())[0]).toMatchObject({ former: false, startDate: '2027-02-01' });
  });

  it('who has not started yet can be completed, but is not in the PDF', async () => {
    await patch(lena, { startDate: '2027-03-02' });
    expect((await register())[0]).toMatchObject({ upcoming: true, former: false });
    expect((await save(lena)).status).toBe(200);
    expect((await pdf()).status).toBe(404);
    await at('2027-03-02T09:00:00Z');
    expect((await register())[0].upcoming).toBe(false);
    expect((await pdf()).status).toBe(200);
  });

  it('not who came at 18 or later; born on 29 February it ends on 1 March', async () => {
    await patch(lena, { startDate: '2028-05-10' });
    expect(await register()).toEqual([]);
    await patch(lena, { birthDate: '2012-02-29', startDate: '2027-01-01' });
    await at('2030-02-28T09:00:00Z');
    expect((await register())[0].former).toBe(false);
    await at('2030-03-01T09:00:00Z');
    expect((await register())[0]).toMatchObject({ former: true, offSince: '2030-03-01' });
  });
});

describe('what it says', () => {
  it('names what is missing and offers what the questionnaire says', async () => {
    expect((await register())[0].missing).toEqual(['Wohnort', 'Art der Beschäftigung', 'Gesetzliche Vertretung', 'Wohnort der gesetzlichen Vertretung']);
    const data = JSON.stringify({ contact: { street: 'Ring 2', zip: '1010', city: 'Wien' }, employment: { jobTitle: 'Lehrling Büro' } });
    await b.db.query(`insert into zt_employee_profiles (user_id, org_id, data) values ($1,$2,$3)`, [lena, b.orgId, data]);
    expect((await register())[0].suggested).toEqual({}); // not handed in yet
    await b.db.query(`update zt_employee_profiles set submitted_at = now()`);
    expect((await register())[0].suggested).toEqual({ residence: 'Ring 2, 1010 Wien', job: 'Lehrling Büro' });
    expect((await save(lena, { guardians: '', residence: '  Haupt\nstraße  1 ' })).status).toBe(200);
    expect((await register())[0]).toMatchObject({ residence: 'Haupt straße 1', suggested: {}, missing: ['Gesetzliche Vertretung'] });
  });

  it('approved vacation that began before the 18th birthday', async () => {
    await vacation(lena, '2027-02-01', '2027-02-05');
    await vacation(lena, '2028-05-08', '2028-05-12');
    await vacation(lena, '2028-05-10', '2028-05-10');
    await vacation(lena, '2027-04-01', '2027-04-02', 'requested');
    await vacation(lena, '2027-01-11', '2027-01-12', 'approved', 'sick');
    expect((await register())[0].vacation).toEqual([{ from: '2027-02-01', to: '2027-02-05', half: false }, { from: '2028-05-08', to: '2028-05-12', half: false }]);
  });

  it('the PDF has all of it, says what is missing, and nothing about illness', async () => {
    await vacation(lena, '2027-02-01', '2027-02-05');
    await vacation(lena, '2027-01-11', '2027-01-12', 'approved', 'sick');
    await save(lena, { guardiansResidence: '' });
    const { status, text } = await pdf();
    expect(status).toBe(200);
    for (const x of ['§ 26', 'Lena Lehner', '10.5.2010', '1.9.2026', DETAILS.residence, DETAILS.job, DETAILS.guardians, '1.2.2027 – 5.2.2027', 'fehlt']) expect(text).toContain(x);
    for (const x of ['Adam Alt', '11.1.2027', 'krank']) expect(text).not.toContain(x);
  });

  it('for one department', async () => {
    const dep = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,'Filiale Linz'), ($1,'Filiale Wels') returning id`, [b.orgId])).rows;
    await b.db.query(`update zt_users set department_id = $2 where id = $1`, [lena, dep[0].id]);
    expect((await pdf(`/api/export/youth?abt=${dep[0].id}`)).text).toContain('Filiale Linz');
    expect((await pdf(`/api/export/youth?abt=${dep[1].id}`)).status).toBe(404);
    for (const x of ['00000000-0000-4000-8000-000000000001', 'x']) expect((await pdf(`/api/export/youth?abt=${x}`)).status).toBe(404);
  });
});

describe('when the contract is changed', () => {
  it('a slip in the date of birth deletes nothing', async () => {
    await save(lena);
    await old();
    await contract(lena, { birthDate: null });
    await runHousekeeping(b.db);
    expect(await kept()).toBe(1);
    await contract(lena, { birthDate: '2010-05-10' });
    expect((await register())[0]).toMatchObject(DETAILS);
    expect((await contract(lena, { birthDate: '2001-05-10' }, 400)).error).toContain('20 Jahre');
    expect((await register())[0].birthDate).toBe('2010-05-10');
  });

  it('the date can still be corrected after the 18th birthday', async () => {
    await save(lena);
    await old();
    await at('2028-05-11T09:00:00Z');
    await contract(lena, { birthDate: '2010-05-09' });
    await runHousekeeping(b.db);
    expect((await register())[0]).toMatchObject({ ...DETAILS, former: true, offSince: '2028-05-09' });
  });

  it('who comes back at 18 or later stays among the earlier entries for the two years', async () => {
    await save(lena);
    await contract(lena, { endDate: '2028-04-30' });
    await at('2028-05-20T09:00:00Z');
    await contract(lena, { startDate: '2028-06-01', endDate: null });
    await contract(lena, { startDate: '2028-06-02' });
    await old();
    await runHousekeeping(b.db);
    expect((await register())[0]).toMatchObject({ ...DETAILS, former: true, startDate: '2026-09-01', offSince: '2028-05-01' });
    await at('2030-04-30T09:00:00Z');
    expect(await register()).toHaveLength(1);
    await at('2030-05-02T09:00:00Z');
    expect(await register()).toEqual([]);
    await old();
    await runHousekeeping(b.db);
    expect(await kept()).toBe(0);
  });

  it('the same goes for somebody without any details', async () => {
    await contract(lena, { endDate: '2028-04-30' });
    await at('2028-05-20T09:00:00Z');
    await contract(lena, { startDate: '2028-06-01', endDate: null });
    expect((await register())[0]).toMatchObject({ former: true, offSince: '2028-05-01', residence: '' });
  });

  it('new dates entered before the last day leave the person on the list until then', async () => {
    await save(lena);
    await contract(lena, { endDate: '2028-04-30' });
    await at('2028-04-15T09:00:00Z');
    await contract(lena, { startDate: '2028-06-01', endDate: null });
    expect((await register())[0]).toMatchObject({ ...DETAILS, former: false, startDate: '2026-09-01' });
    expect((await pdf()).status).toBe(200);
    await at('2028-05-01T09:00:00Z');
    expect((await register())[0]).toMatchObject({ former: true, offSince: '2028-05-01' });
  });

  it('also when the last day is taken out first and the new first day entered later', async () => {
    await contract(lena, { endDate: '2027-02-28' });
    for (const day of ['2028-04-15', '2028-05-20']) {
      await at(`${day}T09:00:00Z`);
      await contract(lena, { startDate: '2026-09-01', endDate: null });
      await contract(lena, { startDate: '2028-06-01' });
      expect((await register())[0], day).toMatchObject({ former: true, offSince: '2027-03-01' });
      await contract(lena, { startDate: '2026-09-01', endDate: '2027-02-28' });
    }
  });

  it('who left and comes back under 18 is an earlier entry until the new first day', async () => {
    await contract(lena, { endDate: '2027-02-28' });
    await contract(lena, { startDate: '2027-09-01', endDate: null });
    expect((await register())[0]).toMatchObject({ former: true, upcoming: false, offSince: '2027-03-01', startDate: '2026-09-01' });
    expect((await pdf()).status).toBe(200);
    await at('2027-09-01T09:00:00Z');
    expect((await register())[0]).toMatchObject({ former: false, upcoming: false, startDate: '2027-09-01' });
  });

  it('a mere correction does not make an earlier entry', async () => {
    await contract(lena, { endDate: '2027-02-10' });
    await contract(lena, { endDate: '2027-04-30' });
    expect((await register())[0]).toMatchObject({ former: false });
    await contract(lena, { startDate: '2026-10-01' });
    expect((await register())[0]).toMatchObject({ former: false, startDate: '2026-10-01' });
    await at('2027-05-02T09:00:00Z');
    expect((await register())[0]).toMatchObject({ former: true, offSince: '2027-05-01', startDate: '2026-10-01' });
  });

  it('who never started is not on it, before and after the day it was meant to be', async () => {
    const kim = await b.addUser('employee', 'Kim Kurz', { birthDate: '2010-05-10', startDate: '2027-09-01' });
    const listed = async () => (await register()).find((e) => e.id === kim);
    expect((await listed())?.upcoming).toBe(true);
    const r = await b.call(usersApi.PATCH, { body: { id: kim, active: false, employment: { ...DEFAULT_EMPLOYMENT, ...(await b.user(kim)).employment, endDate: '2027-03-01' } } });
    expect(r.status).toBe(200);
    expect(await listed()).toBe(undefined);
    await at('2027-10-01T09:00:00Z');
    expect(await listed()).toBe(undefined);
    await b.db.query(`delete from zt_users where id = $1`, [kim]);
  });

  it('a corrected date of birth that made the person 18 at the start leaves no entry', async () => {
    await contract(lena, { startDate: '2028-04-15' });
    await at('2028-05-20T09:00:00Z');
    expect((await register())[0].former).toBe(true);
    await contract(lena, { birthDate: '2010-04-10' });
    expect(await register()).toEqual([]);
  });

  it('a date of birth taken out by mistake can be entered again after 18; that of an adult is not stored', async () => {
    await save(lena);
    await at('2028-05-20T09:00:00Z');
    await contract(lena, { birthDate: null });
    expect(await register()).toEqual([]);
    await contract(lena, { birthDate: '2010-05-10' });
    expect((await register())[0]).toMatchObject({ ...DETAILS, former: true });
    await contract(lena, { birthDate: null, startDate: '2028-05-15' });
    await contract(lena, { birthDate: '2010-05-10' });
    expect((await b.user(lena)).employment!.birthDate).toBe(null);
  });

  it('a form opened before somebody entered the date of birth does not take it out', async () => {
    const employment = { ...DEFAULT_EMPLOYMENT, ...(await b.user(lena)).employment };
    const version = contractVersion(await b.user(lena));
    const send = (v: string) => b.call(usersApi.PATCH, { body: { id: lena, version: v, employment: { ...employment, birthDate: null } } });
    await b.db.query(`update zt_users set employment = employment || '{"startDate": "2026-09-02"}'::jsonb where id = $1`, [lena]);
    expect((await send(version)).status).toBe(409);
    expect(await register()).toHaveLength(1);
    expect((await send(contractVersion(await b.user(lena)))).status).toBe(200);
  });

  it('a change of anything else notes nothing', async () => {
    await contract(lena, { weeklyMinutes: 1200 });
    expect(await kept()).toBe(0);
  });
});

describe('who may, and what is kept', () => {
  it('admins only; nothing for people who are not on it', async () => {
    await b.as(nina);
    expect((await save(lena)).status).toBe(401);
    expect((await pdf()).status).toBe(401);
    await b.as(boss);
    expect((await save(adult)).status).toBe(409);
    expect((await save('00000000-0000-4000-8000-000000000001')).status).toBe(409);
    expect((await b.db.query(`select 1 from zt_youth_records`)).rows).toEqual([]);
  });

  it('an old page changes only its own field; characters nobody sees are no entry', async () => {
    await save(lena);
    expect((await b.call(api.POST, { body: { userId: lena, residence: 'Ring 2' } })).status).toBe(200);
    expect((await register())[0]).toMatchObject({ ...DETAILS, residence: 'Ring 2' });
    const stale = await b.call(api.POST, { body: { userId: lena, residence: 'Aus dem Fragebogen 3', was: { residence: '' } } });
    expect(stale.status).toBe(409);
    expect((await b.call(api.POST, { body: { userId: lena, residence: 'Ring 3', was: { residence: 'Ring 2' } } })).status).toBe(200);
    await save(lena);
    expect((await b.call(api.POST, { body: { userId: lena, guardians: ' \u200b\u202e\u3164- ' } })).status).toBe(200);
    expect((await register())[0].missing).toEqual(['Gesetzliche Vertretung']);
    expect((await b.call(api.POST, { body: { userId: lena, job: 'x'.repeat(121) } })).status).toBe(400);
  });

  it('the log says what was changed without the addresses; the same again leaves no trace', async () => {
    await save(lena);
    await save(lena);
    const { rows } = await b.db.query<{ after: object }>(`select after from zt_audit_log where action = 'youth.update'`);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).toContain('Wohnort');
    expect(JSON.stringify(rows)).not.toMatch(/Hauptstra|Maria/);
  });

  it('the person gets it with their own data', async () => {
    await save(lena);
    await b.as(lena);
    expect(JSON.stringify((await b.call(meExport.GET, { url: '/api/me/export?format=json' })).body)).toContain('Maria und Karl Lehner');
  });

  it('goes two years after the person was on it and after the last change, unless there is a hold', async () => {
    const left = async () => (await b.db.query(`select 1 from zt_youth_records`)).rows.length;
    await save(lena);
    await b.db.query(`update zt_youth_records set updated_at = now() - interval '3 years'`);
    await at('2030-05-10T09:00:00Z');
    await runHousekeeping(b.db);
    expect(await left()).toBe(1); // the last day of the two years
    await at('2030-05-11T09:00:00Z');
    await b.db.query(`update zt_users set retention_hold = 'Verfahren' where id = $1`, [lena]);
    await runHousekeeping(b.db);
    expect(await left()).toBe(1);
    await b.db.query(`update zt_users set retention_hold = null where id = $1`, [lena]);
    await b.db.query(`update zt_youth_records set updated_at = now()`);
    await runHousekeeping(b.db);
    expect(await left()).toBe(1);
    await b.db.query(`update zt_youth_records set updated_at = now() - interval '3 years'`);
    await runHousekeeping(b.db);
    expect(await left()).toBe(0);
  });
});
