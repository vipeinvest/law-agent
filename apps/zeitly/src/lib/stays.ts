import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { fromStay } from '@/domain/stays';
import { monthRange } from '@/domain/time';
import type { Employment, ISODate, Stay } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { addDates } from './contract-dates';
import { fmtDate, fmtMonth, listOf } from './format';
import { leavingOf } from './leaving';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment, type UserRow } from './org';
import { forLog } from './own-details';
import { accountFrom, hadToRecord, monthKey, nextMonth, type HistoryCut } from './period';
import { assertNumberFree } from './person-number';
import { isFrozenStatus } from './repo';
import { assertRoom } from './trial';
import { keepYouthRecord } from './youth-register';

/** The earlier times of somebody with the company, each as the person they were then: whatever takes a person calculates with that contract. */
export const formerStays = (u: UserRow): UserRow[] => (u.employment?.stays ?? []).map((x) => ({ ...u, employment: fromStay(userEmployment(u), x) }));

export const returnSchema = z.object({ id: z.string().uuid(), from: isoDate });

type Return = z.infer<typeof returnSchema>;
/** What a list for the new season says about the contract. */
export interface NewTerms {
  employment?: Partial<Employment>;
  endDate?: ISODate;
  probation?: ISODate | null;
  fixedTerm?: ISODate | null;
  /** What it says about the person; empty stays as it is. */
  person?: Partial<Record<'personnel_no' | 'department_id' | 'manager_id' | 'phone' | 'lang', string | null>>;
  papers?: Array<{ id: string; name: string; until: ISODate | null }>;
}

/** Who it is and with which contract, or why they can't start again on that day yet. */
export async function assertCanReturn(c: DbClient, s: Session, b: Return, /** the number they get now */ number?: string | null): Promise<{ before: UserRow; emp: Employment }> {
  const { rows } = await c.query<UserRow & { history_cut: HistoryCut | null }>(`select * from zt_users where org_id = $1 and id = $2 and deleted_at is null`, [s.org.id, b.id]);
  const before = rows[0];
  if (!before) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (before.role === 'owner' && s.user.role !== 'owner') throw new ApiError(403, 'Inhaber-Konten können nur von Inhaber:innen geändert werden.');
  const emp = userEmployment(before, orgRules(s.org));
  const { startDate, endDate } = emp;
  if (!endDate || (startDate && endDate < startDate)) throw new ApiError(409, `Bei ${before.name} ist kein Austritt eingetragen. Bitte zuerst den letzten Arbeitstag eintragen.`);
  if (b.from <= endDate) throw new ApiError(400, `Der neue Eintritt muss nach dem Austritt am ${fmtDate(endDate)} liegen.`);
  if (b.from.slice(0, 7) === endDate.slice(0, 7)) throw new ApiError(409, `Austritt und neuer Eintritt liegen im selben Monat. Ein Monat kann nur mit einem Vertrag gerechnet werden: Bitte den Austritt löschen und die Tage dazwischen als unbezahlten Urlaub eintragen. Beginnt ein anderer Vertrag, etwa ein freier: Austritt zum Monatsletzten eintragen, neuer Eintritt am Ersten danach.`);
  const { rows: periods } = await c.query<{ year: number; month: number; status: string }>(`select year, month, status from zt_periods where org_id = $1 and user_id = $2`, [s.org.id, b.id]);
  const { rows: booked } = await c.query<{ year: number; month: number }>(`select distinct extract(year from date)::int as year, extract(month from date)::int as month from zt_time_entries where org_id = $1 and user_id = $2 and deleted_at is null and date <= $3`, [s.org.id, b.id, endDate]);
  const done = new Set(periods.filter((p) => isFrozenStatus(p.status as never)).map((p) => `${p.year}-${p.month}`));
  const starts = b.from.slice(0, 7);
  const closed = periods.filter((p) => isFrozenStatus(p.status as never) && monthKey(p.year, p.month) >= starts).sort((x, y) => x.year - y.year || x.month - y.month).map((p) => fmtMonth(p.year, p.month));
  if (closed.length) throw new ApiError(409, `${listOf(closed)} ${closed.length === 1 ? 'ist' : 'sind'} schon freigegeben. Bitte zuerst wieder öffnen, sonst fehlt dort die Arbeitszeit des neuen Vertrags.`);
  const open: string[] = [];
  const cut = before.history_cut;
  const first = [accountFrom(emp, before.created_at), ...(cut ? [monthRange(cut.year, cut.month).from] : [])].sort().at(-1)!;
  for (let [y, m] = [Number(first.slice(0, 4)), Number(first.slice(5, 7))]; monthRange(y, m).from <= endDate; [y, m] = nextMonth(y, m)) {
    const { from, to } = monthRange(y, m);
    if (!done.has(`${y}-${m}`) && (hadToRecord(emp, before, from, to) || booked.some((x) => x.year === y && x.month === m))) open.push(fmtMonth(y, m));
  }
  if (open.length) throw new ApiError(409, `Bitte zuerst ${open.length > 4 ? `die ${open.length} offenen Monate bis ${open.at(-1)}` : listOf(open)} freigeben. Danach bleibt die Zeit davor, wie sie ist.`);
  const [left] = await leavingOf(c, s.org, [before], endDate);
  if (left?.otherEnd.length) throw new ApiError(409, `${listOf(left.otherEnd.map((m) => fmtMonth(m.year, m.month)))} ${left.otherEnd.length === 1 ? 'rechnet' : 'rechnen'} noch mit einem anderen letzten Arbeitstag. Bitte mit heutigem Vertrag wieder öffnen und neu freigeben.`);
  if (!before.active || number) await assertNumberFree(c, s.org.id, number || before.personnel_no, b.id);
  return { before, emp };
}

