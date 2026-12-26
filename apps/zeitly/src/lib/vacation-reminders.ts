import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { addDays, toISODate } from '@/domain/time';
import type { Absence } from '@/domain/types';
import { countAbsenceDays } from '@/domain/workday';
import { contractOn } from '@/domain/contract';
import { isLang, type T } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { fmtDate, fmtDays } from './format';
import { inTx, lockUsers } from './locks';
import { mailNotice, seesNotices, type Sender } from './notices';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { listOrgAbsences, toAbsence, visibleUsers, type AbsenceRow } from './repo';
import { vacationYears, type VacationYear } from './vacation';

/** One reminder and what became of it. */
export interface VacationReminder {
  id: string;
  /** With the end of this year the days can lapse. */
  year: number;
  days: number;
  at: string;
  from: string | null;
  readAt: string | null;
  mail: 'none' | 'sent' | 'sending' | 'failed';
  /** Told on paper; the app only keeps that it was done. */
  written: boolean;
  text: string;
}
export interface OldVacation {
  id: string;
  name: string;
  /** Days of the year before last or earlier. */
  old: number;
  /** Of these, days somebody was reminded of in an earlier year: they may have lapsed. */
  lapsed: number;
  /** Days of work left this year with nothing entered for them; null when a roster decides on them. */
  workdays: number | null;
  /** Has a login or a PIN for the tablet, so the app can tell them. */
  reachable: boolean;
  last: VacationReminder | null;
  /** The last one covers all days that are old now. */
  told: boolean;
  /** When an earlier reminder of this year was read, if the last one was not. */
  readBefore: string | null;
}

/** All reminders of these people, newest first. */
export async function vacationReminders(db: DbClient, orgId: string, userIds: string[]): Promise<Map<string, VacationReminder[]>> {
  const { rows } = await db.query<{ id: string; user_id: string; year: number; days: number; at: string; from: string | null; read_at: string | null; mail: string | null; sending: boolean; written: boolean; title: string; body: string }>(
    `select n.id, r.user_id, n.vacation_year as year, n.vacation_days::float8 as days, n.created_at as at, u.name as "from", r.read_at, r.mail, n.vacation_written as written, n.title, n.body, n.created_at > now() - interval '15 minutes' as sending
       from zt_notices n join zt_notice_recipients r on r.notice_id = n.id left join zt_users u on u.id = n.created_by
      where n.org_id = $1 and n.vacation_year is not null and r.user_id = any($2::uuid[]) order by n.created_at desc`,
    [orgId, userIds],
  );
  const out = new Map<string, VacationReminder[]>(userIds.map((id) => [id, []]));
  // still "open" after a while: the server was restarted in between
  for (const r of rows) out.get(r.user_id)!.push({ id: r.id, year: r.year, days: r.days, at: r.at, from: r.from, readAt: r.read_at, mail: !r.mail ? 'none' : r.mail === 'sent' ? 'sent' : r.mail === 'open' && r.sending ? 'sending' : 'failed', written: r.written, text: `${r.title}\n\n${r.body}` });
  return out;
}

/** Everybody one leads who may have an account, payroll and people without time recording included, but not oneself. */
export const reminderPeople = async (db: DbClient, s: Session, department?: string | null) => (await visibleUsers(db, s.user)).filter((u) => u.active && u.id !== s.user.id && (!department || u.department_id === department));

/** Whoever of these people has vacation left that can lapse. `accounts` are those of this year, when they are there already. */
export async function oldVacation(db: DbClient, s: { org: OrgRow }, people: UserRow[], accounts?: Map<string, VacationYear>): Promise<OldVacation[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const year = Number(today.slice(0, 4));
  const of = accounts ?? (await vacationYears(db, s.org, people, year, today));
  const who = people.filter((u) => of.get(u.id)!.old > 0);
  if (!who.length) return [];
  const ids = who.map((u) => u.id);
  const reminders = await vacationReminders(db, s.org.id, ids);
  const pins = new Set((await db.query<{ user_id: string }>(`select user_id from zt_pins where user_id = any($1::uuid[])`, [ids])).rows.map((r) => r.user_id));
  const away = (await listOrgAbsences(db, s.org.id, today, `${year}-12-31`)).filter((a) => a.status !== 'rejected');
  return who.map((u) => {
    const v = of.get(u.id)!;
    const mine = reminders.get(u.id)!;
    const now = mine.filter((r) => r.year === year);
    const last = now[0] ?? null;
    return {
      id: u.id, name: u.name, old: v.old,
      lapsed: mine.some((r) => r.year < year) ? v.past : 0,
      workdays: workdaysLeft(s.org, u, today, away.filter((a) => a.user_id === u.id)),
      reachable: seesNotices(u, pins.has(u.id), s.org),
      last,
      told: !!last && last.days >= v.old,
      readBefore: last && !last.readAt ? (now.find((r) => r.readAt)?.readAt ?? null) : null,
    };
  });
}

function workdaysLeft(org: OrgRow, u: UserRow, today: string, away: AbsenceRow[]): number | null {
  const [from, to] = [addDays(today, 1), `${today.slice(0, 4)}-12-31`];
  const rules = orgRules(org);
  const employment = userEmployment(u, rules);
  if (contractOn(employment, today).targetMode === 'plan') return null;
  if (from > to) return 0;
  const count = (absences: Absence[]) => Object.values(countAbsenceDays({ rules, employment, absences, from, to, includeRequested: true })).reduce((a, b) => a + b, 0);
  const all = count([{ id: 'all', userId: u.id, type: 'vacation', status: 'approved', dateFrom: from, dateTo: to, portion: 1, note: null }]);
  return Math.max(0, all - count(away.map(toAbsence)));
}

