import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { addDays, addYears, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { adultOn } from '@/domain/youth';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { inTx, lockUsers } from './locks';
import type { OrgRow, UserRow } from './org';
import { listUsers } from './repo';

/** The list every company with people under 18 has to keep (§ 26 KJBG). What was on it is kept for two more years. */
const KEEP_YEARS = 2;

// characters nobody sees must not pass for an entry
const line = (max: number) => z.string().trim().max(max).transform((v) => (/[\p{L}\p{N}]/u.test(v.replace(/\p{Default_Ignorable_Code_Point}/gu, '')) ? v.replace(/\s+/g, ' ') : ''));
/** Only the fields somebody changed are sent, so that an old page does not undo the others. */
const details = z.object({ residence: line(200), job: line(120), guardians: line(200), guardiansResidence: line(200) });
export const youthSchema = details.partial().extend({ userId: z.string().uuid(), /** what the page showed in these fields */ was: z.record(z.string()).optional() });
export type YouthDetails = z.output<typeof details>;
const NO_DETAILS: YouthDetails = { residence: '', job: '', guardians: '', guardiansResidence: '' };

export const DETAIL_LABELS: Record<keyof YouthDetails, string> = {
  residence: 'Wohnort',
  job: 'Art der Beschäftigung',
  guardians: 'Gesetzliche Vertretung',
  guardiansResidence: 'Wohnort der gesetzlichen Vertretung',
};

/** Missing days that are entered with the contract, not on the page of the list. */
export const IN_RECORD = ['Tag des Eintritts', 'Letzter Tag im Betrieb'];

export interface YouthEntry extends YouthDetails {
  id: string;
  name: string;
  birthDate: ISODate;
  startDate: ISODate | null;
  /** Has not started yet: the details can be entered, the list itself does not name them before the first day. */
  upcoming: boolean;
  /** Was on the list until lately: 18 by now, or gone. */
  former: boolean;
  /** The first day somebody was off the list; null while on it, or when nobody entered the last day of work. */
  offSince: ISODate | null;
  /** Approved vacation that began before the 18th birthday. */
  vacation: Array<{ from: ISODate; to: ISODate; half: boolean }>;
  /** What the law asks for and nobody has entered. */
  missing: string[];
  /** From the questionnaire the person filled in, for fields that are still empty here. */
  suggested: Partial<YouthDetails>;
}

/** Two years after the 18th birthday nothing of the list is needed any more. */
export const isPastList = (birthDate: ISODate, today: ISODate): boolean => addYears(adultOn(birthDate), KEEP_YEARS) <= today;

/** A time on the list, `until` being the first day off it. */
interface Stay {
  from: ISODate | null;
  until: ISODate;
  /** Somebody without access and without a last day: nobody knows when it ended. */
  endMissing: boolean;
}
type Person = Pick<UserRow, 'employment' | 'created_at' | 'active'>;
interface Kept {
  former_from: ISODate | null;
  former_until: ISODate | null;
}

const earlier = (a: ISODate, b: ISODate) => (a < b ? a : b);

/** The time on the list as the contract has it now. */
function contractStay(u: Person, today: ISODate, timeZone: string): Stay | null {
  const { birthDate, startDate = null, endDate } = u.employment ?? {};
  if (!birthDate) return null;
  const grownUp = adultOn(birthDate);
  if ((startDate ?? toISODate(new Date(u.created_at), timeZone)) >= grownUp) return null;
  // a last day before the first one is left over from an earlier time in the company
  const last = endDate && endDate >= (startDate ?? '') ? endDate : null;
  if (!u.active && !last && startDate && (endDate || startDate > today)) return null; // never started
  return { from: startDate, until: last ? earlier(addDays(last, 1), grownUp) : grownUp, endMissing: !u.active && !last };
}

/** The time on the list that counts today. One noted when the contract was changed counts if the contract starts after it. */
function stayOf(u: Person, kept: Kept | undefined, today: ISODate, timeZone: string): Stay | null {
  const now = contractStay(u, today, timeZone);
  const { birthDate, startDate } = u.employment ?? {};
  if (!birthDate || !startDate || !kept?.former_until || startDate < kept.former_until) return now;
  const grownUp = adultOn(birthDate);
  if ((kept.former_from ?? '') >= grownUp) return now;
  const before: Stay = { from: kept.former_from, until: earlier(kept.former_until, grownUp), endMissing: false };
  if (!now) return before;
  return startDate > today && addYears(before.until, KEEP_YEARS) > today ? before : now;
}

/** Everybody on the list, and whoever was on it in the last two years; those on it first, by name. */
export async function youthRegister(db: DbClient, org: OrgRow, department?: string | null): Promise<YouthEntry[]> {
  const today = toISODate(new Date(), org.time_zone);
  const { rows: details } = await db.query<Kept & { user_id: string; residence: string; job: string; guardians: string; guardians_residence: string }>(
    `select user_id, residence, job, guardians, guardians_residence, former_from, former_until from zt_youth_records where org_id = $1`,
    [org.id],
  );
  const people = (await listUsers(db, org.id, { includeInactive: true })).flatMap((u) => {
    const stay = stayOf(u, details.find((d) => d.user_id === u.id), today, org.time_zone);
    return stay && addYears(stay.until, KEEP_YEARS) > today && (!department || u.department_id === department) ? [{ u, ...stay }] : [];
  });
  if (!people.length) return [];
  const ids = people.map((p) => p.u.id);
  const { rows: vacation } = await db.query<{ user_id: string; date_from: string; date_to: string; half_day: boolean }>(
    `select user_id, date_from, date_to, half_day from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and type = 'vacation' and status = 'approved' and deleted_at is null order by date_from`,
    [org.id, ids],
  );
  const { rows: profiles } = await db.query<{ user_id: string; street: string | null; zip: string | null; city: string | null; job: string | null }>(
    `select user_id, data->'contact'->>'street' as street, data->'contact'->>'zip' as zip, data->'contact'->>'city' as city, data->'employment'->>'jobTitle' as job
       from zt_employee_profiles where org_id = $1 and user_id = any($2::uuid[]) and submitted_at is not null`,
    [org.id, ids],
  );
  return people
    .map(({ u, from, until, endMissing }): YouthEntry => {
      const d = details.find((x) => x.user_id === u.id);
      const own: YouthDetails = d ? { residence: d.residence, job: d.job, guardians: d.guardians, guardiansResidence: d.guardians_residence } : NO_DETAILS;
      const p = profiles.find((x) => x.user_id === u.id);
      const address = p && [p.street, [p.zip, p.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      const birthDate = u.employment!.birthDate!;
      return {
        id: u.id,
        name: u.name,
        birthDate,
        startDate: from,
        upcoming: !!from && from > today,
        former: until <= today || endMissing,
        offSince: until <= today ? until : null,
        ...own,
        vacation: vacation.filter((v) => v.user_id === u.id && v.date_from < adultOn(birthDate)).map((v) => ({ from: v.date_from, to: v.date_to, half: v.half_day })),
        missing: [...(from ? [] : [IN_RECORD[0]]), ...(until > today && endMissing ? [IN_RECORD[1]] : []), ...(Object.keys(DETAIL_LABELS) as Array<keyof YouthDetails>).filter((k) => !own[k]).map((k) => DETAIL_LABELS[k])],
        suggested: { ...(!own.residence && address ? { residence: address.slice(0, 200) } : {}), ...(!own.job && p?.job ? { job: p.job } : {}) },
      };
    })
    .sort((a, b) => Number(a.former) - Number(b.former) || Number(a.upcoming) - Number(b.upcoming) || a.name.localeCompare(b.name, 'de'));
}

export async function saveYouth(db: Db, org: OrgRow, actor: AuditActor, { userId, was, ...sent }: z.output<typeof youthSchema>): Promise<void> {
  await inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const entry = (await youthRegister(c, org)).find((e) => e.id === userId);
    if (!entry) throw new ApiError(409, 'Diese Person steht nicht mehr im Verzeichnis. Bitte die Seite neu laden.');
    const changed = (Object.keys(DETAIL_LABELS) as Array<keyof YouthDetails>).filter((k) => sent[k] !== undefined && sent[k] !== entry[k]);
    if (!changed.length) return;
    if (was && changed.some((k) => was[k] !== undefined && was[k] !== entry[k])) throw new ApiError(409, 'Hier wurde inzwischen etwas anderes eingetragen. Bitte die Seite neu laden.');
    const d = Object.fromEntries((Object.keys(DETAIL_LABELS) as Array<keyof YouthDetails>).map((k) => [k, sent[k] ?? entry[k]])) as YouthDetails;
    await c.query(
      `insert into zt_youth_records (user_id, org_id, residence, job, guardians, guardians_residence) values ($1,$2,$3,$4,$5,$6)
       on conflict (user_id) do update set residence = excluded.residence, job = excluded.job, guardians = excluded.guardians, guardians_residence = excluded.guardians_residence, updated_at = now()`,
      [userId, org.id, d.residence, d.job, d.guardians, d.guardiansResidence],
    );
    // the log says what was changed, not where a young person lives
    await audit(c, actor, org.id, 'youth.update', 'youth', userId, null, { user_id: userId, fields: changed.map((k) => DETAIL_LABELS[k]) });
  });
}

type Dates = { birthDate?: string | null; startDate?: string | null; endDate?: string | null } | null | undefined;
/** Whether date of birth, first and last day are the same, also for a form that was opened earlier. */
export const sameDates = (a: Dates, b: Dates): boolean => (['birthDate', 'startDate', 'endDate'] as const).every((k) => (a?.[k] || null) === (b?.[k] || null));

/**
 * After a change of the contract. The two years start anew for the details, so that a slip in a date does not delete
 * them. The time before is noted when its last day was entered or the 18th birthday is over: with new dates in the
 * contract it would be lost. Whether it counts is decided when the list is read, so a mere correction does no harm.
 */
export async function keepYouthRecord(c: DbClient, org: OrgRow, before: UserRow, after: UserRow): Promise<void> {
  if (sameDates(before.employment, after.employment)) return;
  await c.query(`update zt_youth_records set updated_at = now() where user_id = $1`, [after.id]);
  const today = toISODate(new Date(), org.time_zone);
  const birthDate = after.employment?.birthDate ?? before.employment?.birthDate;
  const was = contractStay({ ...before, employment: { ...before.employment, birthDate } }, today, org.time_zone);
  if (!was || (was.from && was.from > today)) return;
  const { startDate, endDate } = before.employment ?? {};
  const start = after.employment?.startDate;
  const known = !!endDate && endDate >= (startDate ?? '');
  const until = known ? addDays(endDate, 1) : was.until <= today && start && start > (startDate ?? '') ? start : null;
  if (!until) return;
  await c.query(
    `insert into zt_youth_records (user_id, org_id, former_from, former_until) values ($1,$2,$3,$4)
     on conflict (user_id) do update set former_from = excluded.former_from, former_until = excluded.former_until
     where $5::boolean or zt_youth_records.former_until is null or zt_youth_records.former_from is distinct from excluded.former_from`, // a last day once entered is better than none
    [after.id, org.id, was.from, until, known],
  );
}

/** Two years after the last entry and after the person was on the list, the details go; a hold keeps them. */
export async function dropOldYouthRecords(db: DbClient): Promise<number> {
  const { rows } = await db.query<Person & Kept & { id: string }>(
    `select u.id, u.employment, u.created_at, u.active, r.former_from, r.former_until from zt_youth_records r join zt_users u on u.id = r.user_id where u.retention_hold is null and r.updated_at < now() - interval '2 years'`,
  );
  const today = toISODate(new Date(), 'Europe/Vienna');
  const old = rows.filter((r) => {
    const stay = stayOf(r, r, today, 'Europe/Vienna');
    return !stay || addYears(stay.until, KEEP_YEARS) < today;
  });
  if (!old.length) return 0;
  // asked once more: somebody may have changed something in the meantime
  const gone = await db.query(`delete from zt_youth_records r using zt_users u where u.id = r.user_id and u.retention_hold is null and r.updated_at < now() - interval '2 years' and r.user_id = any($1::uuid[]) returning r.user_id`, [old.map((r) => r.id)]);
  return gone.rows.length;
}
