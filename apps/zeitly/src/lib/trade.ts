import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '@/db/client';
import { allowancesOf, NIGHT_SUPPLEMENT, TRADES, type Allowance } from '@/domain/allowances';
import { FIRST_PLACES, placesOf, type Places } from '@/domain/places';
import { leftOutToo } from '@/domain/payroll-file';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';
import { orgRules, type OrgRow } from './org';

export const tradeSchema = z.object({
  trade: z.enum(['Handel', 'Gastgewerbe', 'Bäckerei', 'Bau', 'andere']),
  /** Hotels and restaurants: what a whole night brings by the collective agreement; without it the supplement is entered later. */
  night: z.number().min(0.01).max(1000).nullable().optional(),
});
export type Trade = z.infer<typeof tradeSchema>['trade'];

/** Shops have extra hours up to 40 without a surcharge: entered for them where nobody has said yet when overtime begins. */
export const opensUpTo40 = (org: Pick<OrgRow, 'settings' | 'time_zone'>): boolean => {
  const week = orgRules(org).normalWeeklyMinutes;
  return week >= 2100 && week < 2400 && !org.settings.overtimeThresholdWeeklyMinutes && !org.settings.fullTimeWeeklyMinutes;
};

/** The collective agreement of building companies has 39 hours; 38.5 is what the registration suggests to everybody. */
export const weekOf39 = (org: Pick<OrgRow, 'settings' | 'time_zone'>): boolean => orgRules(org).normalWeeklyMinutes === 2310 && !org.settings.overtimeThresholdWeeklyMinutes && !org.settings.fullTimeWeeklyMinutes && !org.settings.defaultDayHours;

/** The places are still those of the registration. */
const untouched = (p: Places): boolean => p.list.join() === FIRST_PLACES.list.join() && p.standard === FIRST_PLACES.standard && !p.former.length && !p.departments;

/**
 * Enters what the collective agreement of a trade usually has, so that nobody has to know where. What the company has
 * entered itself stays: allowances only come into an empty list, the hours up to 40 only where nothing was set.
 */
export async function chooseTrade(db: Db, s: Session, actor: AuditActor, { trade, night }: z.infer<typeof tradeSchema>): Promise<{ added: string[] }> {
  return inTx(db, async (c) => {
    const { rows } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for update`, [s.org.id]);
    const { settings } = rows[0];
    // whoever registered in December has times of that year, too
    const from = `${new Date(Date.now() - 31 * 86_400_000).getUTCFullYear()}-01`;
    const template = trade === 'Gastgewerbe' ? (night ? [{ label: NIGHT_SUPPLEMENT, code: '', kind: 'hospitality' as const, place: null, minMinutes: 0, days: 'all' as const, unit: 'eur' as const, amount: night, departmentId: null }] : []) : (TRADES[trade] ?? []);
    const allowances: Allowance[] = allowancesOf(settings).length ? [] : template.map((r) => ({ ...r, id: randomUUID(), from }));
    const upTo40 = trade === 'Handel' && opensUpTo40(rows[0]);
    // from 16 on, young people may work there until 23:00 and every other Sunday
    const youth = trade === 'Gastgewerbe' && settings.youthHospitality === undefined;
    const saturday = trade === 'Handel' && settings.freeSaturday === undefined;
    const weather = trade === 'Bau' && settings.badWeather === undefined;
    const next = { trade, ...(weather && { badWeather: true }), ...(trade === 'Bau' && weekOf39(rows[0]) && { normalWeeklyMinutes: 2340 }), ...(trade === 'Bau' && untouched(placesOf(settings)) && { places: { ...FIRST_PLACES, standard: 'field' } }), ...(youth && { youthHospitality: true }), ...(saturday && { freeSaturday: true }), ...(allowances.length ? { allowances } : {}), ...(upTo40 ? { overtimeThresholdWeeklyMinutes: 2400, fullTimeWeeklyMinutes: 2400, differenceSurcharge: 'low', ...leftOutToo(settings) } : {}) };
    // what was entered for the trade before goes with it
    const gone = [...(trade !== 'Gastgewerbe' && settings.trade === 'Gastgewerbe' && settings.youthHospitality ? ['youthHospitality'] : []), ...(trade !== 'Handel' && settings.trade === 'Handel' && settings.freeSaturday ? ['freeSaturday'] : []), ...(trade !== 'Bau' && settings.trade === 'Bau' && settings.badWeather ? ['badWeather'] : [])];
    await c.query(`update zt_orgs set settings = (coalesce(settings, '{}'::jsonb) - $3::text[]) || $2::jsonb, updated_at = now() where id = $1`, [s.org.id, JSON.stringify(next), gone]);
    await audit(c, actor, s.org.id, 'org.trade', 'org', s.org.id, { trade: settings.trade ?? null }, next);
    return { added: allowances.map((r) => r.label) };
  });
}