export const reminderTitle = (t: T) => t('Bitte nimm deinen alten Urlaub');
export const reminderText = (t: T, year: number, days: number) =>
  [
    t('Von deinem Urlaub aus {year} oder früher sind noch offen: {days}.', { year: year - 2, days: fmtDays(days, t) }),
    t('Bitte nimm diesen Urlaub bis {date}. Danach kann er verjähren und damit verloren gehen (§ 4 Abs 5 UrlG).', { date: fmtDate(`${year}-12-31`) }),
    t('Beantragen kannst du ihn in der App unter „{page}“. Wenn du ihn bis dahin nicht nehmen kannst, sprich bitte gleich mit deiner Führungskraft.', { page: t('Abwesenheit') }),
  ].join('\n\n');

export const remindSchema = z.object({ userIds: z.array(z.string().uuid()).min(1, 'Bitte mindestens eine Person auswählen.').max(2000), written: z.boolean().default(false) });

export interface RemindResult {
  told: string[];
  /** Nothing old is left by now, or the app cannot tell them. */
  skipped: string[];
  /** The notices that still have to go out by mail. */
  notices: string[];
}

/**
 * Asks each of them to take their old vacation, in their language and in German, to be confirmed as read. The limitation
 * runs only when the employer has asked for it and said that the days can lapse (OGH 8 ObA 23/23z). `written`: they were
 * told on paper, which is only kept on record.
 */
export async function remindOfVacation(db: DbClient, s: Session, actor: AuditActor, userIds: string[], written = false): Promise<RemindResult> {
  const ids = new Set(userIds);
  const people = (await reminderPeople(db, s)).filter((u) => ids.has(u.id));
  if (people.length !== ids.size) throw new ApiError(404, 'Eine ausgewählte Person gibt es nicht mehr oder sie gehört nicht zu deinem Team. Bitte die Seite neu laden.');
  return tellOfVacation(db, s.org, s.user.id, actor, people, { written });
}

/** The same for people somebody has chosen, or the app itself (`by` null); `wants` is asked again once nobody else can write to them. */
export async function tellOfVacation(db: DbClient, org: OrgRow, by: string | null, actor: AuditActor, people: UserRow[], { written = false, wants }: { written?: boolean; wants?: (p: OldVacation) => boolean } = {}): Promise<RemindResult> {
  const s = { org };
  const today = toISODate(new Date(), org.time_zone);
  const year = Number(today.slice(0, 4));
  const german = await loadT('de');
  return inTx(db, async (c) => {
    await lockUsers(c, people.map((u) => u.id));
    const old = new Map((await oldVacation(c, s, people)).map((p) => [p.id, p]));
    const out: RemindResult = { told: [], skipped: [], notices: [] };
    for (const u of people) {
      const p = old.get(u.id);
      if (!p || (!written && !p.reachable) || (wants && !wants(p))) {
        out.skipped.push(u.name);
        continue;
      }
      out.told.push(u.name);
      // sent twice after a lost answer: once a day is enough, but a mail that did not go out is tried again
      if (p.last && p.last.written === written && p.last.days === p.old && toISODate(new Date(p.last.at), s.org.time_zone) === today) {
        if (p.last.mail !== 'failed') continue;
        await c.query(`update zt_notice_recipients set mail = 'open' where notice_id = $1 and user_id = $2`, [p.last.id, u.id]);
        out.notices.push(p.last.id);
        continue;
      }
      const t = await loadT(isLang(u.lang) ? u.lang : 'de');
      const text = reminderText(german, year, p.old);
      const [title, body] = written ? ['Schriftlich zum Urlaubsverbrauch aufgefordert', `Offen aus ${year - 2} oder früher: ${fmtDays(p.old)}.`] : [reminderTitle(t), t === german ? text : `${reminderText(t, year, p.old)}\n\n${text}`];
      const id = randomUUID();
      // the newest says how many days it is about now; the earlier ones stay on record
      await c.query(`update zt_notices n set withdrawn_at = now() from zt_notice_recipients r where r.notice_id = n.id and r.user_id = $2 and n.org_id = $1 and n.vacation_year is not null and n.withdrawn_at is null`, [s.org.id, u.id]);
      await c.query(`insert into zt_notices (id, org_id, title, body, audience, show_until, created_by, vacation_year, vacation_days, created_at, vacation_written, withdrawn_at) values ($1,$2,$3,$4,'1 ausgewählte Person',$5,$6,$7,$8,$9,$10,case when $10 then now() end)`, [
        id, s.org.id, title, body, `${year}-12-31`, by, year, p.old, new Date().toISOString(), written,
      ]);
      await c.query(`insert into zt_notice_recipients (notice_id, user_id, mail) values ($1,$2,$3)`, [id, u.id, u.email && !written ? 'open' : null]);
      await audit(c, actor, s.org.id, 'vacation.remind', 'vacation', id, null, { user_id: u.id, year, days: p.old, written });
      if (!written) out.notices.push(id);
    }
    return out;
  });
}

export async function mailReminders(db: DbClient, s: Sender, notices: string[]): Promise<void> {
  for (const id of notices) await mailNotice(db, s, id);
}
