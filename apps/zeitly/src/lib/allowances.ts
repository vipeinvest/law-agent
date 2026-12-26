import 'server-only';
import { z } from 'zod';
import type { Db } from '@/db/client';
import { allowanceSchema, allowancesOf, countAllowance, MAX_ALLOWANCES, type Allowance } from '@/domain/allowances';
import { placesOf } from '@/domain/places';
import type { PayUnit } from '@/domain/pay-items';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { listDepartments } from './departments';
import { payrollMonth, type OrgMonth } from './export/common';
import { inTx } from './locks';
import type { OrgRow } from './org';
import { insertPayItem, lockPayItems, payItems, type PayItem } from './pay-items';
import { isLockedStatus } from './repo';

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
  /** Already entered for this month under the same name. */
  there: number;
  /** The month can still change. */
  open: boolean;
}

const sameItem = (i: Pick<PayItem, 'label' | 'unit'>, r: Allowance) => i.unit === r.unit && i.label.trim().toLowerCase() === r.label.trim().toLowerCase();

export function suggestions(org: OrgRow, month: OrgMonth, items: PayItem[]): Suggestion[] {
  const places = placesOf(org.settings);
  return allowancesOf(org.settings).flatMap((r) =>
    month.employees
      .filter((e) => !r.departmentId || e.user.department_id === r.departmentId)
      .flatMap((e) => {
        const { days, qty } = countAllowance(r, e.summary.days, places);
        const there = Math.round(items.filter((i) => i.userId === e.user.id && sameItem(i, r)).reduce((n, i) => n + i.qty, 0) * 100) / 100;
        const missing = Math.round((qty - there) * 100) / 100;
        if (!missing) return [];
        return [{ rule: r.id, userId: e.user.id, name: e.user.name, label: r.label, code: r.code, unit: r.unit, days, qty: missing, there, open: !isLockedStatus(e.period?.status) || e.period?.status === 'submitted' }];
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
    const now = suggestions(s.org, month, await payItems(c, s, b.year, b.month));
    const key = (x: { rule: string; userId: string; qty: number }) => `${x.rule} ${x.userId} ${x.qty}`;
    const known = new Map(now.map((x) => [key(x), x]));
    const picked = [...new Set(b.picks.map(key))].map((k) => known.get(k));
    if (picked.some((x) => !x)) throw new ApiError(409, 'Zeiten oder Einträge haben sich inzwischen geändert. Bitte die Vorschläge noch einmal ansehen.');
    for (const x of picked as Suggestion[]) {
      const item = { label: x.label, code: x.code, qty: x.qty, unit: x.unit };
      await insertPayItem(c, s, x.userId, b.year, b.month, item);
      await audit(c, actor, s.org.id, 'pay_item.create', 'user', x.userId, null, { year: b.year, month: b.month, ...item, counted: true });
    }
    return picked.length;
  });
}

export const rulesSchema = z.object({ known: z.array(allowanceSchema).max(MAX_ALLOWANCES), rules: z.array(allowanceSchema).max(MAX_ALLOWANCES) });

/** Saves the list of allowances. `known`: as they were when the window was opened, so that nobody undoes the change of somebody else. */
export async function saveAllowances(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof rulesSchema>): Promise<Allowance[]> {
  const departments = new Set((await listDepartments(db, s.org.id)).map((d) => d.id));
  if (b.rules.some((r) => r.departmentId && !departments.has(r.departmentId))) throw new ApiError(400, 'Abteilung nicht gefunden. Bitte die Seite neu laden.');
  const names = b.rules.map((r) => `${r.label.toLowerCase()} ${r.unit}`);
  const twice = b.rules.find((r, i) => names.indexOf(names[i]) !== i);
  if (twice) throw new ApiError(400, `„${twice.label}“ gibt es schon. Bitte einen anderen Namen wählen, sonst zählt eine die andere mit.`);
  return inTx(db, async (c) => {
    const { rows } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for update`, [s.org.id]);
    const before = allowancesOf(rows[0].settings);
    if (JSON.stringify(before) !== JSON.stringify(b.known)) throw new ApiError(409, 'Die Zulagen wurden inzwischen geändert. Bitte die Seite neu laden.');
    await c.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('allowances', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify(b.rules)]);
    await audit(c, actor, s.org.id, 'org.allowances', 'org', s.org.id, { allowances: before }, { allowances: b.rules });
    return b.rules;
  });
}
