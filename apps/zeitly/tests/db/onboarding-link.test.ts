import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addOrg, addUser, call, count, mails, openTestDb, request, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { GET, POST, PUT } from '@/app/api/onboarding/[token]/route';
import { DELETE as deleteFile, POST as postFile } from '@/app/api/onboarding/[token]/file/route';
import { POST as adminOnboarding } from '@/app/api/admin/onboarding/route';
import { PATCH as patchUser } from '@/app/api/admin/users/route';
import { GET as getFile } from '@/app/api/files/[id]/route';
import { setOnboardingStatus } from '@/lib/repo-v2';
import { runHousekeeping } from '@/lib/maintenance';

let db: Db;
let org: string;
let admin: string;
let eva: string;
let n = 0;

const SV = '1237010180';
const IBAN = 'AT611904300234573201';
const DATA = {
  person: { firstName: 'Eva', lastName: 'Muster', birthDate: '1980-01-01', svNumber: SV, nationality: 'Österreich' },
  contact: { street: 'Teststraße 1', zip: '1010', city: 'Wien', country: 'Österreich', phone: '+43 660 1234567' },
  bank: { iban: IBAN },
  tax: { children: [], avabRequested: false, pendlerrechnerDone: false, otherEmployment: false },
  employment: { jobTitle: 'Vertrieb', startDate: '2026-11-02', weeklyHours: 40, firstJobInAustria: false },
};
const CONSENTS = { consents: { privacyInfoRead: true, timeTrackingConsent: true, dataCorrect: true } };

beforeAll(async () => {
  db = await openTestDb();
  org = await addOrg(db, 'firma');
  admin = await addUser(db, org, 'chefin@firma.at', { role: 'owner', name: 'Chefin' });
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  mails.length = 0;
  eva = await addUser(db, org, `eva${++n}@firma.at`, { name: 'Eva Muster' });
  await signIn(db, admin);
});

const act = (action: string, extra: object = {}) => call(adminOnboarding, { json: { userId: eva, action, ...extra } });
async function invite(action = 'invite'): Promise<string> {
  const r = await act(action);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.link.split('/onboarding/')[1];
}
const read = (token: string) => call(GET, { method: 'GET', params: { token } });
const save = (token: string, data: unknown = DATA) => call(POST, { json: { data }, params: { token } });
const submit = (token: string) => call(PUT, { method: 'PUT', json: CONSENTS, params: { token } });
function upload(token: string) {
  const form = new FormData();
  form.append('kind', 'id_card');
  form.append('file', new File([new Uint8Array([1, 2, 3])], 'ausweis.jpg', { type: 'image/jpeg' }));
  return call(postFile, { form, params: { token } });
}
const files = () => count(db, `zt_files where user_id = $1`, [eva]);
async function submitted(): Promise<string> {
  const token = await invite();
  expect((await upload(token)).status).toBe(201);
  expect((await save(token)).status).toBe(200);
  expect((await submit(token)).status).toBe(200);
  return token;
}
function expectNoPersonalData(body: unknown) {
  const text = JSON.stringify(body);
  for (const secret of [SV, IBAN, 'Muster', 'eva', 'ausweis', 'Teststraße']) expect(text).not.toContain(secret);
}

