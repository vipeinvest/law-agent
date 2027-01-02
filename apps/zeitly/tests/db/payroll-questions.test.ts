/** Payroll asks about a month, admins answer; mails say that there is something, not what. */
import React from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import MonthPage from '@/app/(app)/admin/export/monat/[id]/page';
import * as api from '@/app/api/admin/payroll-questions/route';
import { getSession } from '@/lib/auth';
import { firmMonth } from '@/lib/firms';
import * as mail from '@/lib/mail';
import { runRetention } from '@/lib/maintenance';
import { payrollQuestions, tellQuestions, waitingQuestions } from '@/lib/payroll-questions';

let b: Bench;
let owner: string, admin: string, manager: string, eva: string, office: string, second: string;
let seen = 0;
const news = () => {
  const all = [...mail.getLastMails()].reverse();
  const out = all.slice(seen);
  seen = all.length;
  return out;
};
const ask = async (who: string, more: Record<string, unknown> = {}) => {
  await b.as(who);
  return b.call(api.POST, { body: { year: 2026, month: 11, userId: eva, question: 'Wie viele Kilometer waren es am 12.?', request: crypto.randomUUID(), ...more } });
};
const answer = async (who: string, id: string, text = '84 km') => {
  await b.as(who);
  return b.call(api.PATCH, { method: 'PATCH', body: { id, answer: text } });
};
const session = async (who: string) => (await b.as(who), (await getSession())!);
const read = async (who: string, month = 11) => {
  return payrollQuestions(b.db, await session(who), 2026, month);
};

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge');
  admin = await b.addUser('admin', 'Olga');
  manager = await b.addUser('manager', 'Max');
  eva = await b.addUser('employee', 'Eva', {}, manager);
  office = await b.addUser('payroll', 'Kanzlei');
  second = await b.addUser('payroll', 'Paula');
  await b.db.query(`update zt_users set last_login_at = now() where id = any($1::uuid[])`, [[owner, admin, manager, office]]);
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_payroll_questions`);
  await b.db.query(`delete from zt_rate_limits`);
  news();
});

describe('questions of payroll', () => {
  it('go with the month of a person, which only payroll reads here', async () => {
    vi.stubGlobal('React', React);
    const open = async (who: string | null, id: string, m = '2026-11') => {
      await b.as(who);
      return MonthPage({ params: { id }, searchParams: { m } }).then(
        () => 'open',
        (e: { digest?: string }) => e.digest ?? String(e),
      );
    };
    const other = (await b.db.query<{ id: string }>(`with o as (insert into zt_orgs (slug, name) values ('andere-monat', 'Andere') returning id) insert into zt_users (org_id, name) select id, 'Fremd' from o returning id`)).rows[0].id;
    expect(await open(office, eva)).toBe('open');
    for (const [id, m] of [[other, '2026-11'], [crypto.randomUUID(), '2026-11'], ['x', '2026-11'], [eva, '2026-13'], [eva, '']]) expect(await open(office, id, m), `${id} ${m}`).toBe('NEXT_NOT_FOUND');
    // before the first day there is nothing to read
    expect(await open(office, eva, '2026-05')).toBe('NEXT_NOT_FOUND');
    for (const who of [owner, admin, manager, eva]) expect(await open(who, eva)).toContain(`NEXT_REDIRECT;replace;/admin/mitarbeiter/${eva}?m=2026-11`);
    expect(await open(null, eva)).toContain('NEXT_REDIRECT');
  });

  it('are asked by payroll, answered by admins, and hidden from everybody else', async () => {
    for (const who of [manager, eva]) expect((await ask(who)).status).toBe(401);
    expect((await ask(owner)).status).toBe(403);
    expect((await ask(office)).status).toBe(200);
    const [q] = await read(admin);
    expect(q).toMatchObject({ name: 'Eva', question: 'Wie viele Kilometer waren es am 12.?', askedBy: 'Kanzlei', answer: null, own: false });
    expect([await read(manager), await read(eva)]).toEqual([[], []]);
    for (const who of [manager, eva, office]) expect((await answer(who, q.id)).status).toBe(401);
    expect((await answer(admin, q.id)).status).toBe(200);
    expect((await answer(owner, q.id, 'anders')).status).toBe(409);
    expect((await read(office))[0]).toMatchObject({ answer: '84 km', answeredBy: 'Olga', own: true });
    const { rows } = await b.db.query<{ action: string; row: string }>(`select action, coalesce(before::text, '') || coalesce(after::text, '') as row from zt_audit_log where entity = 'payroll_question' order by id`);
    expect(rows.map((r) => r.action)).toEqual(['payroll.question', 'payroll.answer']);
    expect(rows.map((r) => r.row).join()).not.toMatch(/Kilometer|84 km/);
  });

  it('say in the mail neither who nor what it is about', async () => {
    await ask(office);
    const first = news();
    expect(first.map((m) => m.to).sort()).toEqual([(await b.user(owner)).email, (await b.user(admin)).email].sort());
    expect(first[0].text).toContain('eine Rückfrage zu November 2026');
    expect(first[0].text).toContain('/admin/export?m=2026-11#rueckfragen');
    expect(first.map((m) => m.subject + m.html).join()).not.toMatch(/Kilometer|Eva/);
    const [q] = await read(admin);
    await answer(admin, q.id);
    const back = news();
    expect(back.map((m) => m.to)).toEqual([(await b.user(office)).email]);
    expect(back[0].subject + back[0].html).not.toMatch(/84|Eva/);
  });

  it('several in a row are one mail, and the rest follows in the morning', async () => {
    await ask(office);
    await ask(office, { userId: null, question: 'Gibt es ein 13. Gehalt?' });
    await ask(office, { month: 10 });
    expect(news()).toHaveLength(2);
    expect(await tellQuestions(b.db)).toEqual({ sent: 2, failed: 0 });
    expect(news()[0].text).toContain('2 Rückfragen zu Oktober 2026, November 2026');
    expect(await tellQuestions(b.db)).toEqual({ sent: 0, failed: 0 });
  });

  it('nobody there to be told: tried again in the morning, for two weeks', async () => {
    await b.db.query(`update zt_users set last_login_at = null where role in ('owner', 'admin')`);
    await ask(office);
    expect(await tellQuestions(b.db)).toEqual({ sent: 0, failed: 0 });
    await b.db.query(`update zt_users set last_login_at = now() where role in ('owner', 'admin')`);
    await b.db.query(`update zt_payroll_questions set created_at = now() - interval '15 days'`);
    expect(await tellQuestions(b.db)).toEqual({ sent: 0, failed: 0 });
    await b.db.query(`update zt_payroll_questions set created_at = now() - interval '13 days'`);
    expect(await tellQuestions(b.db)).toEqual({ sent: 2, failed: 0 });
  });

  it('a mail that breaks is not lost, and taking back does not end the quiet hour', async () => {
    const broken = vi.spyOn(mail, 'mailTo').mockRejectedValue(new Error('connection lost'));
    await ask(office);
    broken.mockRestore();
    expect(await tellQuestions(b.db)).toEqual({ sent: 2, failed: 0 });
    news();
    await b.as(office);
    await b.call(api.DELETE, { method: 'DELETE', body: { id: (await read(office))[0].id } });
    await ask(office);
    expect(news()).toEqual([]);
  });

  it('the answer reaches payroll also when whoever asked is gone', async () => {
    await ask(office);
    news();
    await b.db.query(`update zt_users set last_login_at = now() where id = $1`, [second]);
    await b.db.query(`update zt_users set active = false where id = $1`, [office]);
    await answer(admin, (await read(admin))[0].id);
    expect(news().map((m) => m.to)).toEqual([(await b.user(second)).email]);
    await b.db.query(`update zt_users set active = true where id = $1`, [office]);
    await b.db.query(`update zt_users set last_login_at = null where id = $1`, [second]);
  });

  it('are kept once when the form is sent twice, and only for people of the company', async () => {
    const request = crypto.randomUUID();
    await ask(office, { request });
    await ask(office, { request });
    expect(await read(office)).toHaveLength(1);
    expect((await ask(office, { userId: crypto.randomUUID() })).status).toBe(404);
    expect((await ask(office, { question: '  ' })).status).toBe(400);
  });

  it('can be taken back by whoever asked, until there is an answer', async () => {
    await ask(office);
    const [q] = await read(office);
    const drop = async (who: string) => (await b.as(who), (await b.call(api.DELETE, { method: 'DELETE', body: { id: q.id } })).status);
    expect([await drop(manager), await drop(second), await drop(admin)]).toEqual([401, 409, 409]);
    expect(await drop(office)).toBe(200);
    expect(await read(office)).toEqual([]);
    await ask(office);
    const [next] = await read(office);
    await answer(admin, next.id);
    await b.as(office);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id: next.id } })).status).toBe(409);
  });

  it('open ones of other months stay in view, and the start page counts them', async () => {
    await ask(office, { month: 9 });
    await ask(office);
    expect((await read(admin, 11)).map((q) => q.month)).toEqual([9, 11]);
    expect(await waitingQuestions(b.db, b.orgId)).toEqual({ count: 2, month: '2026-09' });
    const s = await session(office);
    expect((await firmMonth(b.db, { user: s.user, org: s.org, isNew: false }, 2026, 11)).questions).toBe(1);
    await answer(admin, (await read(admin, 9))[0].id);
    // the mail about the answer leads to one month only, so a new one is shown everywhere for a while
    expect((await read(office, 11)).map((q) => [q.month, q.answer])).toEqual([[11, null], [9, '84 km']]);
    await b.db.query(`update zt_payroll_questions set answered_at = now() - interval '15 days' where answer is not null`);
    expect((await read(admin, 11)).map((q) => q.month)).toEqual([11]);
  });

  it('go with the yearly run, also those about nobody, but not of people whose data is on hold', async () => {
    for (const userId of [eva, manager, null]) await ask(office, { userId });
    await b.db.query(`update zt_payroll_questions set year = 2010`);
    await b.db.query(`update zt_users set retention_hold = 'Verfahren' where id = $1`, [eva]);
    await runRetention(b.db, b.orgId, { id: owner, email: null, ip: null });
    expect((await b.db.query<{ user_id: string }>(`select user_id from zt_payroll_questions`)).rows).toEqual([{ user_id: eva }]);
    await b.db.query(`update zt_users set retention_hold = null where id = $1`, [eva]);
  });
});
