import { pad2 } from './time';
import type { PeriodSummary } from './types';

/** What a company does with overtime month by month; without it hours are reported and stay in the account as well. */
export interface OvertimeRules {
  /** First month this applies to ("2027-01"); the ones before stay as they are. */
  from: string;
  overtime: 'pay' | 'time';
  /** Extra hours of part-time work. */
  extra: 'pay' | 'time';
  /** Hours kept as time: their surcharge becomes time as well, or is paid. */
  surcharge: 'time' | 'pay';
  /** Percent that becomes time for overtime with 50 % and with 100 %. */
  percent50: number;
  percent100: number;
}

export const DEFAULT_OVERTIME: Omit<OvertimeRules, 'from'> = { overtime: 'pay', extra: 'time', surcharge: 'time', percent50: 50, percent100: 100 };

/** What was decided for one month of one person instead of the rule; the minutes count for 'split' only. */
export interface OvertimeDecision {
  mode: 'pay' | 'time' | 'split';
  pay50: number;
  pay100: number;
  payExtra: number;
}

/** A change of the time account by hand: a correction, or credit that is paid out with or without a surcharge. */
export interface AccountBooking {
  id: string;
  kind: 'correction' | 'payout' | 'payout50';
  /** Effect on the account; less than zero when hours are paid. */
  minutes: number;
  reason: string;
}

/** What became of the overtime of a month. */
export interface Settlement {
  /** Decided for this month; otherwise the rule of the company or person. */
  decided: OvertimeDecision['mode'] | null;
  rule: 'pay' | 'time' | 'covered';
  /** The same for the extra hours of part-time work. */
  ruleExtra: 'pay' | 'time' | 'covered';
  paid50: number;
  paid100: number;
  paidExtra: number;
  kept50: number;
  kept100: number;
  keptExtra: number;
  /** Time added for the surcharge of kept hours. */
  bonus: number;
  /** The surcharge of kept hours is paid instead. */
  bonusPaid: boolean;
  /** Overtime and extra hours that an all-in salary covers: not paid and not kept. */
  covered: number;
  /** Effect on the time account. */
  balance: number;
}

/** Overtime and extra hours that share one fate. */
export interface OvertimePart {
  ot50: number;
  ot100: number;
  extra: number;
  /** On days of an all-in contract. */
  allIn: boolean;
  /** Worked before the time account began: it never held them, and what the opening balance says about them is not known. */
  before: boolean;
  /** Minutes of it that the roster had planned: they were part of the target, so the account does not hold them yet. */
  planned: number;
}

export interface SettleInput {
  rules: OvertimeRules;
  /** Contract at the end of the month; tells the rule of a month without overtime. */
  allIn: boolean;
  /** Rule of the person, before that of the company and before all-in. */
  own?: 'pay' | 'time' | null;
  parts: OvertimePart[];
  decision?: OvertimeDecision | null;
}

const KINDS = ['ot50', 'ot100', 'extra'] as const;
export const sizeOf = (p: OvertimePart): number => p.ot50 + p.ot100 + p.extra;

export function settle({ rules, allIn, own, parts, decision }: SettleInput): Settlement {
  const ruleFor = (covered: boolean, extra = false) => own ?? (covered ? 'covered' : extra ? rules.extra : rules.overtime);
  const real = parts.filter((p) => sizeOf(p) > 0);
  const left = { ot50: decision?.pay50 ?? 0, ot100: decision?.pay100 ?? 0, extra: decision?.payExtra ?? 0 };
  const paid = { ot50: 0, ot100: 0, extra: 0 };
  const kept = { ot50: 0, ot100: 0, extra: 0 };
  let [bonus, covered, balance] = [0, 0, 0];
  let bonusPaid = false;
  // hours that cannot be kept are paid first
  for (const p of [...real].sort((a, b) => Number(b.before) - Number(a.before) || Number(a.allIn) - Number(b.allIn))) {
    if (!p.before) balance += p.planned;
    for (const k of KINDS) {
      const mode = decision?.mode ?? ruleFor(p.allIn, k === 'extra');
      const out = mode === 'split' ? Math.min(p[k], left[k]) : mode === 'time' ? 0 : p[k];
      left[k] -= out;
      if (mode === 'covered') covered += out;
      else paid[k] += out;
      if (p.before) continue;
      kept[k] += p[k] - out;
      balance -= out;
      // an all-in salary holds the surcharge already
      if (k === 'extra' || p.allIn || p[k] === out) continue;
      if (rules.surcharge === 'pay') bonusPaid = true;
      else bonus += ((p[k] - out) * (k === 'ot50' ? rules.percent50 : rules.percent100)) / 100;
    }
  }
  bonus = Math.round(bonus);
  const covering = real.length ? real.every((p) => p.allIn) : allIn;
  return {
    decided: decision?.mode ?? null,
    rule: ruleFor(covering),
    ruleExtra: ruleFor(covering, true),
    paid50: paid.ot50,
    paid100: paid.ot100,
    paidExtra: paid.extra,
    kept50: kept.ot50,
    kept100: kept.ot100,
    keptExtra: kept.extra,
    bonus,
    bonusPaid,
    covered,
    balance: balance + bonus,
  };
}

/** The rules if they apply to a month. */
export const overtimeRulesFor = (rules: { overtimeAccount?: OvertimeRules | null }, year: number, month: number): OvertimeRules | null => (rules.overtimeAccount && `${year}-${pad2(month)}` >= rules.overtimeAccount.from ? rules.overtimeAccount : null);

/** Whether work on a public holiday is paid (§ 9 Abs 5 ARG) or stays in the account as time off (§ 7 Abs 6). */
export const paysHoliday = (rules: { holidayPayFrom?: string | null }, own: 'pay' | 'time' | null | undefined, allIn: boolean, date: string): boolean => !!rules.holidayPayFrom && date.slice(0, 7) >= rules.holidayPayFrom && (own ?? (allIn ? 'time' : 'pay')) === 'pay';

/**
 * Longest day that is still normal working time by the contract: with a longer weekly rest up to 9 hours, with at most
 * four working days up to 10 (§ 4 AZG).
 */
export const agreedDay = (target: number, workDays: number): number => Math.min(target, workDays <= 4 ? 600 : 540);

/** What was settled and booked, to tell whether it changed since somebody confirmed the month. */
export const accountKey = (s: Pick<PeriodSummary, 'settlement' | 'bookings' | 'holidayPaidMinutes' | 'rosterOverMinutes'>): string => {
  const x = s.settlement;
  return JSON.stringify([x ? [x.paid50, x.paid100, x.paidExtra, x.kept50, x.kept100, x.keptExtra, x.bonus, x.bonusPaid, x.covered] : null, (s.bookings ?? []).map((b) => [b.kind, b.minutes]), ...(s.holidayPaidMinutes ? [s.holidayPaidMinutes] : []), ...(s.rosterOverMinutes ? [{ over: s.rosterOverMinutes }] : [])]);
};

export const bookedMinutes = (s: Pick<PeriodSummary, 'bookings'>): number => (s.bookings ?? []).reduce((n, b) => n + b.minutes, 0);
/** Credit paid out by hand, with or without a surcharge on top. */
export const paidOut = (s: Pick<PeriodSummary, 'bookings'>, kind: 'payout' | 'payout50'): number => (s.bookings ?? []).reduce((n, b) => n - (b.kind === kind ? b.minutes : 0), 0);