describe('questionnaire link', () => {
  it('works until it is submitted', async () => {
    const token = await invite();
    await save(token);
    const r = await read(token);
    expect(r.status).toBe(200);
    expect(r.body.data.person.svNumber).toBe(SV);
  });

  it('shows only the confirmation after submission and after review', async () => {
    const token = await submitted();
    for (const status of ['submitted', 'reviewed']) {
      if (status === 'reviewed') await act('review');
      const r = await read(token);
      expect(r.status).toBe(200);
      expect(Object.keys(r.body).sort()).toEqual(['org', 'status']);
      expect(r.body).toMatchObject({ status, org: { name: 'Firma firma' } });
      expectNoPersonalData(r.body);
    }
  });

  it('accepts no changes and no files after submission', async () => {
    const token = await submitted();
    const id = (await db.query<{ id: string }>(`select id from zt_files where user_id = $1`, [eva])).rows[0].id;
    expect((await upload(token)).status).toBe(409);
    expect((await save(token)).status).toBe(409);
    expect((await submit(token)).status).toBe(409);
    expect((await call(deleteFile, { method: 'DELETE', url: `http://t/?id=${id}`, params: { token } })).status).toBe(409);
    expect(await files()).toBe(1);
  });

  it('a double click submits once', async () => {
    const token = await invite();
    await save(token);
    mails.length = 0;
    const res = await Promise.all([submit(token), submit(token)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(mails.filter((m) => m.template === 'onboarding_access')).toHaveLength(1);
  });

  it('opening the page at the moment of submission does not open the link again', async () => {
    const token = await invite();
    const { rows } = await db.query<{ id: string }>(`update zt_onboarding set status = 'submitted' where user_id = $1 returning id`, [eva]);
    await setOnboardingStatus(db, rows[0].id, 'opened');
    await setOnboardingStatus(db, rows[0].id, 'expired');
    expect((await read(token)).body.status).toBe('submitted');
  });

  it('ends after its period in every state, and the submission stays visible for the admin', async () => {
    const token = await submitted();
    await db.query(`update zt_onboarding set expires_at = now() - interval '1 day' where user_id = $1`, [eva]);
    expect((await read(token)).status).toBe(410);
    expect((await upload(token)).status).toBe(410);
    expect(await count(db, `zt_onboarding where user_id = $1 and status = 'submitted'`, [eva])).toBe(1);
  });

  it('is replaced by a new invitation, also when it was submitted', async () => {
    const token = await submitted();
    await invite();
    const r = await read(token);
    expect(r.status).toBe(410);
    expectNoPersonalData(r.body);
  });

  it('ends when the person is deactivated and does not come back with reactivation', async () => {
    const token = await invite();
    await save(token);
    expect((await call(patchUser, { method: 'PATCH', json: { id: eva, active: false } })).status).toBe(200);
    expect((await read(token)).status).toBe(410);
    expect((await act('invite')).status).toBe(400);
    await call(patchUser, { method: 'PATCH', json: { id: eva, active: true } });
    expect((await read(token)).status).toBe(410);
    expect((await upload(token)).status).toBe(410);
  });

  it('can be withdrawn by the admin', async () => {
    const token = await invite();
    expect((await act('revoke')).status).toBe(200);
    expect((await read(token)).status).toBe(410);
    expect((await act('revoke')).status).toBe(409);
    expect(await count(db, `zt_audit_log where action = 'onboarding.revoke' and entity_id = $1`, [eva])).toBe(1);
  });
});

describe('reopening the questionnaire', () => {
  it('gives the person a new link with the previous answers; the new submission needs a new review', async () => {
    const old = await submitted();
    await act('review');
    const token = await invite('reopen');
    expect(token).not.toBe(old);
    expect(mails[0]).toMatchObject({ template: 'onboarding_reopen' });
    expect((await read(old)).status).toBe(410);
    expect((await read(token)).body.data.person.svNumber).toBe(SV);
    expect((await save(token, { contact: { city: 'Graz' } })).status).toBe(200);
    expect((await submit(token)).status).toBe(200);
    const { rows } = await db.query<{ reviewed_at: string | null; reviewed_by: string | null; data: typeof DATA }>(`select reviewed_at, reviewed_by, data from zt_employee_profiles where user_id = $1`, [eva]);
    expect(rows[0]).toMatchObject({ reviewed_at: null, reviewed_by: null });
    expect(rows[0].data.contact.city).toBe('Graz');
    expect(await count(db, `zt_audit_log where action = 'onboarding.reopen' and entity_id = $1`, [eva])).toBe(1);
  });

  it('is only possible after a submission and only for admins', async () => {
    await invite();
    expect((await act('reopen')).status).toBe(409);
    await signIn(db, await addUser(db, org, `team${n}@firma.at`, { role: 'manager' }));
    expect((await act('reopen')).status).toBe(401);
  });
});

describe('files removed in the questionnaire', () => {
  it('are really deleted, and the nightly run removes older leftovers', async () => {
    const token = await invite();
    const id = (await upload(token)).body.file.id;
    expect((await call(deleteFile, { method: 'DELETE', url: `http://t/?id=${id}`, params: { token } })).status).toBe(200);
    expect(await files()).toBe(0);
    const old = (await upload(token)).body.file.id;
    const kept = (await upload(token)).body.file.id;
    await db.query(`update zt_files set deleted_at = now() where id = $1`, [old]);
    expect((await runHousekeeping(db)).files).toBe(1);
    expect(await files()).toBe(1);
    request.headers = new Headers();
    expect((await call(getFile, { method: 'GET', params: { id: kept } })).status).toBe(200);
  });
});
