import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as api from '@/app/api/admin/qualifications/route';
import * as offersApi from '@/app/api/shift-offers/[id]/route';
import * as handoversApi from '@/app/api/shift-handovers/[id]/route';
import { getSession } from '@/lib/auth';
import * as mail from '@/lib/mail';
import * as person from '@/lib/mail-person';
import * as team from '@/lib/team';
import { mailExpiring } from '@/lib/qualification-mails';
import { expiringSoon } from '@/lib/qualifications';
import type { Candidate } from '@/lib/replacement';

/** What people may do until when, what shifts need of it, and who can take them. */
const lastMails = mail.getLastMails();
/** Nothing goes out, neither to whoever leads nor to the person; the answer ends it. */
function noMail(): () => void {
  const spies = [vi.spyOn(mail, 'mailTo').mockResolvedValue(false), vi.spyOn(person, 'mailPerson').mockResolvedValue({ ok: false })];
  return () => spies.forEach((x) => x.mockRestore());
}

let b: Bench;
let boss: string, nina: string, eva: string, tom: string, far: string;
const MON = '2027-02-01';
const TUE = '2027-02-02';
const FROM = '2027-02-08';

const save = (body: object) => b.call(api.POST, { body });
const plan = (body: object) => b.call(shiftsApi.POST, { body });
const times = { start: '08:00', end: '14:00', breakMinutes: 0, location: 'office' };
const upsert = (userId: string, more: object = {}) => plan({ action: 'upsert', shift: { ...times, userId, date: TUE, ...more } });
const created = async (name: string, set: object[] = []): Promise<string> => {
  const r = await save({ name, set });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.qualification.id;
};
const held = async () => (await b.db.query<{ user_id: string; valid_until: string | null }>(`select user_id, valid_until from zt_user_qualifications order by valid_until nulls last`)).rows;
const shifts = async () => (await b.db.query<{ id: string; user_id: string | null; date: string; needs: string[]; status: string }>(`select id, user_id, date, needs, status from zt_shifts where deleted_at is null order by date, start_time, created_at`)).rows;
const candidates = async (id: string): Promise<{ seen: string; of: (u: string) => Candidate | undefined; needs: string[] }> => {
  const r = await plan({ action: 'candidates', id });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { seen: r.body.seen, needs: r.body.shift.needs, of: (u) => r.body.candidates.find((c: Candidate) => c.userId === u) };
};
const log = async () => (await b.db.query<{ action: string }>(`select action from zt_audit_log where entity = 'qualification' order by id`)).rows.map((r) => r.action);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T05:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  eva = await b.addUser('employee', 'Eva Frei', {}, nina);
  tom = await b.addUser('employee', 'Tom Voll', {}, nina);
  far = await b.addUser('employee', 'Fritz Fremd', {}, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shift_offers', 'zt_shift_handovers', 'zt_shifts', 'zt_shift_templates', 'zt_qualifications', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.as(nina);
});

describe('the list', () => {
  it('is kept by managers for their own people, names by admins', async () => {
    const id = await created('Staplerschein', [{ userId: eva, validUntil: '2027-06-30' }, { userId: tom, validUntil: null }]);
    expect(await held()).toEqual([{ user_id: eva, valid_until: '2027-06-30' }, { user_id: tom, valid_until: null }]);
    expect((await save({ name: 'STAPLERSCHEIN' })).status).toBe(409);
    expect((await save({ id, set: [{ userId: far, validUntil: null }] })).status).toBe(404);
    expect((await save({ id, unset: [far] })).status).toBe(404);
    expect((await save({ id, name: 'Stapler' })).status).toBe(403);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id } })).status).toBe(401);
    // only what changes is written
    expect((await save({ id, set: [{ userId: eva, validUntil: '2028-06-30' }, { userId: tom, validUntil: null }], unset: [] })).status).toBe(200);
    expect((await save({ id, unset: [tom] })).status).toBe(200);
    expect(await held()).toEqual([{ user_id: eva, valid_until: '2028-06-30' }]);
    expect(await log()).toEqual(['qualification.create', 'qualification.set', 'qualification.set', 'qualification.set', 'qualification.unset']);

    await b.as(boss);
    expect((await save({ id, name: 'Stapler', set: [{ userId: far, validUntil: null }] })).body.qualification.name).toBe('Stapler');
    const other = await created('Erste Hilfe');
    expect((await save({ id: other, name: 'stapler' })).status).toBe(409);
    await b.as(eva);
    expect((await save({ name: 'Meine' })).status).toBe(401);
  });

  it('says what ends soon, for the own people only', async () => {
    await b.as(boss);
    await created('Erste Hilfe', [{ userId: eva, validUntil: '2027-01-15' }, { userId: tom, validUntil: '2027-04-02' }, { userId: nina, validUntil: '2027-04-03' }, { userId: far, validUntil: '2027-02-20' }]);
    const soon = async (id: string) => {
      await b.as(id);
      return (await expiringSoon(b.db, (await getSession())!)).map((x) => `${x.person} ${x.until}`);
    };
    expect(await soon(nina)).toEqual(['Eva Frei 2027-01-15', 'Tom Voll 2027-04-02']);
    expect(await soon(boss)).toEqual(['Eva Frei 2027-01-15', 'Fritz Fremd 2027-02-20', 'Tom Voll 2027-04-02']);
  });
});

