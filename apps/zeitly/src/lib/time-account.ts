import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { contractIn } from '@/domain/stays';
import { type AccountBooking } from '@/domain/settlement';
import { monthRange, toISODate } from '@/domain/time';
import { balanceToDate } from '@/domain/workday';
import { accountEntries, type OfMonth } from './account-entries';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, isAdmin, type Session } from './auth';
import { fmtDate, fmtH, fmtMonth } from './format';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment, type UserRow } from './org';
import { accountFrom, balanceAtStart, evaluateUserMonth, laterClosed, monthKey, nextMonth } from './period';
import { getPeriod, isFrozenStatus } from './repo';
import { assertCanManage } from './team';

const month = { userId: z.string().uuid(), year: z.number().int().min(2020).max(2100), month: z.number().int().min(1).max(12) };
const minutes = z.number().int().min(0).max(60_000);
export const decisionSchema = z.object({ action: z.literal('decide'), ...month, mode: z.enum(['rule', 'pay', 'time', 'split']), pay50: minutes.default(0), pay100: minutes.default(0), payExtra: minutes.default(0) });
export const bookingSchema = z
  .object({ action: z.literal('book'), ...month, kind: z.enum(['correction', 'payout', 'payout50']), minutes: z.number().int().min(-60_000).max(60_000).refine((n) => n !== 0), reason: z.string().trim().max(200).default(''), request: z.string().uuid().optional() })
  .refine((b) => b.kind !== 'correction' || !!b.reason, 'Eine Korrektur braucht einen Grund.')
  .refine((b) => b.kind === 'correction' || b.minutes > 0, 'Bitte angeben, wie viele Stunden ausbezahlt werden.');

const closed = (y: number, m: number) => new ApiError(409, `${fmtMonth(y, m)} ist schon freigegeben. Bitte im nächsten offenen Monat eintragen oder den Monat wieder öffnen.`);

/** Credit that is there for certain: as of today without time off that is granted already, and no more than a past month ended with. */
async function creditOf(c: DbClient, s: Session, user: UserRow, year: number, month: number): Promise<number> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const { summary, period } = await evaluateUserMonth(c, s.org, user, y, m);
  const timeOff = summary.days.reduce((n, d) => n + (d.date >= today ? d.timeCompMinutes : 0), 0);
  // an approved month does not know what an earlier one that was opened again brings; the start of the next one does
  const now = period && isFrozenStatus(period.status) ? await balanceAtStart(c, s.org, user, ...nextMonth(y, m)) : balanceToDate(summary, today) + (summary.settlement?.balance ?? 0) - timeOff;
  if (monthRange(year, month).to >= today) return now;
  return Math.min(now, (await evaluateUserMonth(c, s.org, user, year, month)).summary.balanceEndMinutes);
}

/** Whether the overtime of a month is paid or kept, instead of what the rule says. Nobody but admins decides about their own. */
export async function decideOvertime(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof decisionSchema>): Promise<void> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const user = await assertCanManage(db, s, b.userId);
  if (user.id === s.user.id && !isAdmin(s.user)) throw new ApiError(403, 'Über die eigenen Überstunden entscheidet jemand anderer.');
  await inTx(db, async (c) => {
    await lockUsers(c, [user.id]);
    const period = await getPeriod(c, s.org.id, user.id, b.year, b.month);
    if (period && isFrozenStatus(period.status)) throw closed(b.year, b.month);
    const { summary } = await evaluateUserMonth(c, s.org, user, b.year, b.month, { balances: false });
    if (!summary.settlement) throw new ApiError(409, `Für ${fmtMonth(b.year, b.month)} ist die monatliche Abrechnung der Überstunden nicht eingeschaltet.`);
    if (b.mode === 'split' && (b.pay50 > summary.overtime50Minutes || b.pay100 > summary.overtime100Minutes || b.payExtra > summary.mehrarbeitMinutes)) throw new ApiError(400, 'So viele Stunden sind in diesem Monat nicht angefallen. Bitte die Seite neu laden.');
    const { decision: before } = await accountEntries(c, s.org.id, user.id, b.year, b.month);
    const spent = !!(await c.query(`select 1 from zt_account_bookings where user_id = $1 and kind <> 'correction' and (year, month) >= ($2::int, $3::int) limit 1`, [user.id, b.year, b.month])).rows.length;
    const credit = spent ? await creditOf(c, s, user, b.year, b.month) : 0;
    const [pay50, pay100, payExtra] = b.mode === 'split' ? [b.pay50, b.pay100, b.payExtra] : [0, 0, 0];
    if (b.mode === 'rule') await c.query(`delete from zt_overtime_decisions where user_id = $1 and year = $2 and month = $3`, [user.id, b.year, b.month]);
    else
      await c.query(
        `insert into zt_overtime_decisions (org_id, user_id, year, month, mode, pay50, pay100, pay_extra, decided_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         on conflict (user_id, year, month) do update set mode = excluded.mode, pay50 = excluded.pay50, pay100 = excluded.pay100, pay_extra = excluded.pay_extra, decided_by = excluded.decided_by, created_at = now()`,
        [s.org.id, user.id, b.year, b.month, b.mode, pay50, pay100, payExtra, s.user.id],
      );
    const left = spent ? await creditOf(c, s, user, b.year, b.month) : 0;
    if (left < 0 && left < credit) throw new ApiError(409, 'Von diesen Stunden wurde schon Guthaben ausbezahlt. So würden sie doppelt bezahlt. Bitte zuerst die Auszahlung am Zeitkonto entfernen.');
    await audit(c, actor, s.org.id, 'overtime.decide', 'user', user.id, before, { user_id: user.id, year: b.year, month: b.month, mode: b.mode, pay50, pay100, payExtra });
  });
}

