import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap } from '@/domain/holidays';
import { isoWeekday, toISODate } from '@/domain/time';
import { audit } from './audit';
import { env } from './env';
import { firmMonth, inTurns, type Account, type FirmMonth } from './firms';
import { fmtMonth } from './format';
import { mailTo } from './mail';
import { orgRules, type OrgRow, type UserRow } from './org';
import { prevMonth } from './period';
import { clearEvents, countEvent, limitReached } from './rate-limit';
import { trialOf } from './trial';

/** On unless the company switches it off in its settings. */
export const tellsPayroll = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.payrollReady !== false;

const ONCE = { max: 1, windowMinutes: 100 * 24 * 60 };
/** So long after an approval the month before the last one is still announced. */
const LATE_DAYS = 10;
const people = (n: number) => `${n} ${n === 1 ? 'Person' : 'Personen'}`;

/**
 * On the morning of a working day: whoever does payroll hears once per company that the month before is approved for
 * everybody. One mail for all companies of a mailbox, with what the others still lack.
 */
export async function mailReady(db: DbClient): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  // somebody has signed in with the address, so it is theirs and not a typing error of the company
  const { rows: users } = await db.query<UserRow>(`select u.* from zt_users u join zt_orgs o on o.id = u.org_id where u.role = 'payroll' and u.active and u.deleted_at is null and u.email is not null and u.last_login_at is not null and o.deleted_at is null and o.settings->'payrollReady' is distinct from 'false'::jsonb order by u.created_at`);
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where id = any($1::uuid[])`, [[...new Set(users.map((u) => u.org_id))]]);
  const byMailbox = new Map<string, Account[]>();
  for (const user of users) {
    const org = orgs.find((o) => o.id === user.org_id);
    if (!org || trialOf(org)?.over) continue;
    const key = user.email!.toLowerCase();
    byMailbox.set(key, [...(byMailbox.get(key) ?? []), { user, org, isNew: false }]);
  }
  for (const accounts of byMailbox.values())
    // one mailbox with a problem never stops the others
    await tellMailbox(db, accounts, result).catch((e) => {
      skipped(accounts[0], e);
      result.failed++;
    });
  return result;
}

const skipped = (a: Account, e: unknown) => console.warn('[reminders] payroll skipped', a.user.id, e instanceof Error ? e.message : e);
const stateOf = (f: FirmMonth): string => (f.state === 'open' ? `${f.approved} von ${people(f.people)} freigegeben` : f.state === 'done' ? 'schon übernommen' : f.state === 'ready' ? 'schon übernommen, neu sind Nachträge' : 'nichts zu verrechnen');

async function tellMailbox(db: DbClient, accounts: Account[], result: { sent: number; failed: number }): Promise<void> {
  const today = toISODate(new Date(), accounts[0].org.time_zone);
  if (isoWeekday(today) > 5 || (holidayMap([Number(today.slice(0, 4))], orgRules(accounts[0].org).extraHolidays).get(today)?.factor ?? 0) >= 1) return;
  const last = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  // approved on the last days of a month, it is the one before the last in the morning
  const { rows: late } = await db.query<{ org_id: string }>(`select distinct org_id from zt_periods where org_id = any($1::uuid[]) and year = $2 and month = $3 and status = 'approved' and approved_at > now() - ($4 || ' days')::interval`, [accounts.map((a) => a.org.id), ...prevMonth(...last), String(LATE_DAYS)]);
  const behind = accounts.filter((a) => late.some((x) => x.org_id === a.org.id));
  // the mailbox may have accounts that are not about payroll: then the page of a company is not where a link leads for sure
  const { rows: all } = await db.query(`select 1 from zt_users u join zt_orgs o on o.id = u.org_id where lower(u.email) = lower($1) and u.active and u.deleted_at is null and o.deleted_at is null limit 2`, [accounts[0].user.email]);
  if (behind.length) await tellMonth(db, behind, ...prevMonth(...last), all.length < 2, result);
  await tellMonth(db, accounts, ...last, all.length < 2, result);
}

async function tellMonth(db: DbClient, accounts: Account[], year: number, month: number, onlyOne: boolean, result: { sent: number; failed: number }): Promise<void> {
  const key = (a: Account) => `payrollready:${a.user.id}:${year}-${month}`;
  const told = new Set<string>();
  for (const a of accounts) if (await limitReached(db, key(a), ONCE)) told.add(a.user.id);
  if (told.size === accounts.length) return;
  // a company with a problem never keeps the others back
  const firms = (await inTurns(accounts, (a) => firmMonth(db, a, year, month).then((f) => [{ a, f }], (e) => (skipped(a, e), [])))).flat();
  const fresh: typeof firms = [];
  // two runs at the same time send one mail
  for (const x of firms) if (x.f.state === 'ready' && x.f.fresh && !told.has(x.a.user.id) && !(await countEvent(db, key(x.a), ONCE))) fresh.push(x);
  if (!fresh.length) return;
  try {
    const label = fmtMonth(year, month);
    const line = ({ a, f }: (typeof firms)[number]) => `${a.org.name}: ${people(f.people)}${f.corrections ? `, dazu Korrekturen aus ${f.corrections === 1 ? 'einem früheren Monat' : `${f.corrections} früheren Monaten`}` : ''}`;
    const rest = firms.filter((x) => !fresh.includes(x));
    const ready = rest.filter((x) => x.f.state === 'ready' && x.f.fresh);
    const others = rest.filter((x) => !ready.includes(x));
    const single = accounts.length === 1;
    const { user, org } = (fresh.find((x) => !x.a.org.trial_ends_at) ?? fresh[0]).a;
    const text = [
      'Guten Tag,',
      single ? `${label} ist jetzt für alle freigegeben:\n${line(fresh[0])}\n\nDie Dateien für die Lohnverrechnung sind bereit.` : `${label} ist jetzt für alle freigegeben bei:\n${fresh.map(line).join('\n')}`,
      ready.length && `Schon gemeldet und noch nicht übernommen:\n${ready.map(line).join('\n')}`,
      others.length && `Die übrigen Firmen:\n${others.map(({ a, f }) => `${a.org.name}: ${stateOf(f)}`).join('\n')}`,
      `${env.appUrl}${onlyOne ? '/admin/export' : '/firmen'}?m=${year}-${String(month).padStart(2, '0')}`,
      'Diese Nachricht kommt einmal je Firma und Monat, am Morgen nach der letzten Freigabe.',
    ].filter(Boolean).join('\n\n');
    // nothing about other companies in the subject: it stands in the log of the first one
    const subject = single ? `${org.name}: ${label} ist fertig für die Lohnverrechnung` : `${label}: fertig für die Lohnverrechnung`;
    if (!(await mailTo(org, user.email!, subject, 'Fertig für die Lohnverrechnung', text, 'payroll_ready'))) {
      await clearEvents(db, fresh.map((x) => key(x.a)));
      result.failed++;
      return;
    }
    result.sent++;
    for (const x of fresh) await audit(db, { id: null, email: 'system', ip: null }, x.a.org.id, 'payroll.ready', 'user', x.a.user.id, null, { year, month, people: x.f.people });
  } catch (e) {
    await clearEvents(db, fresh.map((x) => key(x.a)));
    throw e;
  }
}