describe('the mail before it ends', () => {
  const sent = async () => (await b.db.query<{ to_email: string }>(`select to_email from zt_mail_log where template = 'qualification_ending' order by to_email`)).rows.map((r) => r.to_email);
  const email = async (id: string) => (await b.user(id)).email!;
  beforeEach(() => b.db.query(`delete from zt_mail_log`));
  afterEach(() => vi.setSystemTime('2027-02-01T05:00:00Z'));

  it('goes once to the person and whoever plans, and again after a renewal', async () => {
    await b.as(boss);
    const id = await created('Erste Hilfe', [{ userId: eva, validUntil: '2027-03-01' }, { userId: tom, validUntil: '2027-04-02' }, { userId: far, validUntil: '2027-04-03' }, { userId: nina, validUntil: '2027-01-31' }]);
    vi.setSystemTime('2027-01-31T05:00:00Z'); // Sunday
    expect(await mailExpiring(b.db)).toEqual({ sent: 0, failed: 0 });
    vi.setSystemTime('2027-02-01T05:00:00Z');
    lastMails.length = 0;
    expect(await mailExpiring(b.db)).toEqual({ sent: 3, failed: 0 });
    expect(await sent()).toEqual([await email(eva), await email(tom), await email(nina)].sort());
    expect(lastMails.find((m) => m.text.startsWith('Hallo Nina,'))!.text).toContain('• Eva Frei: Erste Hilfe, gültig bis 1.3.2027\n• Tom Voll: Erste Hilfe, gültig bis 2.4.2027');
    expect(await mailExpiring(b.db)).toEqual({ sent: 0, failed: 0 });
    // the same day saved again is nothing new
    await save({ id, set: [{ userId: tom, validUntil: '2028-04-02' }] });
    await save({ id, set: [{ userId: tom, validUntil: '2027-04-02' }] });
    expect((await mailExpiring(b.db)).sent).toBe(0);
    await save({ id, set: [{ userId: eva, validUntil: '2027-03-20' }] });
    expect((await mailExpiring(b.db)).sent).toBe(2);
  });

  it('is tried again when none went out', async () => {
    await created('Erste Hilfe', [{ userId: eva, validUntil: '2027-03-01' }]);
    const broken = noMail();
    expect(await mailExpiring(b.db)).toEqual({ sent: 0, failed: 2 });
    broken();
    expect(await mailExpiring(b.db)).toEqual({ sent: 2, failed: 0 });
  });

  it('is not lost when something breaks, and does not come twice for what went out', async () => {
    await created('Erste Hilfe', [{ userId: eva, validUntil: '2027-03-01' }]);
    const reached = vi.spyOn(team, 'managersOf').mockRejectedValueOnce(new Error('connection lost'));
    expect(await mailExpiring(b.db)).toEqual({ sent: 0, failed: 1 });
    expect(await mailExpiring(b.db)).toEqual({ sent: 2, failed: 0 });
    reached.mockRestore();
    const next = await created('Kran', [{ userId: eva, validUntil: '2027-03-02' }]);
    const broken = noMail();
    await mailExpiring(b.db);
    broken();
    lastMails.length = 0;
    expect(await mailExpiring(b.db)).toEqual({ sent: 2, failed: 0 });
    expect(lastMails.map((m) => m.text).join()).not.toContain('Erste Hilfe');
    expect(next).toBeTruthy();
  });

  it('does not go to whoever has left by then', async () => {
    await created('Erste Hilfe', [{ userId: eva, validUntil: '2027-03-01' }]);
    const before = (await b.db.query<{ e: object }>(`select employment as e from zt_users where id = $1`, [eva])).rows[0].e;
    await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-02-20"}' where id = $1`, [eva]);
    expect(await mailExpiring(b.db)).toEqual({ sent: 0, failed: 0 });
    await b.db.query(`update zt_users set employment = $2 where id = $1`, [eva, JSON.stringify(before)]);
  });
});

