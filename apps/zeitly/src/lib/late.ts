import 'server-only';
import type { DbClient } from '@/db/client';
import { toISODate, toLocalTime } from '@/domain/time';
import { audit } from './audit';
import { env } from './env';
import type { OrgRow, UserRow } from './org';
import { hello, mailPerson } from './mail-person';
import { evaluateUserMonth } from './period';
import { clearEvents, countEvent, uncountEvent } from './rate-limit';
import { listOrgAbsences } from './repo';
import { managersOf } from './team';
import { todayBoard, type ClockNow, type TodayRow } from './today';
import { trialOf } from './trial';

/** Chosen by the company in its settings: at night a mail can wake somebody. */
export const tellsOfLate = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.tellLate === true;

/** Minutes after the start of a shift: earlier the board does not call it late, and later the mail would be old news. */
const FROM = 15;
const TO = 75;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clockTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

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

async function tellCompany(db: DbClient, org: OrgRow, result: { told: number; failed: number }): Promise<void> {
  if (trialOf(org)?.over) return;
  const now = new Date();
  const today = toISODate(now, org.time_zone);
  const time = toLocalTime(now, org.time_zone);
  const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  if (minutes < FROM) return;
  // who cannot clock in yet is no news: without an invitation, or without a PIN for the tablet
  const { rows: users } = await db.query<UserRow>(
    `select u.* from zt_users u where u.org_id = $1 and u.active and u.deleted_at is null
        and ((u.email is not null and (u.invited_at is not null or u.last_login_at is not null)) or exists (select 1 from zt_pins p where p.user_id = u.id))
        and exists (select 1 from zt_shifts s where s.org_id = $1 and s.user_id = u.id and s.date = $2 and s.status = 'published' and s.start_time between $3 and $4)
        and not exists (select 1 from zt_timers t where t.user_id = u.id) order by u.name`,
    [org.id, today, clockTime(Math.max(0, minutes - TO)), clockTime(minutes - FROM)],
  );
  if (!users.length) return;
  const [year, month] = today.split('-').map(Number);
  const people = [];
  for (const u of users) people.push(await evaluateUserMonth(db, org, u, year, month, { balances: false }));
  const clocks: ClockNow[] = [];
  const late = (await todayBoard(db, org, people, clocks, await listOrgAbsences(db, org.id, today, today, 'requested'), now)).filter((r) => r.state === 'late' && r.start && r.start >= clockTime(Math.max(0, minutes - TO)));
  const forLead = new Map<string, { name: string; rows: Array<{ row: TodayRow; key: string; user: UserRow }> }>();
  for (const row of late) {
    const user = users.find((u) => u.id === row.userId)!;
    const key = (who: string) => `late:${who}:${user.id}:${today}:${row.start}`;
    // taken before sending: two runs at the same time send one mail
    if (user.email && !(await countEvent(db, key('person'), { max: 1, windowMinutes: 1440 }))) {
      const sent = await mailPerson(org, user, 'late', (t) => ({
        subject: t('Noch nicht eingestempelt'),
        title: t('Noch nicht eingestempelt'),
        text: [
          hello(user.name, t),
          t('deine Schicht hat um {time} begonnen, und deine Uhr läuft noch nicht.', { time: row.start! }),
          t('Arbeitest du schon? Dann stemple jetzt ein und trag die Zeit davor nach. Kommst du später oder gar nicht, gib bitte gleich deiner Führungskraft Bescheid.'),
          `${t('Viele Grüße')}\n${org.name}`,
        ].join('\n\n'),
        button: t('Zur Stempeluhr'),
      }), { link: `${env.appUrl}/app` });
      if (!sent.ok) await uncountEvent(db, [key('person')]);
      result[sent.ok ? 'told' : 'failed']++;
      if (env.resendApiKey) await wait(500); // the provider takes about two a second
    }
    if (await countEvent(db, key('lead'), { max: 1, windowMinutes: 1440 })) continue;
    for (const l of await managersOf(db, user)) forLead.set(l.email, { name: l.name, rows: [...(forLead.get(l.email)?.rows ?? []), { row, key: key('lead'), user }] });
  }
  const reached = new Set<string>();
  for (const [email, { name, rows }] of forLead) {
    const list = rows.map(({ row, user }) => `${row.name}  ${row.detail}${user.phone ? `, Tel. ${user.phone}` : ''}`);
    const sent = await mailPerson(org, { email }, 'late_lead', (t) => ({
      subject: rows.length === 1 ? `Nicht eingestempelt: ${rows[0].row.name}` : `Nicht eingestempelt: ${rows.length} Personen`,
      title: 'Laut Dienstplan im Dienst, aber nicht eingestempelt',
      text: [hello(name, t), `Stand ${time} Uhr:\n${list.join('\n')}`, 'Vielleicht wurde nur das Stempeln vergessen. Wer eine E-Mail-Adresse hinterlegt hat, wurde auch selbst angeschrieben.', 'Abschalten könnt ihr diese E-Mail unter Einstellungen → „Automatische Erinnerung“.'].join('\n\n'),
      button: 'Wer ist heute da?',
    }), { link: `${env.appUrl}/admin` });
    result[sent.ok ? 'told' : 'failed']++;
    if (sent.ok) for (const r of rows) reached.add(r.key);
    if (env.resendApiKey) await wait(500);
  }
  for (const { key, user, row } of [...new Map([...forLead.values()].flatMap((x) => x.rows).map((r) => [r.key, r])).values()])
    if (reached.has(key)) await audit(db, { id: null, email: 'system', ip: null }, org.id, 'timer.late_told', 'user', user.id, null, { date: today, start: row.start });
    else await clearEvents(db, [key]); // the next run tries again
}
