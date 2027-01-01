import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { toISODate, weekStart } from '@/domain/time';
import type { Saved } from './absence-text';
import { createAbsence, createSeries, type AbsencePayload } from './absences';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { env } from './env';
import { fmtDate, fmtDays, fmtH, isHealth, mailAbsence, partOfDay } from './format';
import { mailTo } from './mail';
import type { OrgRow, UserRow } from './org';
import { reportAway, reportUnfilled, unfilledOf } from './replacement';
import type { AbsenceRow } from './repo';
import { managersOf } from './team';
import { timeOffAccount } from './time-off';
import { absenceLength, assertNoOverlap, vacationYear } from './vacation';

/** Enters or asks for an absence and tells whoever has to know. The caller has checked that `s` may do it for `person`. */
export async function enterAbsence(db: Db, s: Session, actor: AuditActor, person: UserRow, b: AbsencePayload, first?: (c: DbClient) => Promise<void>): Promise<Saved & { absence: AbsenceRow }> {
  const byManager = person.id !== s.user.id;
  // sick leave is a notification, not a request → auto-approved; managers' own bookings are approved
  const status = byManager || b.type === 'sick' ? 'approved' : 'requested';
  const row = await createAbsence(db, s, actor, person.id, b, status, first);
  const today = toISODate(new Date(), s.org.time_zone);
  const days = await absenceLength(db, s.org, person, row);
  const left = b.type === 'vacation' ? await vacationLeft(db, s.org, person, b.dateFrom) : null;
  const time = b.type === 'time_comp' ? ((await timeOffAccount(db, s.org, person, today))?.left ?? null) : null;
  const saved = { absence: row, days, left, time };
  if (byManager) {
    const open = row.half_day ? [] : await unfilledOf(db, s.org, person.id, b.dateFrom, b.dateTo);
    return open.length ? { ...saved, replace: { count: open.length, monday: weekStart(open[0].date), shift: open[0].id } } : saved;
  }
  const managers = await managersOf(db, person);
  // whoever runs the company alone has nobody to call
  const nobody = !managers.length && hasRole(s.user, 'admin');
  if (status === 'approved') {
    // sick leave: the manager hears of it, with the shifts that nobody covers now
    const { count, told } = row.half_day ? { count: 0, told: false } : await reportUnfilled(db, s, b.dateFrom, b.dateTo);
    return { ...saved, ...(count ? { unfilled: count } : {}), ...(nobody ? {} : { told: count ? told : await reportAway(db, s, row) }) };
  }
  const text = `${s.user.name} beantragt ${mailAbsence(b.type)} von ${fmtDate(b.dateFrom)} bis ${fmtDate(b.dateTo)}${partOfDay(row) || ` (${fmtDays(days)})`}.${time === null ? '' : `\nAm Zeitkonto ${time < 0 ? `fehlen danach ${fmtH(-time)}` : `bleiben danach ${fmtH(time)}`}.`}${days ? '' : '\nDiese Tage sind laut Vertrag, Dienstplan oder Feiertag ohnehin frei.'}${b.note && !isHealth(b.type) ? `\nNotiz: ${b.note}` : ''}\n\nFreigeben: ${env.appUrl}/admin/freigaben`;
  let told = false;
  for (const m of managers) told = (await mailTo(s.org, m.email, `Antrag: ${mailAbsence(b.type)} ${s.user.name}`, 'Neuer Abwesenheitsantrag', text, 'absence_request')) || told;
  return { ...saved, ...(nobody ? {} : { told }) };
}

/** The same days off every week, entered by whoever leads the person. */
export async function enterSeries(db: Db, s: Session, actor: AuditActor, person: UserRow, b: AbsencePayload, weekdays: number[]): Promise<Saved> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Jede Woche wiederholen kann nur deine Führungskraft eintragen.');
  if (person.id === s.user.id && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Eigene Abwesenheiten bitte einzeln beantragen.');
  const { rows, days, skipped } = await createSeries(db, s, actor, person, b, weekdays);
  const left = b.type === 'vacation' ? await vacationLeft(db, s.org, person, b.dateFrom) : null;
  const dates = new Set(rows.map((r) => r.date_from));
  const open = (await unfilledOf(db, s.org, person.id, rows[0].date_from, rows.at(-1)!.date_from)).filter((x) => dates.has(x.date));
  return { absence: rows[0], days, left, skipped, ...(open.length ? { replace: { count: open.length, monday: weekStart(open[0].date), shift: open[0].id } } : {}) };
}

/** Null when nobody has entered what was open. */
async function vacationLeft(db: DbClient, org: OrgRow, person: UserRow, date: string): Promise<number | null> {
  const account = await vacationYear(db, org, person, Number(date.slice(0, 4)), toISODate(new Date(), org.time_zone));
  return account.unknown ? null : account.left;
}

/** The days an absence would take, and the vacation left after it in the year it begins; or why it would be refused. */
export async function previewAbsence(db: DbClient, org: OrgRow, person: UserRow, b: AbsencePayload, mayRemove: boolean): Promise<{ days: number; left: number | null; problem?: string }> {
  const row = { user_id: person.id, date_from: b.dateFrom, date_to: b.dateTo, type: b.type, half_day: b.halfDay, minutes: null, note: null, status: 'approved' } as AbsenceRow;
  const days = await absenceLength(db, org, person, row);
  try {
    await assertNoOverlap(db, org, { ...b, userId: person.id }, mayRemove);
  } catch (e) {
    if (e instanceof ApiError) return { days, left: null, problem: e.message };
    throw e;
  }
  if (b.type !== 'vacation') return { days, left: null };
  const account = await vacationYear(db, org, person, Number(b.dateFrom.slice(0, 4)), toISODate(new Date(), org.time_zone));
  if (account.unknown) return { days, left: null };
  // what the account starts with has the days before it in it already
  const [from, to] = [[b.dateFrom, account.start?.date ?? ''].sort()[1], [b.dateTo, `${b.dateFrom.slice(0, 4)}-12-31`].sort()[0]];
  const counted = from > to ? 0 : from === b.dateFrom && to === b.dateTo ? days : await absenceLength(db, org, person, { ...row, date_from: from, date_to: to });
  return { days, left: Math.round((account.left - counted) * 100) / 100 };
}