/** A month left open before a closed one goes on counting with what the later approval assumed, whatever is booked now. */
const countsLater = async (c: DbClient, s: Session, userId: string, year: number, month: number, status?: string) => status !== 'submitted' && status !== 'reopened' && laterClosed(c, s.org.id, userId, year, month);

/** A correction of the time account, or credit that payroll pays out. */
export async function bookAccount(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof bookingSchema>): Promise<void> {
  if (!isAdmin(s.user)) throw new ApiError(403, 'Keine Berechtigung.');
  const user = await assertCanManage(db, s, b.userId);
  const emp = contractIn(userEmployment(user, orgRules(s.org)), monthKey(b.year, b.month));
  if (emp.recordsTime === false || accountFrom(emp, user.created_at) > monthRange(b.year, b.month).to) throw new ApiError(400, `Im ${fmtMonth(b.year, b.month)} gibt es für ${user.name} noch kein Zeitkonto.`);
  // payroll hears of nothing after the last month
  if (emp.endDate && emp.endDate < monthRange(b.year, b.month).from) throw new ApiError(409, `${user.name} ist am ${fmtDate(emp.endDate)} ausgetreten. Bitte den ${fmtMonth(Number(emp.endDate.slice(0, 4)), Number(emp.endDate.slice(5, 7)))} wieder öffnen und dort eintragen.`);
  if (b.kind !== 'correction' && monthRange(b.year, b.month).from > toISODate(new Date(), s.org.time_zone)) throw new ApiError(409, `${fmtMonth(b.year, b.month)} hat noch nicht begonnen. Bitte dann eintragen.`);
  await inTx(db, async (c) => {
    await lockUsers(c, [user.id]);
    if (b.request && (await c.query(`select 1 from zt_account_bookings where user_id = $1 and request = $2`, [user.id, b.request])).rows.length) return;
    const period = await getPeriod(c, s.org.id, user.id, b.year, b.month);
    if (period && isFrozenStatus(period.status)) throw closed(b.year, b.month);
    if (await countsLater(c, s, user.id, b.year, b.month, period?.status)) throw new ApiError(409, `Nach ${fmtMonth(b.year, b.month)} ist schon ein Monat freigegeben. Bitte im nächsten offenen Monat eintragen.`);
    if (b.kind !== 'correction') {
      const { summary } = await evaluateUserMonth(c, s.org, user, b.year, b.month);
      if (!summary.settlement) throw new ApiError(409, 'Guthaben auszahlen geht nur, wenn Überstunden monatlich abgerechnet werden (Einstellungen). Sonst hat die Lohnverrechnung die Stunden schon bekommen.');
      const most = await creditOf(c, s, user, b.year, b.month);
      if (b.minutes > most) throw new ApiError(409, most > 0 ? `Am Zeitkonto sind nur ${fmtH(most)} Guthaben, die sich auszahlen lassen.` : 'Am Zeitkonto ist kein Guthaben, das sich auszahlen lässt.');
    }
    const amount = b.kind === 'correction' ? b.minutes : -b.minutes;
    const { rows } = await c.query<{ id: string }>(`insert into zt_account_bookings (org_id, user_id, year, month, kind, minutes, reason, created_by, request) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [s.org.id, user.id, b.year, b.month, b.kind, amount, b.reason, s.user.id, b.request ?? null]);
    await audit(c, actor, s.org.id, 'account.book', 'time_account', rows[0].id, null, { user_id: user.id, year: b.year, month: b.month, kind: b.kind, minutes: amount, note: b.reason || null });
  });
}

export async function removeBooking(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  const find = async (c: DbClient) => (await c.query<OfMonth<AccountBooking>>(`select id, user_id, year, month, kind, minutes, reason from zt_account_bookings where org_id = $1 and id = $2`, [s.org.id, id])).rows[0];
  const found = await find(db);
  if (!isAdmin(s.user) || !found) throw new ApiError(404, 'Eintrag nicht gefunden.');
  await inTx(db, async (c) => {
    await lockUsers(c, [found.user_id]);
    const b = await find(c);
    if (!b) throw new ApiError(404, 'Eintrag nicht gefunden.');
    const period = await getPeriod(c, s.org.id, b.user_id, b.year, b.month);
    if (period && isFrozenStatus(period.status)) throw new ApiError(409, `${fmtMonth(b.year, b.month)} ist schon freigegeben. Bitte im nächsten offenen Monat mit einer Korrektur ausgleichen.`);
    if (await countsLater(c, s, b.user_id, b.year, b.month, period?.status)) throw new ApiError(409, `Nach ${fmtMonth(b.year, b.month)} ist schon ein Monat freigegeben. Bitte im nächsten offenen Monat mit einer Korrektur ausgleichen.`);
    await c.query(`delete from zt_account_bookings where id = $1`, [b.id]);
    await audit(c, actor, s.org.id, 'account.unbook', 'time_account', b.id, { user_id: b.user_id, year: b.year, month: b.month, kind: b.kind, minutes: b.minutes, note: b.reason || null }, null);
  });
}
