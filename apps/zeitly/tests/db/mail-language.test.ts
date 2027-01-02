/** Mails to people who use the app come in the language they chose, with the German text below. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absenceApi from '@/app/api/absences/[id]/route';
import * as shiftsApi from '@/app/api/admin/shifts/route';
import { env } from '@/lib/env';
import { inviteUntold } from '@/lib/invite';
import { getLastMails } from '@/lib/mail';
import { mailPerson } from '@/lib/mail-person';

let b: Bench;
let boss: string, eva: string, tom: string;
const MON = '2027-02-01';
const post = async (body: Record<string, unknown>) => {
  await b.as(boss);
  const r = await b.call(shiftsApi.POST, { body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
let seen = 0;
const news = () => {
  const all = [...getLastMails()].reverse();
  const out = all.slice(seen);
  seen = all.length;
  return out;
};
const to = async (id: string) => {
  const { email } = await b.user(id);
  return news().filter((m) => m.to === email);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-01-28T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge');
  eva = await b.addUser('employee', 'Eva', {}, boss);
  tom = await b.addUser('employee', 'Tom', {}, boss);
  await b.db.query(`update zt_users set lang = 'en' where id = $1`, [eva]);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_shifts`);
  news();
});

describe('in the own language', () => {
  it('the schedule, and what changes in it', async () => {
    const shift = { date: MON, start: '08:00', end: '16:30', breakMinutes: 30, location: 'office' };
    const mine = await post({ action: 'upsert', shift: { ...shift, userId: eva, note: 'Inventur' } });
    await post({ action: 'upsert', shift: { ...shift, userId: tom } });
    await post({ action: 'publish', monday: MON, force: true });
    const all = news();
    const [e, t] = await Promise.all([eva, tom].map(async (id) => all.find((m) => m.to === (id === eva ? 'eva' : 'tom') || m.text.includes(id === eva ? 'Hello Eva' : 'Hallo Tom'))!));
    expect(e.subject).toMatch(/^Schedule week 05, 2027 – /);
    expect(e.text).toContain('your schedule for week 05, 2027 (1.2.2027–7.2.2027):\n\nMon 1.2.  08:00–16:30  Break 30 min  Office  · Inventur');
    expect(e.text).toContain('\n\n———\nDeutsch:\n\nHallo Eva,\n\ndein Dienstplan für 2027 KW 05 (1.2.2027–7.2.2027):\n\nMo 1.2.  08:00–16:30  Pause 30 min  Büro  · Inventur');
    expect(e.html).toContain('lang="de"');
    // whoever reads German, or has not chosen, gets it once
    expect(t.text).toContain('dein Dienstplan für 2027 KW 05');
    expect(t.text).not.toContain('Deutsch:');
    const id = mine.shift?.id ?? (await b.db.query<{ id: string }>(`select id from zt_shifts where user_id = $1`, [eva])).rows[0].id;
    await post({ action: 'upsert', shift: { ...shift, id, userId: eva, start: '09:00', note: 'Inventur' } });
    await post({ action: 'publish', monday: MON, force: true });
    const [changed, ...more] = await to(eva);
    expect(more).toEqual([]);
    expect(changed.text).toMatch(/cancelled: Mon 1\.2\. {2}08:00–16:30.*\nnew: Mon 1\.2\. {2}09:00–16:30/);
    expect(changed.text).toMatch(/entfällt: Mo 1\.2\. {2}08:00–16:30.*\nneu: Mo 1\.2\. {2}09:00–16:30/);
  });

  it('a decision about days off, without saying that somebody is sick', async () => {
    const add = async (type: string) => (await b.db.query<{ id: string }>(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1, $2, $3, '2027-03-01', '2027-03-02', 'requested') returning id`, [b.orgId, eva, type])).rows[0].id;
    await b.as(boss);
    const decide = async (id: string, body: Record<string, unknown>) => expect((await b.call(absenceApi.PATCH, { method: 'PATCH', body, params: { id } })).status).toBe(200);
    await decide(await add('vacation'), { status: 'rejected', reason: 'Inventur' });
    const [no] = await to(eva);
    expect(no.text).toContain('Your request has been rejected: Holiday (Urlaub) (1.3.2027 – 2.3.2027)\nReason: Inventur');
    expect(no.text).toContain('Dein Antrag wurde abgelehnt: Urlaub (1.3.2027 – 2.3.2027)\nGrund: Inventur');
    await b.db.query(`delete from zt_absences`);
    await decide(await add('sick'), { status: 'approved' });
    const [yes] = await to(eva);
    expect(yes.subject).toBe('Absence: approved');
    expect(`${yes.subject} ${yes.text} ${yes.html}`).not.toMatch(/krank|sick/i);
  });

  it('the invitation, when the office has set the language', async () => {
    await b.db.query(`update zt_users set invited_at = null, last_login_at = null, lang = 'tr' where id = $1`, [tom]);
    expect((await inviteUntold(b.db, await b.org(), 'Inge', [tom])).invited).toEqual([tom]);
    const [m] = await to(tom);
    expect(m.subject).toMatch(/^Davet: /);
    expect(m.text).toContain(`${env.appUrl}/login?org=`);
    expect(m.text).toContain('Deutsch:\n\nHallo Tom,');
    expect(m.html).toContain('>Şimdi giriş yap</a>');
    expect(m.html).not.toContain('>Jetzt anmelden</a>');
    // the button brings the address along, where no server logs it
    expect(m.html).toMatch(/href="[^"?]*\/login\?org=[^"#]+#[^"]+%40[^"]+"/);
    expect(m.text).not.toContain('Die App gibt es auch in');
    await b.db.query(`update zt_users set invited_at = null, lang = null where id = $1`, [tom]);
    await inviteUntold(b.db, await b.org(), 'Inge', [tom]);
    expect((await to(tom))[0].text).toContain('Die App gibt es auch in: English, ');
  });

  it('what people typed stays text', async () => {
    await mailPerson(await b.org(), { email: 'x@firma.at', lang: 'hu' }, 'test', (t) => ({ subject: 'x', title: '<b>', text: `<img src=x>  ${t('Viele Grüße')}`, button: '<i>' }), { link: 'https://x.at/"><script>' });
    const [m] = news();
    expect(m.html).not.toMatch(/<img|<b>|<i>|<script/);
    expect(m.html).toContain('&lt;img src=x&gt;&nbsp; Üdvözlettel');
  });
});
