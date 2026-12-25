import { describe, expect, it } from 'vitest';
import { flexLimits } from '@/domain/flex';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules } from '@/domain/types';
import { flexText } from '@/lib/format';

const RULES = { ...DEFAULT_RULES, flexCreditMinutes: 40 * 60, flexDebtMinutes: 10 * 60 };
const FLEXI = { ...DEFAULT_EMPLOYMENT, gleitzeit: true };
/** Nothing is booked in the month, so the balance goes down by its target. */
const found = (balanceEnd: number, { month = 12, rules = {}, employment = {}, now = '2027-01-02T08:00:00Z' }: { month?: number; rules?: Partial<OrgRules>; employment?: Partial<Employment>; now?: string } = {}) => {
  const run = (balanceStartMinutes: number) => evaluatePeriod({ userId: 'u1', year: 2026, month, rules: { ...RULES, ...rules }, employment: { ...FLEXI, ...employment }, entries: [], absences: [], balanceStartMinutes, now });
  const s = run(balanceEnd - run(0).balanceEndMinutes);
  expect(s.balanceEndMinutes).toBe(balanceEnd);
  return s.violations.filter((v) => v.code === 'FLEX_CARRY').map((v) => [v.date, v.severity, v.message, v.legalRef]);
};

describe('limits of flexitime', () => {
  it('names what is too much at the end of the period', () => {
    expect(found(40 * 60)).toEqual([]);
    expect(found(40 * 60 + 1)).toEqual([['2026-12-31', 'warn', 'Ende der Gleitzeitperiode: Guthaben 40:01 h, übertragbar sind 40:00 h.', 'AZG § 4b Abs 3']]);
    expect(found(-600)).toEqual([]);
    expect(found(-601)).toEqual([['2026-12-31', 'warn', 'Ende der Gleitzeitperiode: Zeitschuld 10:01 h, übertragbar sind 10:00 h.', 'AZG § 4b Abs 3']]);
  });
  it('only in the month that ends the period, and only when it is over', () => {
    expect(found(6000, { month: 11 })).toEqual([]);
    expect(found(6000, { month: 11, rules: { flexPeriodMonths: 1 } })).toHaveLength(1);
    expect(found(6000, { month: 9, rules: { flexPeriodMonths: 3 } })).toHaveLength(1);
    expect(found(6000, { month: 9, rules: { flexPeriodMonths: 6 } })).toEqual([]);
    expect(found(6000, { now: '2026-12-31T22:59:00Z' })).toEqual([]);
    expect(found(6000, { now: '2026-12-31T23:01:00Z' })).toHaveLength(1);
  });
  it('not without flexitime, without a limit or for whoever leaves', () => {
    expect(found(6000, { employment: { gleitzeit: false } })).toEqual([]);
    expect(found(6000, { employment: { azgExempt: true } })).toEqual([]);
    expect(found(6000, { employment: { endDate: '2026-12-31' } })).toEqual([]);
    expect(found(6000, { rules: { flexCreditMinutes: null } })).toEqual([]);
    expect(found(-6000, { rules: { flexDebtMinutes: null } })).toEqual([]);
    expect(found(1, { rules: { flexCreditMinutes: 0 } })).toHaveLength(1);
    // months approved before there was such a setting
    expect(found(6000, { rules: { flexCreditMinutes: undefined, flexDebtMinutes: undefined, flexPeriodMonths: undefined } })).toEqual([]);
  });
  it('is told in advance', () => {
    const text = (rules: Partial<OrgRules>, month = 5) => flexText(flexLimits({ ...RULES, ...rules }, FLEXI, 2026, month)!);
    expect(text({})).toBe('Gleitzeitperiode bis 31.12.2026: übertragbar sind höchstens 40:00 h Guthaben und 10:00 h Zeitschuld.');
    expect(text({ flexPeriodMonths: 3, flexDebtMinutes: null })).toBe('Gleitzeitperiode bis 30.6.2026: übertragbar sind höchstens 40:00 h Guthaben.');
    expect(text({ flexPeriodMonths: 6, flexCreditMinutes: null })).toBe('Gleitzeitperiode bis 30.6.2026: übertragbar sind höchstens 10:00 h Zeitschuld.');
  });
});
