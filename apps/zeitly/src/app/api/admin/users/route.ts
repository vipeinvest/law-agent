import { z } from 'zod';
import { getDb, type Db, type DbClient } from '@/db/client';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { LANGS } from '@/i18n/core';
import { ApiError, fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { addDates, dropDatesOf, keepsDatesOf, moveProbation, newDateSchema } from '@/lib/contract-dates';
import { assertDepartment, withDepartment } from '@/lib/departments';
import { contractVersion, userEmployment, type UserRow } from '@/lib/org';
import { sameContract } from '@/domain/contract';
import { toISODate } from '@/domain/time';
import { adultOn, isYouth } from '@/domain/youth';
import { assertDayHours, employmentSchema } from '@/lib/employment-schema';
import { fmtDate, fmtMonth } from '@/lib/format';
import { forLog } from '@/lib/own-details';
import { PHONE_HINT, readPhone } from '@/domain/phone';
import { moveAccount } from '@/domain/stays';
import { getTimer, getUser } from '@/lib/repo';
import { endLogins } from '@/lib/access';
import { cancelOnboarding } from '@/lib/repo-v2';
import { assertRoom, trialOf, trialOver } from '@/lib/trial';
import { inTx, lockUsers } from '@/lib/locks';
import { assertNumberFree } from '@/lib/person-number';
import { removePeople } from '@/lib/remove-person';
import { settleSwaps } from '@/lib/swap-end';
import { isPastList, keepYouthRecord } from '@/lib/youth-register';

export const dynamic = 'force-dynamic';

/** Without an account the hours of open months would count for nothing, so they have to be approved first. */
async function assertRecordsClosed(db: DbClient, orgId: string, userId: string): Promise<void> {
  if (await getTimer(db, userId)) throw new ApiError(409, 'Zeiterfassung nicht ausgeschaltet: Es läuft noch eine Uhr. Bitte zuerst ausstempeln.');
  const { rows } = await db.query<{ year: number; month: number }>(
    `select distinct extract(year from e.date)::int as year, extract(month from e.date)::int as month from zt_time_entries e
     where e.org_id = $1 and e.user_id = $2 and e.deleted_at is null
       and not exists (select 1 from zt_periods p where p.org_id = $1 and p.user_id = $2 and p.year = extract(year from e.date) and p.month = extract(month from e.date) and p.status in ('approved','exported'))
     order by 1, 2`,
    [orgId, userId],
  );
  if (!rows.length) return;
  const list = rows.slice(0, 3).map((r) => fmtMonth(r.year, r.month)).join(', ') + (rows.length > 3 ? ` und ${rows.length - 3} weitere` : '');
  throw new ApiError(409, `Zeiterfassung nicht ausgeschaltet: Es gibt Buchungen in Monaten, die noch nicht freigegeben sind (${list}). Bitte zuerst freigeben oder die Buchungen löschen.`);
}

async function assertManager(db: Db, orgId: string, managerId: string | null | undefined, userId?: string): Promise<void> {
  if (managerId && managerId === userId) throw new ApiError(400, 'Niemand kann die eigene Führungskraft sein.');
  if (managerId && !(await getUser(db, orgId, managerId))) throw new ApiError(400, 'Führungskraft nicht gefunden.');
}

/** The date of birth is kept for the limits under 18 and the list of young people, so that of an adult is not taken in. One already there stays or is corrected: earlier months and the two years after the list need it. */
function ageOnRecord({ birthDate, startDate }: { birthDate?: string | null; startDate?: string | null }, timeZone: string, before?: string | null): string | null {
  if (!birthDate) return null;
  const today = toISODate(new Date(), timeZone);
  if (birthDate === before || isYouth({ birthDate }, today)) return birthDate;
  if (!isPastList(birthDate, today) && (before || (startDate && startDate < adultOn(birthDate)))) return birthDate;
  if (before) throw new ApiError(400, 'Mit diesem Geburtsdatum wäre die Person 20 Jahre alt oder älter. Bitte prüfen. War sie nie unter 18 im Betrieb, leere das Feld.');
  return null;
}

/** What was typed, tidied up; empty takes the number out. */
function phoneOf(text: string | null | undefined): string | null {
  if (!text?.trim()) return null;
  const phone = readPhone(text);
  if (!phone) throw new ApiError(400, PHONE_HINT);
  return phone;
}

const personSchema = z.object({
  /** Null for people who only clock at the shared tablet: no login, no mails. */
  email: z.string().trim().toLowerCase().email().max(200).nullable(),
  name: z.string().min(1).max(120),
  role: z.enum(['owner', 'admin', 'manager', 'payroll', 'employee']),
  personnelNo: z.string().max(40).nullable().optional(),
  phone: z.string().max(100).nullable().optional(),
  managerId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  lang: z.enum(LANGS).nullable().optional(),
  employment: employmentSchema,
  /** Only for somebody new: until when the trial period or the contract lasts. */
  dates: z.array(newDateSchema).max(2).optional(),
  sendInvite: z.boolean().default(true),
  sendOnboarding: z.boolean().default(true),
});
async function assertFree(db: DbClient, orgId: string, email: string | null, except?: string): Promise<void> {
  const { rows } = await db.query<{ name: string }>(`select name from zt_users where org_id = $1 and email = $2 and id is distinct from $3`, [orgId, email, except ?? null]);
  if (rows[0]) throw new ApiError(409, `Diese E-Mail-Adresse ist bereits angelegt (${rows[0].name}).`);
}
function assertReachable(role: string, email: string | null): void {
  if (!email && role !== 'employee') throw new ApiError(400, 'Für diese Rolle ist eine E-Mail-Adresse nötig, ohne sie ist keine Anmeldung möglich.');
}

export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, personSchema);
  if (b.role === 'owner' && s.user.role !== 'owner') throw new ApiError(403, 'Nur Inhaber:innen können weitere Inhaber:innen anlegen.');
  assertDayHours(b.employment);
  const db = await getDb();
  const email = b.email;
  assertReachable(b.role, email);
  await assertFree(db, s.org.id, email);
  await assertManager(db, s.org.id, b.managerId);
  await assertDepartment(db, s.org.id, b.departmentId);
  // the hire date may lie years back; the account starts now unless the admin says otherwise
  if (b.employment.trackingStart === undefined) b.employment.trackingStart = toISODate(new Date(), s.org.time_zone);
  b.employment.birthDate = ageOnRecord(b.employment, s.org.time_zone);
  const { rows } = await withDepartment(() => inTx(db, async (c) => {
    await assertRoom(c, s.org, b.role === 'payroll' ? 0 : 1);
    await assertNumberFree(c, s.org.id, b.personnelNo, null);
    const added = await c.query<UserRow>(
      `insert into zt_users (org_id, email, name, role, personnel_no, manager_id, employment, department_id, lang, phone) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [s.org.id, email, b.name.trim(), b.role, b.personnelNo?.trim() || null, b.managerId ?? null, JSON.stringify(b.employment), b.departmentId ?? null, b.lang ?? null, phoneOf(b.phone)],
    );
    if (b.dates && b.role !== 'payroll') await addDates(c, s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, added.rows[0], b.dates);
    return added;
  }));
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'user.create', 'user', rows[0].id, null, forLog({ ...rows[0], employment: b.employment }));
  if (email && b.sendOnboarding && b.role !== 'payroll' && !s.org.trial_ends_at) {
    const { sendOnboardingInvite } = await import('@/lib/onboarding');
    const r = await sendOnboardingInvite(db, s.org, rows[0], { id: s.user.id, email: s.user.email, ip: clientIp() });
    return json({ user: rows[0], onboardingLink: r.link }, { status: 201 });
  }
  if (email && b.sendInvite) {
    const { inviteUntold } = await import('@/lib/invite');
    await inviteUntold(db, s.org, s.user.name, [rows[0].id]);
  }
  return json({ user: rows[0] }, { status: 201 });
});

const contractChanged = () => new ApiError(409, 'Der Vertrag wurde inzwischen an anderer Stelle geändert. Bitte die Seite neu laden und die Änderung noch einmal eintragen.');
const patchSchema = personSchema.partial().extend({ id: z.string().uuid(), active: z.boolean().optional(), /** Only this one figure; the contract stays as it is. */ hourlyCost: employmentSchema.shape.hourlyCost, /** The contract that the form was opened with. */ version: z.string().max(100).optional() });

export const PATCH = handler(async (req) => {
  const s = await apiSession('admin', { afterTrial: 'open' });
  if (!s) return unauthorized();
  let b = await parseBody(req, patchSchema);
  if (trialOf(s.org)?.over) {
    // whoever leaves can lose access at any time; nothing else is changed then
    if (b.active !== false) throw trialOver();
    b = { id: b.id, active: false };
  }
  const db = await getDb();
  const { rows: beforeRows } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = $2 and deleted_at is null`, [s.org.id, b.id]);
  const before = beforeRows[0];
  if (!before) return fail(404, 'Mitarbeiter nicht gefunden.');
  if ((before.role === 'owner' || b.role === 'owner') && s.user.role !== 'owner') throw new ApiError(403, 'Inhaber-Konten können nur von Inhaber:innen geändert werden.');
  if (b.email !== undefined || b.role) assertReachable(b.role ?? before.role, b.email === undefined ? before.email : b.email);
  if (b.email && b.email !== before.email) await assertFree(db, s.org.id, b.email, b.id);
  if (b.id === s.user.id && b.active === false) throw new ApiError(400, 'Du kannst dich nicht selbst deaktivieren.');
  if (b.managerId !== undefined && b.managerId !== before.manager_id) await assertManager(db, s.org.id, b.managerId, b.id);
  await assertDepartment(db, s.org.id, b.departmentId);
  if (b.employment?.recordsTime === false && before.employment?.recordsTime !== false) await assertRecordsClosed(db, s.org.id, b.id);
  // an old tab must not undo a change made since
  if (b.employment && b.version !== undefined && b.version !== contractVersion(before)) throw contractChanged();
  if (b.employment) assertDayHours(b.employment, before.employment as z.infer<typeof employmentSchema> | null);
  // a form that knows nothing of earlier contracts does not remove them
  if (b.employment && !b.employment.earlier && before.employment?.earlier) b.employment.earlier = before.employment.earlier as z.infer<typeof employmentSchema>['earlier'];
  // the end of an employment is a day with a final pay: months before must not lose their overtime
  if (b.employment && !!b.employment.freelance !== !!before.employment?.freelance && b.employment.earlier?.length && (b.employment.earlier.length > (before.employment?.earlier?.length ?? 0) || !sameContract(b.employment, userEmployment(before))))
    throw new ApiError(400, `Ein ${b.employment.freelance ? 'freier Vertrag' : 'Dienstverhältnis'} beginnt neu: Trag bitte den Austritt zum Monatsletzten ein und die Person ab dem Ersten danach wieder ein. Dann bleibt alles davor, wie es war.`);
  const stays = before.employment?.stays;
  const left = stays?.at(-1)?.endDate;
  if (b.employment && left) {
    if ((b.employment.startDate ?? '').slice(0, 7) <= left.slice(0, 7)) throw new ApiError(400, `Bis ${fmtDate(left)} lief die frühere Beschäftigung. Der neue Eintritt muss in einem späteren Monat liegen.`);
    moveAccount(before.employment, b.employment);
  }
  if (b.employment) b.employment.birthDate = ageOnRecord({ ...b.employment, birthDate: b.employment.birthDate === undefined ? before.employment?.birthDate : b.employment.birthDate }, s.org.time_zone, before.employment?.birthDate);
  const sets: string[] = [];
  const params: unknown[] = [s.org.id, b.id];
  const add = (col: string, val: unknown) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };
  if (b.email !== undefined) add('email', b.email);
  // nobody has signed in with the new address yet: its owner sees this company as new
  if (b.email !== undefined && b.email !== before.email) sets.push('last_login_at = null');
  if (b.name) add('name', b.name.trim());
  if (b.role) add('role', b.role);
  if (b.personnelNo !== undefined) add('personnel_no', b.personnelNo?.trim() || null);
  if (b.phone !== undefined) add('phone', phoneOf(b.phone));
  if (b.managerId !== undefined) add('manager_id', b.managerId);
  if (b.departmentId !== undefined) add('department_id', b.departmentId);
  if (b.lang !== undefined) add('lang', b.lang);
  if (b.employment) add('employment', JSON.stringify(stays ? { ...b.employment, stays } : b.employment));
  else if (b.hourlyCost !== undefined) {
    params.push(b.hourlyCost);
    sets.push(`employment = coalesce(employment, '{}'::jsonb) || jsonb_build_object('hourlyCost', $${params.length}::numeric)`);
  }
  if (b.active !== undefined) add('active', b.active);
  if (!sets.length) return json({ user: before });
  sets.push('updated_at = now()');
  const { rows } = await withDepartment(() => inTx(db, async (c) => {
    if (b.employment) {
      await lockUsers(c, [b.id]);
      const { rows: now } = await c.query<Pick<UserRow, 'employment'>>(`select employment from zt_users where id = $1 for update`, [b.id]);
      if (contractVersion(now[0]) !== contractVersion(before)) throw contractChanged();
    }
    const back = !!b.active && !before.active;
    const counts = (role: string, active: boolean) => active && role !== 'payroll';
    if (counts(b.role ?? before.role, b.active ?? before.active) && !counts(before.role, before.active)) await assertRoom(c, s.org, 1);
    const no = b.personnelNo === undefined ? before.personnel_no : b.personnelNo?.trim();
    if ((b.active ?? before.active) && (back || no !== before.personnel_no)) await assertNumberFree(c, s.org.id, no, b.id);
    const saved = await c.query<UserRow>(`update zt_users set ${sets.join(', ')} where org_id = $1 and id = $2 returning *`, params);
    await keepYouthRecord(c, s.org, before, saved.rows[0]);
    const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
    if (saved.rows[0].role === 'payroll' && before.role !== 'payroll') await dropDatesOf(c, s.org, actor, b.id);
    // nobody takes their own trial period out of sight by changing their first day
    else if (keepsDatesOf(s.user, b.id) && before.employment?.startDate !== saved.rows[0].employment?.startDate) await moveProbation(c, s.org, actor, b.id, saved.rows[0].employment?.startDate);
    return saved;
  }));
  if (before.email && !rows[0].email) await endLogins(db, b.id);
  if (b.active === false) {
    await endLogins(db, b.id);
    await cancelOnboarding(db, s.org.id, b.id);
  }
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'user.update', 'user', b.id, forLog(before), forLog(rows[0]));
  await settleSwaps(db, s.org);
  return json({ user: rows[0], version: contractVersion(rows[0]) });
});

/** Takes back accounts that were created by mistake; whoever has records is named and stays. */
export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { ids } = await parseBody(req, z.object({ ids: z.array(z.string().uuid()).min(1).max(400) }));
  return json(await removePeople(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, ids));
});