describe('a shift that needs one', () => {
  let id: string;
  beforeEach(async () => {
    id = await created('Staplerschein', [{ userId: eva, validUntil: MON }]);
  });

  it('is only taken by whoever has it on that day', async () => {
    expect((await plan({ action: 'open', shift: { ...times, date: TUE, needs: [id] } })).status).toBe(200);
    const [open] = await shifts();
    const { of, seen, needs } = await candidates(open.id);
    expect(needs).toEqual(['Staplerschein']);
    expect(of(tom)).toMatchObject({ fit: 'no', reasons: ['„Staplerschein“ fehlt'] });
    expect(of(eva)).toMatchObject({ fit: 'no', reasons: ['„Staplerschein“ war nur bis 1.2.2027 gültig'] });
    const refused = await plan({ action: 'assign', id: open.id, userId: eva, seen });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('Staplerschein');
    expect((await plan({ action: 'ask', id: open.id, userIds: [eva, tom], seen })).body.asked).toEqual([]);

    await save({ id, set: [{ userId: eva, validUntil: TUE }] }); // the last day counts
    expect((await candidates(open.id)).of(eva)!.fit).toBe('ok');
    expect((await plan({ action: 'assign', id: open.id, userId: eva, seen })).status).toBe(200);
    // it goes with the shift
    expect((await shifts())[0]).toMatchObject({ user_id: eva, needs: [id] });
  });

  it('cannot be agreed to once it needs what the person asked does not have', async () => {
    await plan({ action: 'open', shift: { ...times, date: TUE } });
    const [open] = await shifts();
    const { seen } = await candidates(open.id);
    expect((await plan({ action: 'ask', id: open.id, userIds: [tom], seen })).body.asked).toEqual(['Tom Voll']);
    expect((await plan({ action: 'open', shift: { ...times, id: open.id, date: TUE, needs: [id] } })).status).toBe(200);
    // Eva would have it, Tom does not: the question to him ends
    const offer = (await b.db.query<{ id: string; status: string }>(`select id, status from zt_shift_offers`)).rows[0];
    expect(offer.status).toBe('withdrawn');
    await b.as(tom);
    expect((await b.call(offersApi.POST, { params: { id: offer.id }, body: { yes: true } })).status).toBe(409);
    expect((await shifts())[0].user_id).toBeNull();
  });

  it('is refused to whoever was asked and lost it since', async () => {
    await save({ id, set: [{ userId: tom, validUntil: null }] });
    await plan({ action: 'open', shift: { ...times, date: TUE, needs: [id] } });
    const [open] = await shifts();
    await plan({ action: 'ask', id: open.id, userIds: [tom], seen: (await candidates(open.id)).seen });
    // saved again just the same: the question stays
    await plan({ action: 'open', shift: { ...times, id: open.id, date: TUE, needs: [id] } });
    const offer = (await b.db.query<{ id: string }>(`select id from zt_shift_offers where status = 'open'`)).rows[0];
    await save({ id, unset: [tom] });
    await b.as(tom);
    const r = await b.call(offersApi.POST, { params: { id: offer.id }, body: { yes: true } });
    expect([r.status, r.body.error]).toEqual([409, 'Du kannst diese Schicht nicht mehr übernehmen. Bitte melde dich bei deiner Führungskraft.']);
  });

  it('is pointed out for each shift of a day', async () => {
    await b.as(boss);
    const aid = await created('Erste Hilfe');
    await b.as(nina);
    await upsert(tom, { start: '06:00', end: '09:00', needs: [id] });
    await upsert(tom, { start: '12:00', end: '15:00', needs: [aid] });
    const { checks } = (await plan({ action: 'check', monday: MON })).body;
    expect(checks[0].violations.map((v: { message: string }) => v.message)).toEqual(['Schicht 06:00–09:00 geplant, aber „Staplerschein“ fehlt.', 'Schicht 12:00–15:00 geplant, aber „Erste Hilfe“ fehlt.']);
  });

  it('can still be saved when one of its qualifications is gone', async () => {
    const dead = '00000000-0000-4000-8000-000000000000';
    await upsert(tom, { needs: [id] });
    await plan({ action: 'open', shift: { ...times, date: TUE, needs: [id] } });
    await b.db.query(`update zt_shifts set needs = needs || $1::uuid`, [dead]);
    for (const sh of await shifts()) {
      const shift = { ...times, id: sh.id, date: TUE, needs: [dead, id] };
      expect((await plan(sh.user_id ? { action: 'upsert', shift: { ...shift, userId: tom } } : { action: 'open', shift })).status).toBe(200);
    }
    expect((await shifts()).map((x) => x.needs)).toEqual([[id], [id]]);
  });

  it('never keeps one that is deleted while it is saved or copied', async () => {
    await b.as(boss);
    for (let i = 0; i < 12; i++) {
      const q = await created(`Q${i}`);
      await plan({ action: 'open', shift: { ...times, date: TUE, needs: [q], count: 5 } });
      await Promise.all([
        b.call(api.DELETE, { method: 'DELETE', body: { id: q } }),
        upsert(tom, { needs: [q] }),
        plan({ action: 'copy', fromMonday: MON, toMonday: FROM }),
        plan({ action: 'template', name: `T${i}`, ...times, needs: [q] }),
      ]);
    }
    for (const t of ['zt_shifts', 'zt_shift_templates']) expect((await b.db.query(`select 1 from ${t} x where exists (select 1 from unnest(x.needs) n where not exists (select 1 from zt_qualifications q where q.id = n))`)).rows).toEqual([]);
  });

  it('is not offered to colleagues without it', async () => {
    await b.db.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || '{"shiftHandover":"team"}'::jsonb where id = $1`, [b.orgId]);
    await save({ id, set: [{ userId: eva, validUntil: null }] });
    await upsert(eva, { needs: [id], date: FROM });
    await plan({ action: 'publish', monday: FROM });
    const [mine] = await shifts();
    const asked = async () => {
      await b.as(eva);
      const r = await b.call(handoversApi.POST, { params: { id: mine.id }, body: {} });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (await b.db.query<{ user_id: string }>(`select user_id from zt_shift_offers`)).rows.map((o) => o.user_id);
    };
    expect(await asked()).toEqual([]);
    await b.as(nina);
    await save({ id, set: [{ userId: tom, validUntil: null }] });
    await b.db.query(`delete from zt_shift_handovers`);
    expect(await asked()).toEqual([tom]);
    await b.db.query(`update zt_orgs set settings = settings - 'shiftHandover' where id = $1`, [b.orgId]);
  });

  it('is pointed out before the week is published', async () => {
    await upsert(eva, { needs: [id] });
    const checked = await plan({ action: 'publish', monday: MON });
    expect(checked.body).toMatchObject({ stopped: true });
    expect(checked.body.checks[0].violations).toEqual([expect.objectContaining({ code: 'PLAN_UNQUALIFIED', severity: 'warn', date: TUE, message: 'Schicht 08:00–14:00 geplant, aber „Staplerschein“ war nur bis 1.2.2027 gültig.' })]);
    await save({ id, set: [{ userId: eva, validUntil: null }] });
    expect((await plan({ action: 'publish', monday: MON })).body).toMatchObject({ stopped: false, published: 1 });
    // what a shift needs is for those who plan: nothing to publish for the person
    const [sh] = await shifts();
    await upsert(eva, { id: sh.id, needs: [] });
    expect((await shifts())[0]).toMatchObject({ status: 'published', needs: [] });
  });

  it('keeps it when it is changed without a word about it, copied or made from a template', async () => {
    await upsert(tom, { needs: [id] });
    await plan({ action: 'open', shift: { ...times, date: TUE, needs: [id] } });
    const [first] = await shifts();
    await upsert(tom, { id: first.id, end: '15:00' });
    expect((await plan({ action: 'copy', fromMonday: MON, toMonday: FROM })).body).toMatchObject({ copied: 1, open: 1 });
    expect((await shifts()).map((x) => x.needs)).toEqual([[id], [id], [id], [id]]);
    const t = await plan({ action: 'template', name: 'Lager', ...times, needs: [id] });
    expect(t.body.template.needs).toEqual([id]);
    // unknown ones are refused, and one that is deleted is needed no more
    expect((await upsert(tom, { date: MON, needs: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(409);
    await b.as(boss);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id } })).status).toBe(200);
    expect((await shifts()).every((x) => !x.needs.length)).toBe(true);
    expect((await b.db.query<{ needs: string[] }>(`select needs from zt_shift_templates`)).rows[0].needs).toEqual([]);
    expect(await held()).toEqual([]);
  });

  it('counts in the copy: another need is another shift', async () => {
    await plan({ action: 'open', shift: { ...times, date: TUE, needs: [id] } });
    await plan({ action: 'open', shift: { ...times, date: '2027-02-09' } });
    expect((await plan({ action: 'copy', fromMonday: MON, toMonday: FROM })).body.open).toBe(1);
    expect((await plan({ action: 'copy', fromMonday: MON, toMonday: FROM })).body.open).toBe(0);
  });
});
