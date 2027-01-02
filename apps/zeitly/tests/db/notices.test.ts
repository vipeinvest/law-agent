import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, tabletJar, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as tablets from '@/app/api/admin/tablets/route';
import * as meExport from '@/app/api/me/export/route';
import * as notices from '@/app/api/notices/route';
import * as read from '@/app/api/notices/read/route';
import * as pins from '@/app/api/pins/route';
import * as clock from '@/app/api/tablet/clock/route';
import * as pair from '@/app/api/tablet/pair/route';
import type { Session } from '@/lib/auth';
import { getLastMails } from '@/lib/mail';
import { runHousekeeping, runRetention } from '@/lib/maintenance';
import { mailNotice, noticesFor, sentNotices } from '@/lib/notices';

let b: Bench;
let owner: string, nina: string, max: string, eva: string, pay: string;
beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  nina = await b.addUser('manager', 'Nina Leitung');
  max = await b.addUser('employee', 'Max Muster', {}, nina);
  eva = await b.addUser('employee', 'Eva Extern');
  pay = await b.addUser('payroll', 'Petra Lohn');
});
afterAll(() => b.close());
beforeEach(async () => void (await b.db.query(`delete from zt_notices`)));

const ALL = { kind: 'all' };
async function send(as: string, body: object = {}) {
  await b.as(as);
  const id = randomUUID();
  return { id, ...(await b.call(notices.POST, { body: { id, title: 'Inventur', body: 'Samstag um 8 Uhr', to: ALL, ...body } })) };
}
const inbox = async (id: string, unread = true) => (await noticesFor(b.db, await b.org(), id, { unread })).map((n) => n.title);
const sent = async (as: string) => sentNotices(b.db, { org: await b.org(), user: await b.user(as) } as Session);
async function confirm(as: string, id: string) {
  await b.as(as);
  return (await b.call(read.POST, { body: { id } })).status;
}

