import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import type { ProjectRow } from '@/lib/repo';

export const dynamic = 'force-dynamic';

const schema = z.object({
  id: z.string().uuid().optional(),
  code: z.string().min(1).max(30),
  name: z.string().min(1).max(120),
  customer: z.string().max(120).nullable().optional(),
  costCenter: z.string().max(40).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  billable: z.boolean().default(false),
  /** Without tax. */
  rate: z.number().min(0).max(9999).nullable().default(null),
  /** For apprentices and helpers, and for travel; empty: the same rate. Left out, they stay as they are. */
  helperRate: z.number().min(0).max(9999).nullable().optional(),
  travelRate: z.number().min(0).max(9999).nullable().optional(),
  /** The rate goes by the group of the person. */
  byGroup: z.boolean().optional(),
  /** Instead of a rate: what the customer pays a month, and the hours that were planned for it. Left out, they stay as well. */
  monthlyPrice: z.number().min(0).max(999_999).nullable().optional(),
  plannedMinutes: z.number().int().min(0).max(600_000).nullable().optional(),
  /** For the whole project: the fee, the hours it was worked out with, and those spent before they were kept here. */
  fixedPrice: z.number().min(0).max(99_999_999).nullable().optional(),
  budgetMinutes: z.number().int().min(0).max(60_000_000).nullable().optional(),
  priorMinutes: z.number().int().min(0).max(60_000_000).nullable().optional(),
  active: z.boolean().default(true),
});

export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const code = b.code.trim().toUpperCase();
  const dup = await db.query(`select 1 from zt_projects where org_id = $1 and code = $2 and id is distinct from $3`, [s.org.id, code, b.id ?? null]);
  const taken = () => new ApiError(409, 'Kürzel bereits vergeben.');
  if (dup.rows.length) throw taken();
  // two at the same time
  const unlessTaken = (e: { code?: string }) => {
    throw e?.code === '23505' ? taken() : e;
  };
  const oneOf = (...prices: unknown[]) => {
    if (prices.filter((x) => x != null && x !== false).length > 1) throw new ApiError(400, 'Bitte nur eines eintragen: Stundensatz, Sätze je Gruppe, Pauschale pro Monat oder Festpreis.');
  };
  if (b.id) {
    const { rows: before } = await db.query<ProjectRow & Record<'helper_rate' | 'travel_rate' | 'monthly_price' | 'fixed_price', string | null> & { by_group: boolean } & Record<'planned_minutes' | 'budget_minutes' | 'prior_minutes', number | null>>(`select * from zt_projects where org_id = $1 and id = $2`, [s.org.id, b.id]);
    if (!before[0]) throw new ApiError(404, 'Projekt nicht gefunden.');
    const monthly = b.monthlyPrice === undefined ? before[0].monthly_price : b.monthlyPrice;
    const fixed = b.fixedPrice === undefined ? before[0].fixed_price : b.fixedPrice;
    const byGroup = b.byGroup ?? before[0].by_group;
    oneOf(b.rate, byGroup, monthly, fixed);
    const { rows } = await db.query<ProjectRow>(`update zt_projects set code = $3, name = $4, customer = $5, cost_center = $6, color = $7, billable = $8, active = $9, hourly_rate = $10, helper_rate = $11, travel_rate = $12, monthly_price = $13, planned_minutes = $14, fixed_price = $15, budget_minutes = $16, prior_minutes = $17, by_group = $18, updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, b.id, code, b.name.trim(), b.customer || null, b.costCenter || null, b.color || null, b.billable, b.active, b.rate, b.helperRate === undefined ? before[0].helper_rate : b.helperRate, b.travelRate === undefined ? before[0].travel_rate : b.travelRate, monthly, b.plannedMinutes === undefined ? before[0].planned_minutes : b.plannedMinutes, fixed, b.budgetMinutes === undefined ? before[0].budget_minutes : b.budgetMinutes, b.priorMinutes === undefined ? before[0].prior_minutes : b.priorMinutes, byGroup]).catch(unlessTaken);
    await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'project.update', 'project', b.id, before[0], rows[0]);
    return json({ project: rows[0] });
  }
  oneOf(b.rate, b.byGroup, b.monthlyPrice, b.fixedPrice);
  const { rows } = await db.query<ProjectRow>(`insert into zt_projects (org_id, code, name, customer, cost_center, color, billable, active, hourly_rate, helper_rate, travel_rate, monthly_price, planned_minutes, fixed_price, budget_minutes, prior_minutes, by_group) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`, [s.org.id, code, b.name.trim(), b.customer || null, b.costCenter || null, b.color || null, b.billable, b.active, b.rate, b.helperRate ?? null, b.travelRate ?? null, b.monthlyPrice ?? null, b.plannedMinutes ?? null, b.fixedPrice ?? null, b.budgetMinutes ?? null, b.priorMinutes ?? null, b.byGroup ?? false]).catch(unlessTaken);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'project.create', 'project', rows[0].id, null, rows[0]);
  return json({ project: rows[0] }, { status: 201 });
});
