import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { allowancesIn, allowancesOf, allowancesSchema, countAllowance, daysUntimed, type Allowance, type Counting, type Day } from '@/domain/allowances';
import { holidayMap } from '@/domain/holidays';
import { journeyDays, journeyRules } from '@/domain/journeys';
import { placesOf } from '@/domain/places';
import { fmtAmount, type PayUnit } from '@/domain/pay-items';
import { workedWithin } from '@/domain/breaks';
import { entryNetMinutes } from '@/domain/rules';
import { addDays, isoWeekday, localDateTimeToInstant, monthRange, nightOverlapMinutes } from '@/domain/time';
import type { ISODate, TimeEntry } from '@/domain/types';
import { isTravel } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { departmentOn, listDepartments } from './departments';
import { payrollMonth, type OrgMonth } from './export/common';
import { journeysDuring } from './journeys';
import { inTx } from './locks';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { employedWithin } from '@/domain/stays';
import { insertPayItem, lockPayItems, payItems, type PayItem } from './pay-items';
import { isLockedStatus, listEntriesOf, toEntry } from './repo';

/** What the records say and the list for payroll does not have yet; less than nothing when it holds too much. */
export interface Suggestion {
  rule: string;
  userId: string;
  name: string;
  label: string;
  code: string;
  unit: PayUnit;
  days: number;
  qty: number;
  /** What is entered of it for this month already ("37,50 €"). */
  there: string | null;
  /** The month can still change. */
  open: boolean;
  /** Since when somebody is in another department than at the beginning of the month. */
  moved: ISODate | null;
  /** Nothing about it needs a look. */
  sure: boolean;
}

/** Typed by hand under the same name. */
const sameItem = (i: Pick<PayItem, 'label' | 'unit'>, r: Allowance) => i.unit === r.unit && i.label.trim().toLowerCase() === r.label.trim().toLowerCase();

const sum = (items: PayItem[]) => items.reduce((n, i) => n + i.qty, 0);
const cents = (n: number) => Math.round(n * 100) / 100;

type Edges = Map<string, { before?: Day; after?: Day }>;

/** The last day before the month and the first one after it: a night across the edge is counted once, in the month in which it began. */
async function edgesOf(db: DbClient, org: OrgRow, { year, month, employees }: OrgMonth): Promise<Edges> {
  const edges: Edges = new Map();
  const first = `${year}-${String(month).padStart(2, '0')}`;
  if (!allowancesIn(allowancesOf(org.settings), first).some((r) => r.twelfths || ['oncall', 'night', 'hours', 'hospitality'].includes(r.kind))) return edges;
  const { from, to } = monthRange(year, month);
  const ids = employees.map((e) => e.user.id);
  const rules = orgRules(org);
  const tz = org.time_zone;
  for (const [side, date] of [['before', addDays(from, -1)], ['after', addDays(to, 1)]] as const) {
    const byUser = new Map<string, TimeEntry[]>();
    for (const row of await listEntriesOf(db, org.id, ids, date, date)) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), toEntry(row)]);
    for (const [id, entries] of byUser) {
      const own = entries.filter((e) => e.type === 'work' || (isTravel(e.type) && rules.travelCountsAsWork));
      const total = (list: TimeEntry[]) => list.reduce((n, e) => n + entryNetMinutes(e, rules), 0);
      const nightMinutes = own.reduce((n, e) => n + (e.startAt && e.endAt ? workedWithin({ startAt: e.startAt, endAt: e.endAt, breaks: e.breaks }, (a, b) => nightOverlapMinutes(a, b, rules.nightStart, rules.nightEnd, tz)) : 0), 0);
      edges.set(id, { ...edges.get(id), [side]: { date, weekday: isoWeekday(date), holidayFactor: 0, workedMinutes: total(own), oncallMinutes: total(entries.filter((e) => e.type === 'oncall')), nightMinutes, locations: {}, entries } satisfies Day });
    }
  }
  return edges;
}