/**
 * Somebody who left starts again. The time before is kept with its contract, so its months, its time account and its
 * vacation stay as they are; the new one begins with an account of its own and a full new contract.
 */
export async function comeBack(db: DbClient, s: Session, actor: AuditActor, b: Return, more: NewTerms = {}): Promise<void> {
  await inTx(db, async (c) => {
    await lockUsers(c, [b.id]);
    await c.query(`select id from zt_users where org_id = $1 and id = $2 for update`, [s.org.id, b.id]);
    const { before, emp } = await assertCanReturn(c, s, b, more.person?.personnel_no);
    if (!before.active && before.role !== 'payroll') await assertRoom(c, s.org, 1);
    const { stays, hourlyCost, birthDate, splitRest, ...old } = emp;
    const { earlier, ...terms } = old;
    const next = { ...terms, ...(hourlyCost !== undefined && { hourlyCost }), ...(birthDate !== undefined && { birthDate }), ...more.employment, startDate: b.from, trackingStart: b.from, endDate: more.endDate ?? null, openingBalanceMinutes: 0, stays: [...(stays ?? []), old satisfies Stay] };
    const { personnel_no, department_id, manager_id, phone, lang } = more.person ?? {};
    const saved = await c.query<UserRow>(
      `update zt_users set employment = $2, active = true, personnel_no = coalesce($3, personnel_no), department_id = coalesce($4::uuid, department_id), manager_id = coalesce($5::uuid, manager_id), phone = coalesce($6, phone), lang = coalesce($7, lang), updated_at = now() where id = $1 returning *`,
      [b.id, JSON.stringify(next), ...[personnel_no, department_id, manager_id, phone, lang].map((x) => x || null)],
    );
    for (const q of more.papers ?? []) {
      await c.query(`insert into zt_user_qualifications (org_id, user_id, qualification_id, valid_until) values ($1,$2,$3,$4) on conflict (user_id, qualification_id) do update set valid_until = excluded.valid_until`, [s.org.id, b.id, q.id, q.until]);
      await audit(c, actor, s.org.id, 'qualification.set', 'qualification', q.id, null, { user_id: b.id, qualification: q.name, valid_until: q.until });
    }
    // trial period and term belonged to the contract that is over, and so did what opened months keep of it
    await c.query(`update zt_contract_dates set done_at = now() where user_id = $1 and kind in ('probation','fixed_term') and done_at is null`, [b.id]);
    await c.query(`update zt_periods set terms = null where user_id = $1 and make_date(year, month, 1) >= $2::date`, [b.id, `${b.from.slice(0, 7)}-01`]);
    await addDates(c, s.org, actor, saved.rows[0], (['probation', 'fixed_term'] as const).flatMap((kind) => ((due) => (due ? [{ kind, due }] : []))(kind === 'probation' ? more.probation : more.fixedTerm)));
    await keepYouthRecord(c, s.org, before, saved.rows[0]);
    await audit(c, actor, s.org.id, 'user.return', 'user', b.id, forLog(before), forLog(saved.rows[0]));
  });
}
