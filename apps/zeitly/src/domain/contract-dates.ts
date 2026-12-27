import { addDays, diffDays } from './time';
import type { ISODate } from './types';

/** Days in a contract after which it is too late: nobody gets a second chance to end a trial period without notice. */
export const DATE_KINDS = ['probation', 'fixed_term', 'other'] as const;
export type DateKind = (typeof DATE_KINDS)[number];
export const DATE_LABELS: Record<DateKind, string> = { probation: 'Ende der Probezeit', fixed_term: 'Ende der Befristung', other: 'Anderer Termin' };
/** How long before the day the reminder comes, in days. */
export const LEADS = [7, 14, 28, 42, 84] as const;
export const LEAD_DAYS: Record<DateKind, number> = { probation: 14, fixed_term: 42, other: 14 };

export interface ContractDate {
  id: string;
  userId: string;
  kind: DateKind;
  label: string | null;
  /** The last day of it. */
  due: ISODate;
  remindOn: ISODate;
  told: boolean;
  done: boolean;
}

export const PROBATIONS = ['14d', '1m', '3m'] as const;
export type Probation = (typeof PROBATIONS)[number];

/** Last day of a trial period. A month from the 31st has no such day everywhere: then it ends sooner rather than too late. */
export function probationEnd(start: ISODate, length: Probation): ISODate {
  if (length === '14d') return addDays(start, 13);
  const [y, m, d] = start.split('-').map(Number);
  const month = m - 1 + (length === '1m' ? 1 : 3);
  const last = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return addDays(new Date(Date.UTC(y, month, Math.min(d, last))).toISOString().slice(0, 10), -1);
}

/** Another first day moves the end of the trial period along, if it was reckoned from the old one. */
export function movedProbation(due: ISODate, before: ISODate | null | undefined, after: ISODate | null | undefined): ISODate | null {
  const length = before && after && before !== after ? PROBATIONS.find((p) => probationEnd(before, p) === due) : undefined;
  return length ? probationEnd(after!, length) : null;
}

/** Nothing is left to decide once somebody's last day is entered and not after it. */
export const settledBy = (due: ISODate, endDate: ISODate | null | undefined): boolean => !!endDate && endDate <= due;

const inDays = (n: number) => (n === 0 ? 'heute' : n === 1 ? 'morgen' : `in ${n} Tagen`);
/** "Probezeit endet am 31.1.2027 (in 12 Tagen)" */
export function dateText(x: Pick<ContractDate, 'kind' | 'label' | 'due'>, today: ISODate, day: string): string {
  const left = diffDays(today, x.due);
  if (x.kind === 'other') return `${x.label}: ${day}${left < 0 ? ', schon vorbei' : ` (${inDays(left)})`}`;
  const what = x.kind === 'probation' ? 'Probezeit' : 'Befristung';
  return left < 0 ? `${what} war am ${day} zu Ende` : `${what} endet am ${day} (${inDays(left)})`;
}
