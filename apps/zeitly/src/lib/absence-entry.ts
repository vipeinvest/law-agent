import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { toISODate, weekStart } from '@/domain/time';
import type { Saved } from './absence-text';
import { createAbsence, type AbsencePayload } from './absences';
import type { AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { env } from './env';
import { fmtDate, fmtDays, fmtH, isHealth, mailAbsence, partOfDay } from './format';
import { mailTo } from './mail';
import type { UserRow } from './org';
import { reportAway, reportUnfilled, unfilledOf } from './replacement';
import type { AbsenceRow } from './repo';
import { managersOf } from './team';
import { timeOffAccount } from './time-off';
import { absenceLength, vacationYear } from './vacation';

/** Enters or asks for an absence and tells whoever has to know. The caller has checked that `s` may do it for `person`. */
export async function enterAbsence(db: Db, s: Session, actor: AuditActor, person: UserRow, b: AbsencePayload, first?: (c: DbClient) => Promise<void>): Promise<Saved & { absence: AbsenceRow }> {
  const byManager = person.id !== s.user.id;
  // sick leave is a notification, not a request → auto-approved; managers' own bookings are approved
  const status = byManager || b.type === 'sick' ? 'approved' : 'requested';
  const row = await createAbsence(db, s, actor, person.id, b, status, first);
  const today = toISODate(new Date(), s.org.time_zone);
  const days = await absenceLength(db, s.org, person, row);
  const account = b.type === 'vacation' ? await vacationYear(db, s.org, person, Number(b.dateFrom.slice(0, 4)), today) : null;
  const left = account && !account.unknown ? account.left : null;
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
