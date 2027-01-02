import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '@/db/client';
import { allowancesOf, dailyAllowance, NIGHT_SUPPLEMENT, TRADES, type Allowance } from '@/domain/allowances';
import { FIRST_PLACES, placesOf, siteName, type Places } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';
import { leftOutToo } from '@/domain/payroll-file';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';
import { orgRules, type OrgRow } from './org';

export const tradeSchema = z.object({
  trade: z.enum(['Handel', 'Gastgewerbe', 'Bäckerei', 'Bau', 'Pflege', 'Transport', 'Tankstelle', 'Metall', 'Landwirtschaft', 'andere']),
  /** Hotels and restaurants: what a whole night brings by the collective agreement; without it the supplement is entered later. */
  night: z.number().min(0.01).max(1000).nullable().optional(),
  /** Transport: the day allowance for a whole day, which is in the wage table of the year; without it it is entered later. */
  daily: z.number().min(0.01).max(1000).nullable().optional(),
  /** People work on weekends, although the registration said Monday to Friday. */
  weekend: z.boolean().optional(),
});
export type Trade = z.infer<typeof tradeSchema>['trade'];

/** Shops have extra hours up to 40 without a surcharge: entered for them where nobody has said yet when overtime begins. */
export const opensUpTo40 = (org: Pick<OrgRow, 'settings' | 'time_zone'>): boolean => {
  const week = orgRules(org).normalWeeklyMinutes;
  return week >= 2100 && week < 2400 && !org.settings.overtimeThresholdWeeklyMinutes && !org.settings.fullTimeWeeklyMinutes;
};

/** Full time by the collective agreement, where it is not the 38.5 hours that the registration suggests to everybody. */
const WEEK: Record<string, number> = { Bau: 2340, Pflege: 2220, Transport: 2400, Tankstelle: 2400, Landwirtschaft: 2400 };
/** The normal week is still what was suggested, or what a trade chosen before has set. */
export const weekIsSuggested = (org: Pick<OrgRow, 'settings' | 'time_zone'>): boolean => orgRules(org).normalWeeklyMinutes === (WEEK[org.settings.trade as string] ?? 2310) && !org.settings.overtimeThresholdWeeklyMinutes && !org.settings.fullTimeWeeklyMinutes && !org.settings.defaultDayHours;

/** As the registration leaves it for "Montag bis Freitag": nobody has allowed work on weekends. */
export const weekdaysOnly = (org: Pick<OrgRow, 'settings'>): boolean => !org.settings.weekendWork && !org.settings.defaultByRoster;

/** The places are still those of the registration. */
const untouched = (p: Places): boolean => p.list.join() === FIRST_PLACES.list.join() && p.standard === FIRST_PLACES.standard && !p.former.length && !p.departments;

/** Where people are when they are away: "field", unless the company has places of its own instead. */
const roadOf = (p: Places): EntryLocation | undefined => (p.list.includes('field') ? 'field' : p.list.find((l) => /(?<!\p{L})(?:unterwegs|auf tour|touren|auswärts|außendienst|montagen?|baustellen?|kunden?|lkw)(?!\p{L})/iu.test(siteName(l) ?? '')));

/**
 * Enters what the collective agreement of a trade usually has, so that nobody has to know where. What the company has
 * entered itself stays: allowances only come into an empty list, the hours up to 40 only where nothing was set.
 */
export async function chooseTrade(db: Db, s: Session, actor: AuditActor, { trade, night, daily, weekend }: z.infer<typeof tradeSchema>): Promise<{ added: string[]; /** An allowance for work on the road was left out: none of the places of the company is that. */ noPlace: boolean }> {
  return inTx(db, async (c) => {
    const { rows } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for update`, [s.org.id]);
    const { settings } = rows[0];
    // whoever registered in December has times of that year, too
    const from = `${new Date(Date.now() - 31 * 86_400_000).getUTCFullYear()}-01`;
    const template = trade === 'Gastgewerbe' ? (night ? [{ label: NIGHT_SUPPLEMENT, code: '', kind: 'hospitality' as const, place: null, minMinutes: 0, days: 'all' as const, unit: 'eur' as const, amount: night, departmentId: null }] : []) : trade === 'Transport' ? (daily ? [dailyAllowance(daily)] : []) : (TRADES[trade] ?? []);
    const road = roadOf(placesOf(settings));
    const wanted = allowancesOf(settings).length ? [] : template;
    const allowances: Allowance[] = wanted.filter((r) => r.kind !== 'place' || road).map((r) => ({ ...r, ...(r.kind === 'place' && { place: road }), id: randomUUID(), from }));
    const upTo40 = trade === 'Handel' && opensUpTo40(rows[0]);
    // from 16 on, young people may work there until 23:00 and every other Sunday
    const youth = trade === 'Gastgewerbe' && settings.youthHospitality === undefined;
    const saturday = trade === 'Handel' && settings.freeSaturday === undefined;
    const farm = trade === 'Landwirtschaft' && !settings.farm;
    const open = weekend && weekdaysOnly(rows[0]);
    const weather = trade === 'Bau' && settings.badWeather === undefined;
    const next = { trade, ...(open && { weekendWork: true, defaultByRoster: true }), ...(farm && { farm: { peaks: [] } }), ...(weather && { badWeather: true }), ...(WEEK[trade] && weekIsSuggested(rows[0]) && { normalWeeklyMinutes: WEEK[trade] }), ...((trade === 'Bau' || trade === 'Transport') && untouched(placesOf(settings)) && { places: { ...FIRST_PLACES, standard: 'field' } }), ...(youth && { youthHospitality: true }), ...(saturday && { freeSaturday: true }), ...(allowances.length ? { allowances } : {}), ...(upTo40 ? { overtimeThresholdWeeklyMinutes: 2400, fullTimeWeeklyMinutes: 2400, differenceSurcharge: 'low', ...leftOutToo(settings) } : {}) };
    // what was entered for the trade before goes with it
    const gone = [...(trade !== 'Gastgewerbe' && settings.trade === 'Gastgewerbe' && settings.youthHospitality ? ['youthHospitality'] : []), ...(trade !== 'Handel' && settings.trade === 'Handel' && settings.freeSaturday ? ['freeSaturday'] : []), ...(trade !== 'Bau' && settings.trade === 'Bau' && settings.badWeather ? ['badWeather'] : []), ...(trade !== 'Landwirtschaft' && settings.farm ? ['farm'] : [])];
    await c.query(`update zt_orgs set settings = (coalesce(settings, '{}'::jsonb) - $3::text[]) || $2::jsonb, updated_at = now() where id = $1`, [s.org.id, JSON.stringify(next), gone]);
    await audit(c, actor, s.org.id, 'org.trade', 'org', s.org.id, { trade: settings.trade ?? null }, next);
    return { added: allowances.map((r) => r.label), noPlace: allowances.length < wanted.length };
  });
}