/** Journeys of the month that were not turned down, by person, with what each of their days is paid there. */
async function journeysOf(db: DbClient, org: OrgRow, { year, month }: OrgMonth): Promise<Map<string, NonNullable<Counting['journeys']>>> {
  const byUser = new Map<string, NonNullable<Counting['journeys']>>();
  if (!allowancesOf(org.settings).some((r) => r.twelfths)) return byUser;
  const { from, to } = monthRange(year, month);
  const rules = journeyRules(org.settings);
  const tz = org.time_zone;
  // a journey over the edge of the month pays days in both
  for (const j of await journeysDuring(db, org.id, from, addDays(to, 1))) {
    if (j.refused) continue;
    // meals that were paid for are still paid
    const days = j.nothingDue && !j.paid ? [] : j.country ? null : journeyDays({ ...j, meals: {} }, rules, tz);
    const paid = days && Object.fromEntries(days.map((d) => [d.date, d.amount]));
    byUser.set(j.userId, [...(byUser.get(j.userId) ?? []), { from: localDateTimeToInstant(j.fromDate, j.fromTime, tz), to: localDateTimeToInstant(j.toDate, j.toTime, tz), paid }]);
  }
  return byUser;
}

/** People with days that bring no day allowance only because nobody knows from when to when they were away. */
export function daysWithoutTimes(org: OrgRow, month: OrgMonth): Array<{ name: string; days: number }> {
  const rules = allowancesIn(allowancesOf(org.settings), `${month.year}-${String(month.month).padStart(2, '0')}`).filter((r) => r.twelfths);
  if (!rules.length) return [];
  return month.employees.filter((e) => !e.employment.freelance).flatMap((e) => {
    const days = new Set(rules.flatMap((r) => daysUntimed(r, e.summary.days, placesOf(org.settings), (d) => !r.departmentId || departmentOn(e.user, d) === r.departmentId)));
    return days.size ? [{ name: e.user.name, days: days.size }] : [];
  });
}

export async function suggestionsOf(db: DbClient, org: OrgRow, month: OrgMonth, items: PayItem[]): Promise<Suggestion[]> {
  return suggestions(org, month, items, await edgesOf(db, org, month), await journeysOf(db, org, month));
}

function suggestions(org: OrgRow, month: OrgMonth, items: PayItem[], edges: Edges, journeys: Awaited<ReturnType<typeof journeysOf>>): Suggestion[] {
  const places = placesOf(org.settings);
  const first = `${month.year}-${String(month.month).padStart(2, '0')}`;
  const rules = orgRules(org);
  const last = monthRange(month.year, month.month).to;
  const next = new Date(Date.UTC(month.year, month.month, 1));
  const holidays = holidayMap([month.year - 1, month.year, month.year + 1], rules.extraHolidays);
  return allowancesIn(allowancesOf(org.settings), first).flatMap((r) =>
    month.employees.flatMap((e) => {
      // no collective agreement holds for a free contract; what was entered before is offered back
      const { days, qty } = e.employment.freelance ? { days: 0, qty: 0 } : countAllowance(r, e.summary.days, places, {
        tz: org.time_zone,
        travelIsWork: rules.travelCountsAsWork,
        counts: (d) => !r.departmentId || departmentOn(e.user, d) === r.departmentId,
        holidayFactor: (d) => holidays.get(d)?.factor ?? 0,
        journeys: journeys.get(e.user.id),
        // whoever comes back in the next month gets it there
        leaves: e.employment.endDate === last && !employedWithin(userEmployment(e.user), addDays(last, 1), monthRange(next.getUTCFullYear(), next.getUTCMonth() + 1).to),
        ...edges.get(e.user.id),
      });
      const own = items.filter((i) => i.userId === e.user.id && (i.allowance ? i.allowance === r.id : sameItem(i, r)));
      const counted = sum(own.filter((i) => i.allowance && i.unit === r.unit));
      const typed = sum(own.filter((i) => !i.allowance));
      // what was typed is meant so: a deduction is not offered back, and an extra is not taken away
      const more = cents(qty - counted - Math.max(0, typed));
      const less = cents(qty - counted - Math.min(0, typed));
      const missing = more > 0 ? more : counted > 0 && less < 0 ? less : 0;
      if (!missing) return [];
      const units = [...new Set(own.map((i) => i.unit))];
      const moved = (r.departmentId && (e.user.department_history ?? []).find((h) => h.until > `${first}-01`)?.until) || null;
      const open = !isLockedStatus(e.period?.status) || e.period?.status === 'submitted';
      return [{ rule: r.id, userId: e.user.id, name: e.user.name, label: r.label, code: r.code, unit: r.unit, days, qty: missing, there: units.map((u) => fmtAmount(cents(sum(own.filter((i) => i.unit === u))), u)).join(' und ') || null, open, moved, sure: !open && !moved && !own.length }];
    }),
  );
}