describe('notices to the team', () => {
  it('admins reach everybody but payroll and themselves, managers their own team', async () => {
    expect((await send(owner)).body).toEqual({ count: 3 });
    expect([await inbox(nina), await inbox(max), await inbox(eva), await inbox(pay), await inbox(owner)]).toEqual([['Inventur'], ['Inventur'], ['Inventur'], [], []]);
    expect((await send(nina, { title: 'Team' })).body.count).toBe(1);
    expect([await inbox(max), await inbox(eva)]).toEqual([['Team', 'Inventur'], ['Inventur']]);
    expect((await sent(nina)).map((n) => [n.title, n.audience])).toEqual([['Team', 'Mein Team']]);
    expect((await sent(owner)).map((n) => n.audience)).toEqual(['Mein Team', 'Alle']);
    for (const who of [max, pay]) expect((await send(who)).status).toBe(401);
    expect((await send(nina, { to: { kind: 'people', ids: [max, eva] } })).status).toBe(404);
    expect((await send(owner, { to: { kind: 'people', ids: [pay] } })).status).toBe(404);
  });
  it('a department, for managers only the people of theirs', async () => {
    const { rows } = await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,'Küche') returning id`, [b.orgId]);
    await b.db.query(`update zt_users set department_id = $1 where id = any($2::uuid[])`, [rows[0].id, [max, eva]]);
    const to = { kind: 'department', id: rows[0].id };
    expect((await send(owner, { to })).body.count).toBe(2);
    expect((await send(nina, { to })).body.count).toBe(1);
    expect((await sent(owner))[0].audience).toBe('Küche');
    expect((await send(owner, { to: { kind: 'department', id: randomUUID() } })).status).toBe(404);
    await b.db.query(`update zt_users set department_id = null`);
    expect((await send(owner, { to })).status).toBe(400);
  });
  it('is read once, by its recipients only', async () => {
    const { id } = await send(nina);
    expect(await confirm(eva, id)).toBe(404);
    expect(await confirm(max, id)).toBe(200);
    const [{ read: first, open }] = await sent(nina);
    expect([first.map((r) => r.name), open]).toEqual([['Max Muster'], []]);
    expect(await confirm(max, id)).toBe(200);
    expect((await sent(nina))[0].read).toEqual(first);
    expect([await inbox(max), await inbox(max, false)]).toEqual([[], ['Inventur']]);
    await b.as(max);
    expect((await b.call(meExport.GET, { url: '/?format=json' })).body.notices).toMatchObject([{ title: 'Inventur', read_at: expect.anything() }]);
  });
  it('sent twice by a bad connection it is there once', async () => {
    const id = randomUUID();
    for (let i = 0; i < 2; i++) expect(await send(nina, { id })).toMatchObject({ status: 201, body: { count: 1 } });
    expect(await sent(nina)).toHaveLength(1);
    // corrected meanwhile: nobody got the new text
    for (const change of [{ title: 'Neu' }, { mail: true }, { showUntil: '2099-01-01' }]) expect((await send(nina, { id, ...change })).status, JSON.stringify(change)).toBe(409);
    expect((await send(owner, { id })).status).toBe(409);
  });
  it('disappears after its last day or when it is withdrawn, by its writer or an admin', async () => {
    const { id } = await send(owner, { showUntil: '2099-01-01' });
    expect((await send(owner, { showUntil: '2020-01-01' })).status).toBe(400);
    await b.db.query(`update zt_notices set show_until = current_date - 2`);
    expect([await inbox(max), (await sent(owner))[0].over]).toEqual([[], true]);
    await b.db.query(`update zt_notices set show_until = null`);
    const withdraw = async (as: string) => (await b.as(as), (await b.call(notices.DELETE, { method: 'DELETE', body: { id } })).status);
    expect([await withdraw(max), await withdraw(nina), await inbox(max)]).toEqual([401, 404, ['Inventur']]);
    expect([await withdraw(owner), await inbox(max, false)]).toEqual([200, []]);
  });
  it('goes by mail only when asked, and names who has neither login nor PIN', async () => {
    const count = getLastMails().length;
    await send(nina);
    expect(getLastMails().length).toBe(count);
    await send(nina, { title: 'Mit <b>Mail</b>', mail: true });
    await vi.waitFor(() => expect(getLastMails().length).toBe(count + 1));
    expect(getLastMails()[0]).toMatchObject({ template: 'notice', replyTo: expect.stringContaining('@'), subject: expect.stringContaining('Mit <b>Mail</b>') });
    expect(getLastMails()[0].html).not.toContain('<b>Mail');
    await b.db.query(`update zt_users set email = null where id = $1`, [eva]);
    await send(owner);
    expect((await sent(owner))[0]).toMatchObject({ open: ['Max Muster', 'Nina Leitung'], unreachable: ['Eva Extern'] });
    // a PIN only helps whoever clocks, and payroll has no page for notices
    await b.as(owner);
    await b.call(pins.POST, { body: { userIds: [eva] } });
    expect((await sent(owner))[0].unreachable).toEqual([]);
    await b.db.query(`update zt_users set employment = employment || '{"recordMode":"duration_only"}' where id = $1`, [eva]);
    await b.db.query(`update zt_users set role = 'payroll' where id = $1`, [max]);
    expect((await sent(owner))[0]).toMatchObject({ open: ['Nina Leitung'], unreachable: ['Eva Extern', 'Max Muster'] });
    await b.db.query(`update zt_users set employment = employment || '{"recordMode":"full"}' where id = $1`, [eva]);
    await b.db.query(`update zt_users set role = 'employee' where id = $1`, [max]);
  });
  it('says who got no mail, and a second try sends only what is missing', async () => {
    const { id } = await send(nina, { mail: true });
    const session = { org: await b.org(), user: await b.user(nina) } as Session;
    await vi.waitFor(async () => expect((await b.db.query(`select mail from zt_notice_recipients`)).rows).toEqual([{ mail: 'sent' }]));
    const count = getLastMails().length;
    await mailNotice(b.db, session, id);
    expect(getLastMails().length).toBe(count);
    await b.db.query(`update zt_notice_recipients set mail = 'open'`);
    expect((await sent(nina))[0].mailFailed).toEqual([]); // on its way
    await b.db.query(`update zt_notices set created_at = now() - interval '1 hour'`);
    expect((await sent(nina))[0].mailFailed).toEqual(['Max Muster']);
    await mailNotice(b.db, session, id);
    expect([getLastMails().length, (await sent(nina))[0].mailFailed]).toEqual([count + 1, []]);
  });
  it('one that still runs stays in the list however many follow', async () => {
    const { id } = await send(nina);
    await b.db.query(`insert into zt_notices (id, org_id, title, body, audience, created_by, created_at, withdrawn_at) select gen_random_uuid(), $1, 'alt', 'alt', 'Mein Team', $2, now() + interval '1 minute', now() from generate_series(1, 60)`, [b.orgId, nina]);
    const list = await sent(nina);
    expect([list.length, list[0].id]).toEqual([31, id]);
  });
  it('is shown and confirmed at the tablet', async () => {
    await b.as(owner);
    const { pin } = (await b.call(pins.POST, { body: { userIds: [eva] } })).body.pins[0];
    const { code } = (await b.call(tablets.POST, { body: { name: 'Küche' } })).body;
    const { id } = await send(owner);
    await b.as(null);
    await b.call(pair.POST, { body: { code } });
    const view = async (more: object = {}) => b.call(clock.POST, { body: { userId: eva, pin, ...more } });
    expect((await view()).body.notices).toMatchObject([{ id, title: 'Inventur', from: 'Olga Inhaber' }]);
    expect((await view({ read: randomUUID() })).status).toBe(404);
    expect((await view({ read: id })).body.notices).toEqual([]);
    expect((await sent(owner))[0].read.map((r) => r.name)).toEqual(['Eva Extern']);
    tabletJar.token = null;
  });
  it('is deleted after three years, and with the person who leaves', async () => {
    expect((await send(owner, { to: { kind: 'people', ids: [max] } })).status).toBe(201);
    expect((await sent(owner))[0].audience).toBe('Max Muster');
    await b.db.query(`update zt_users set active = false, employment = employment || '{"startDate":"2016-01-01","endDate":"2017-01-31"}' where id = $1`, [max]);
    expect((await runRetention(b.db, b.orgId, { id: owner, email: null })).anonymized).toBe(1);
    expect((await b.db.query(`select 1 from zt_notice_recipients where user_id = $1`, [max])).rows).toEqual([]);
    expect((await sent(owner))[0].audience).toBe('1 ausgewählte Person');
    await b.db.query(`update zt_notices set created_at = now() - interval '4 years'`);
    await runHousekeeping(b.db);
    expect((await b.db.query(`select 1 from zt_notices union all select 1 from zt_notice_recipients`)).rows).toEqual([]);
  });
});
