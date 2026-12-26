import { describe, expect, it } from 'vitest';
import { flexLimits } from '@/domain/flex';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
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

describe('frame and core time', () => {
  const FLEX = { flexFrame: { start: '06:00', end: '20:00' }, flexCore: { start: '09:00', end: '15:00', days: [1, 2, 3, 4] } };
  let n = 0;
  // Monday 2 to Friday 6 March 2026, in winter time
  const at = (time: string, day = '2026-03-02') => `${day}T${time}:00+01:00`;
  const work = (from: string, to: string, more: object = {}) => ({ id: String(++n), userId: 'u1', date: '2026-03-02', startAt: new Date(at(from)).toISOString(), endAt: new Date(at(to)).toISOString(), breakMinutes: 0, type: 'work', location: 'office', ...more }) as TimeEntry;
  const findings = (entries: TimeEntry[], { rules = {}, employment = {}, absences = [], now = '2026-04-02T08:00:00Z' }: { rules?: Partial<OrgRules>; employment?: Partial<Employment>; absences?: Absence[]; now?: string } = {}) =>
    evaluatePeriod({ userId: 'u1', year: 2026, month: 3, rules: { ...DEFAULT_RULES, ...FLEX, ...rules }, employment: { ...FLEXI, ...employment }, entries, absences, balanceStartMinutes: 0, now })
      .violations.filter((v) => v.code === 'FLEX_FRAME' || v.code === 'FLEX_CORE')
      .map((v) => v.message);
  const CORE = (from: string, until: string) => `Kernzeit 09:00–15:00, gearbeitet von ${from} bis ${until}.`;
  const FRAME = (time: string) => `${time} h außerhalb des Gleitzeitrahmens (06:00–20:00): Das sind in der Regel Überstunden.`;

  it('names work before and after the frame, without the breaks in it', () => {
    expect(findings([work('06:00', '20:00')])).toEqual([]);
    expect(findings([work('05:30', '15:00')])).toEqual([FRAME('0:30')]);
    expect(findings([work('05:30', '12:00'), work('13:00', '20:15')])).toEqual([FRAME('0:45')]);
    const breaks = [{ start: new Date(at('20:00')).toISOString(), end: new Date(at('20:30')).toISOString() }];
    expect(findings([work('08:00', '21:00', { breakMinutes: 30, breaks })])).toEqual([FRAME('0:30')]);
    expect(findings([work('08:00', '16:00'), work('21:00', '22:00', { type: 'oncall' })])).toEqual([]);
    expect(findings([work('08:00', '21:00', { type: 'travel' })], { rules: { travelCountsAsWork: false } })).toEqual([]);
  });

  it('a frame can end at midnight, and work can go beyond it', () => {
    const late = work('16:00', '23:59', { endAt: new Date(at('01:00', '2026-03-03')).toISOString() });
    expect(findings([late], { rules: { flexCore: null, flexFrame: { start: '06:00', end: '00:00' } } })).toEqual(['1:00 h außerhalb des Gleitzeitrahmens (06:00–00:00): Das sind in der Regel Überstunden.']);
  });

  it('says who came after the core time began or left before it ended, not who had lunch', () => {
    expect(findings([work('09:00', '15:00')])).toEqual([]);
    expect(findings([work('08:00', '11:30'), work('13:00', '17:00')])).toEqual([]);
    expect(findings([work('09:05', '17:00')])).toEqual([CORE('09:05', '17:00')]);
    expect(findings([work('08:00', '14:55')])).toEqual([CORE('08:00', '14:55')]);
    // a few minutes are not worth a word
    expect(findings([work('09:04', '14:56')])).toEqual([]);
    expect(findings([work('05:56', '20:00')])).toEqual([]);
    expect(findings([work('05:52', '20:00')], { rules: { roundingMinutes: 15 } })).toEqual([FRAME('0:15')]);
    expect(findings([work('05:54', '20:00')], { rules: { roundingMinutes: 15 } })).toEqual([]);
  });

  it('what is left of a shift from the evening before does not count as coming in time', () => {
    const next = (from: string, to: string) => work(from, to, { date: '2026-03-03', startAt: new Date(at(from, '2026-03-03')).toISOString(), endAt: new Date(at(to, '2026-03-03')).toISOString() });
    const evening = work('13:00', '23:59', { endAt: new Date(at('00:00', '2026-03-03')).toISOString() });
    const only = { rules: { flexFrame: null, flexCore: { ...FLEX.flexCore, days: [2] } } };
    expect(findings([evening, next('00:00', '01:00'), next('12:30', '20:00')], only)).toEqual([CORE('12:30', '20:00')]);
    expect(findings([evening, next('00:00', '01:00')], only)).toEqual([]);
  });

  it('not on days without core time, partly off, running or without times', () => {
    const late = work('10:00', '17:00');
    expect(findings([late])).toHaveLength(1);
    expect(findings([late], { rules: { flexCore: { ...FLEX.flexCore, days: [2] } } })).toEqual([]);
    expect(findings([late], { employment: { workDays: [2, 3, 4, 5] } })).toEqual([]);
    expect(findings([late], { absences: [{ id: 'a', userId: 'u1', dateFrom: '2026-03-02', dateTo: '2026-03-02', type: 'time_comp', portion: 0.5, note: null, status: 'approved' } as Absence] })).toEqual([]);
    expect(findings([late], { now: '2026-03-02T17:00:00Z' })).toEqual([]);
    expect(findings([late], { employment: { targetMode: 'plan' } })).toEqual([]);
    expect(findings([late, work('08:00', '09:00', { startAt: null, endAt: null, durationMinutes: 60 })])).toEqual([]);
  });

  it('only with flexitime, and not for people the AZG leaves out', () => {
    const both = [work('05:00', '14:00')];
    expect(findings(both)).toHaveLength(2);
    expect(findings(both, { employment: { gleitzeit: false } })).toEqual([]);
    expect(findings(both, { employment: { azgExempt: true } })).toEqual([]);
    expect(findings(both, { rules: { flexFrame: null, flexCore: null } })).toEqual([]);
    expect(findings(both, { rules: { flexFrame: undefined, flexCore: undefined } })).toEqual([]);
  });
});
