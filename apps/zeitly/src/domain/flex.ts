import { contractOn } from './contract';
import { monthRange } from './time';
import type { Employment, ISODate, OrgRules } from './types';

export interface FlexLimits {
  /** Last day of the flexitime period. */
  end: ISODate;
  /** Most minutes that go on to the next period; null: not limited here. */
  credit: number | null;
  debt: number | null;
}

/** What somebody on flexitime may take from the period this month belongs to into the next one; null where nothing is set. */
export function flexLimits(rules: OrgRules, emp: Employment, year: number, month: number): FlexLimits | null {
  const [credit, debt] = [rules.flexCreditMinutes ?? null, rules.flexDebtMinutes ?? null];
  const months = rules.flexPeriodMonths ?? 12;
  const { to } = monthRange(year, month);
  if ((credit === null && debt === null) || emp.azgExempt || !contractOn(emp, to).gleitzeit) return null;
  const end = monthRange(year, Math.ceil(month / months) * months).to;
  // who leaves before is paid out, nothing goes on
  return emp.endDate && emp.endDate <= end ? null : { end, credit, debt };
}
