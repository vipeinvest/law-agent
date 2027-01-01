import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { localDateTimeToInstant, toISODate, toLocalTime } from '@/domain/time';
import type { EntryType } from '@/domain/types';
import { audit } from './audit';
import { hmac } from './crypto';
import { env } from './env';
import type { OrgRow, UserRow } from './org';
import { hello, mailPerson } from './mail-person';
import { isForgotten } from './open-points';
import { evaluateUserMonth } from './period';
import { clearEvents, countEvent, limitReached } from './rate-limit';
import { listOrgAbsences } from './repo';
import { listPublishedShifts } from './repo-v2';
import { managersOf } from './team';
import { todayBoard, type TodayRow } from './today';
import { trialOf } from './trial';

/** Chosen by the company in its settings: at night a mail can wake somebody. */
export const tellsOfLate = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.tellLate === true;

/** Minutes after the start of a shift: earlier the board does not call it late, and later the mail would be old news. */
const FROM = 15;
const TO = 75;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every few minutes: whoever has not clocked in for a shift that has begun hears about it once, and so does their manager. */
export async function tellOfLate(db: DbClient): Promise<{ told: number; failed: number }> {
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where deleted_at is null and settings->'tellLate' = 'true'::jsonb`);
  const result = { told: 0, failed: 0 };
  // one company with a problem never stops the others
  for (const org of orgs)
    await tellCompany(db, org, result).catch((e) => {
      console.warn('[late] company skipped', org.id, e instanceof Error ? e.message : e);
      result.failed++;
    });
  return result;
}

const ONCE = { max: 1, windowMinutes: 1440 };
/** So often a mail that the provider refuses is tried within an hour. */
const TRIES = { max: 3, windowMinutes: 60 };

async function tellCompany(db: DbClient, org: OrgRow, result: { told: number; failed: number }): Promise<void> {
  if (trialOf(org)?.over) return;
  const now = new Date();
  const today = toISODate(now, org.time_zone);
  const time = toLocalTime(now, org.time_zone);
  // what people know counts, not a change that is still to be published; and real minutes, also when the clocks change
  const minutesSince = (start: string) => (now.getTime() - new Date(localDateTimeToInstant(today, start, org.time_zone)).getTime()) / 60_000;
  const due = (await listPublishedShifts(db, org.id, today, today)).filter((s) => minutesSince(s.start_time) >= FROM && minutesSince(s.start_time) <= TO);
  if (!due.length) return;
  // who cannot clock in yet is no news: without an invitation, or without a PIN for the tablet
  const { rows: users } = await db.query<UserRow>(
    `select u.* from zt_users u where u.org_id = $1 and u.id = any($2::uuid[]) and u.active and u.deleted_at is null
        and ((u.email is not null and (u.invited_at is not null or u.last_login_at is not null)) or exists (select 1 from zt_pins p where p.user_id = u.id)) order by u.name`,
    [org.id, due.map((s) => s.user_id)],
  );
  /** Whose clock runs; one that somebody forgot yesterday says nothing about today. */
  const running = async (ids: string[]) => new Set((await db.query<{ user_id: string; started_at: string; type: EntryType }>(`select user_id, started_at, type from zt_timers where user_id = any($1::uuid[])`, [ids])).rows.filter((t) => !isForgotten(t)).map((t) => t.user_id));
  const there = await running(users.map((u) => u.id));
  const missing = users.filter((u) => !there.has(u.id)).sort(byName);
  if (!missing.length) return;
  const [year, month] = today.split('-').map(Number);
  const people = [];
  for (const u of missing) people.push(await evaluateUserMonth(db, org, u, year, month, { balances: false }));
  const late = (await todayBoard(db, org, people, [], await listOrgAbsences(db, org.id, today, today, 'requested'), now)).filter((r) => r.state === 'late' && due.some((s) => s.user_id === r.userId && s.start_time === r.start));

  /** One mail about shifts of which this address has not heard yet, noted with the people it is about. */
  const tell = async (who: 'person' | 'lead', email: string, about: TodayRow[], send: (rows: TodayRow[]) => Promise<{ ok: boolean }>): Promise<void> => {
    const to = hmac(env.sessionSecret || 'dev', `late:${email}`).slice(0, 32);
    const refused = `late:refused:${to}`;
    const key = (row: TodayRow) => `late:${who}:${to}:${row.userId}:${today}:${row.start}`;
    if (await limitReached(db, refused, TRIES)) return;
    // the mails before took their time: some may have clocked in since
    const now = await running(about.map((r) => r.userId));
    const rows: TodayRow[] = [];
    // taken before sending: two runs at the same time send one mail
    for (const r of about) if (!now.has(r.userId) && !(await countEvent(db, key(r), ONCE))) rows.push(r);
    if (!rows.length) return;
    let ok = false;
    try {
      ({ ok } = await send(rows));
    } finally {
      if (!ok) {
        await clearEvents(db, rows.map((r) => key(r))); // the next run tries again
        await countEvent(db, refused, TRIES);
      }
    }
    result[ok ? 'told' : 'failed']++;
    if (ok) for (const r of rows) await audit(db, { id: null, email: 'system', ip: null }, org.id, 'timer.late_told', 'user', r.userId, null, { date: today, start: r.start, to: who });
    if (env.resendApiKey) await wait(500); // the provider takes about two a second
  };

  const user = (row: TodayRow) => missing.find((u) => u.id === row.userId)!;
  const forLead = new Map<string, { name: string; rows: TodayRow[] }>();
  for (const row of late) {
    const u = user(row);
    for (const l of await managersOf(db, u)) forLead.set(l.email, { name: l.name, rows: [...(forLead.get(l.email)?.rows ?? []), row] });
    if (u.email)
      await tell('person', u.email, [row], () =>
        mailPerson(org, u, 'late', (t) => ({
          subject: t('Noch nicht eingestempelt'),
          title: t('Noch nicht eingestempelt'),
          text: [
            hello(u.name, t),
            t('deine Schicht hat um {time} begonnen, und deine Uhr läuft noch nicht.', { time: row.start! }),
            t('Arbeitest du schon? Dann stemple jetzt ein und trag die Zeit davor nach. Kommst du später oder gar nicht, gib bitte gleich deiner Führungskraft Bescheid.'),
            `${t('Viele Grüße')}\n${org.name}`,
          ].join('\n\n'),
          button: t('Zur Stempeluhr'),
        }), { link: `${env.appUrl}/app` }),
      );
  }
  for (const [email, { name, rows: about }] of forLead)
    await tell('lead', email, about, (rows) =>
      mailPerson(org, { email }, 'late_lead', (t) => ({
        subject: rows.length === 1 ? `Nicht eingestempelt: ${rows[0].name}` : `Nicht eingestempelt: ${rows.length} Personen`,
        title: 'Laut Dienstplan im Dienst, aber nicht eingestempelt',
        text: [hello(name, t), `Stand ${time} Uhr:\n${rows.map((r) => `${r.name}  ${r.detail}${user(r).phone ? `, Tel. ${user(r).phone}` : ''}`).join('\n')}`, 'Vielleicht wurde nur das Stempeln vergessen. Wer eine E-Mail-Adresse hinterlegt hat, wurde auch selbst angeschrieben.', 'Abschalten könnt ihr diese E-Mail unter Einstellungen → „Automatische Erinnerung“.'].join('\n\n'),
        button: 'Wer ist heute da?',
      }), { link: `${env.appUrl}/admin` }),
    );
}
