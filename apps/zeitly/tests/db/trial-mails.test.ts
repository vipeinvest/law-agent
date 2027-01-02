import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { env } from '@/lib/env';
import { getLastMails, sendMail, withoutLinks } from '@/lib/mail';
import { TRIAL } from '@/lib/trial';

let b: Bench;
let member: string;
beforeAll(async () => {
  b = await createBench();
  member = (await b.user(await b.addUser('employee', 'Max'))).email!;
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_rate_limits`);
  await b.db.query(`update zt_orgs set trial_ends_at = now() + interval '3 days' where id = $1`, [b.orgId]);
});
const mail = (to: string, template = 'invite', text = 'Test') => sendMail({ to, subject: text, text, html: text, template, orgId: b.orgId });
const sent = async (n: number, to: string, template?: string) => (await Promise.all(Array.from({ length: n }, () => mail(to, template)))).filter((r) => r.ok).length;

it('a company on trial sends a limited number of mails a day, also in parallel', async () => {
  expect(await sent(TRIAL.mailsPerDay + 15, member)).toBe(TRIAL.mailsPerDay);
  expect((await mail(member)).error).toContain('pro Tag');
  expect((await mail(member, 'login_code')).ok).toBe(true); // everybody always gets in
});

it('only a few of them go to people outside the company', async () => {
  expect(await sent(TRIAL.outsideMailsPerDay + 5, 'fremd@example.org')).toBe(TRIAL.outsideMailsPerDay);
  expect((await mail(member)).ok).toBe(true);
});

it('without an end date there is no limit and nothing is changed', async () => {
  await b.db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [b.orgId]);
  expect(await sent(TRIAL.mailsPerDay + 5, 'fremd@example.org')).toBe(TRIAL.mailsPerDay + 5);
  await mail(member, 'invite', 'https://example.org');
  expect(getLastMails()[0].text).toBe('https://example.org');
});

it('links to other sites are taken out', async () => {
  await mail(member, 'invite', `Los: https://boese.example/x und www.boese.example, dann ${env.appUrl}/login?org=a`);
  expect(getLastMails()[0].text).toBe(`Los: … und … dann ${env.appUrl}/login?org=a`);
  for (const s of ['Paket wartet: post-at.example/zoll jetzt', 'Los auf boese.com', 'boese.example/']) expect(withoutLinks(s), s).toContain('…');
  for (const s of ['max.muster@firma.at', 'Dienst 07:00–15:30, z.B. Dr. Max u.a.', 'Plan.pdf, 38.5/Woche, 1.12./2.12.', '<p style="margin:0.5em">Hallo.</p>']) expect(withoutLinks(s), s).toBe(s);
  expect(withoutLinks(`<a href="${env.appUrl}/login">x</a> <a href="HTTPS://boese.example">y</a> ${env.appUrl}.boese.example`)).toBe(`<a href="${env.appUrl}/login">x</a> <a href="…">y</a> …`);
});
