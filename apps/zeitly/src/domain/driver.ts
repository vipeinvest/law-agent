import type { Employment, OrgRules } from './types';

/**
 * Drivers of vehicles above 3.5 t (or with more than nine seats): the daily rest is the one of EC 561/2006 Art 8, and the
 * break the one of AZG § 13c. Driving times themselves are on the tachograph and are not checked here.
 */
type Driver = Pick<Employment, 'euDriver' | 'azgExempt'>;
export const isDriver = (emp: Driver): boolean => !!emp.euDriver && !emp.azgExempt;
/** The least rest, which is enough so many times between two weekly rests, and as often as wanted after a part of three hours. */
export const DRIVER_REST_MINUTES = 540;
/** A shorter rest in the collective agreement of the company is none for drivers. */
export const fullRest = (rules: Pick<OrgRules, 'minDailyRestMinutes'>): number => Math.max(660, rules.minDailyRestMinutes);
export const SHORT_RESTS = 3;
export const REST_PART_MINUTES = 180;
/** A weekly rest may be as short as that, too. */
export const SHORT_WEEKLY_REST_MINUTES = 1440;

/** The break that so much work on a day needs. */
export const breakNeeded = (workedMinutes: number, driver: boolean, rules: Pick<OrgRules, 'minBreakMinutes'>): number => (driver && workedMinutes > 540 ? Math.max(45, rules.minBreakMinutes) : rules.minBreakMinutes);