export const takeSchema = z.object({
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  picks: z.array(z.object({ rule: z.string().uuid(), userId: z.string().uuid(), qty: z.number() })).min(1).max(10_000),
});

/** Enters what was suggested, as long as the records still say the same. */
export async function takeSuggestions(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof takeSchema>): Promise<number> {
  const month = await payrollMonth(db, s, b.year, b.month);
  return inTx(db, async (c) => {
    await lockPayItems(c, s.org.id); // two clicks at once must not enter it twice
    const now = await suggestionsOf(c, s.org, month, await payItems(c, s, b.year, b.month));
    const key = (x: { rule: string; userId: string; qty: number }) => `${x.rule} ${x.userId} ${x.qty}`;
    const known = new Map(now.map((x) => [key(x), x]));
    const picked = [...new Set(b.picks.map(key))].map((k) => known.get(k));
    if (picked.some((x) => !x)) throw new ApiError(409, 'Zeiten oder Einträge haben sich inzwischen geändert. Bitte die Vorschläge noch einmal ansehen.');
    for (const x of picked as Suggestion[]) {
      const item = { label: x.label, code: x.code, qty: x.qty, unit: x.unit, allowance: x.rule };
      await insertPayItem(c, s, x.userId, b.year, b.month, item);
      await audit(c, actor, s.org.id, 'pay_item.create', 'user', x.userId, null, { year: b.year, month: b.month, ...item, counted: true });
    }
    return picked.length;
  });
}

export const rulesSchema = z.object({ known: allowancesSchema, rules: allowancesSchema });

/** Saves the list of allowances. `known`: as they were when the window was opened, so that nobody undoes the change of somebody else. */
export async function saveAllowances(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof rulesSchema>): Promise<Allowance[]> {
  // earlier months may name one that was deleted since
  const departments = new Set([...(await listDepartments(db, s.org.id)).map((d) => d.id), ...b.known.map((r) => r.departmentId)]);
  if (b.rules.some((r) => r.departmentId && !departments.has(r.departmentId))) throw new ApiError(400, 'Abteilung nicht gefunden. Bitte die Seite neu laden.');
  for (const month of new Set(b.rules.map((r) => r.from))) {
    const names = new Set<string>();
    for (const r of allowancesIn(b.rules, month)) {
      const name = `${r.label.toLowerCase()} ${r.unit}`;
      if (names.has(name)) throw new ApiError(400, `„${r.label}“ gibt es schon. Bitte einen anderen Namen wählen, sonst zählt eine die andere mit.`);
      names.add(name);
    }
  }
  return inTx(db, async (c) => {
    const { rows } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for update`, [s.org.id]);
    const before = allowancesOf(rows[0].settings);
    if (JSON.stringify(before) !== JSON.stringify(b.known)) throw new ApiError(409, 'Die Zulagen wurden inzwischen geändert. Bitte die Seite neu laden.');
    await c.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('allowances', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify(b.rules)]);
    await audit(c, actor, s.org.id, 'org.allowances', 'org', s.org.id, { allowances: before }, { allowances: b.rules });
    return b.rules;
  });
}
