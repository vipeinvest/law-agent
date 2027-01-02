import { addDays, diffDays } from './time';
import type { ISODate } from './types';

/** Days in a contract after which it is too late: nobody gets a second chance to end a trial period without notice. */
export const DATE_KINDS = ['probation', 'fixed_term', 'other'] as const;
export type DateKind = (typeof DATE_KINDS)[number];
export const DATE_LABELS: Record<DateKind, string> = { probation: 'Ende der Probezeit', fixed_term: 'Ende der Befristung', other: 'Anderer Termin' };
/** How long before the day the reminder comes, in days. */
export const LEADS = [5, 7, 14, 28, 42, 84] as const;
export const LEAD_DAYS: Record<DateKind, number> = { probation: 14, fixed_term: 42, other: 14 };

export interface ContractDate {
  id: string;
  userId: string;
  kind: DateKind;
  label: string | null;
  /** The last day of it. */
  due: ISODate;
  remindOn: ISODate;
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

/** How long a trial period is, if its end was counted from the first day of work. */
export const reckonedFrom = (start: ISODate | null | undefined, due: ISODate): Probation | null => (start ? PROBATIONS.find((p) => probationEnd(start, p) === due) : null) ?? null;
/** Two weeks before the end of 14 days would be before the first of them. */
export const leadOf = (kind: DateKind, length?: Probation | null): number => (length === '14d' ? 5 : LEAD_DAYS[kind]);

/** Nothing is left to decide about a trial period or a term once somebody's last day is entered and not after it, or over. */
export const settledBy = (x: Pick<ContractDate, 'kind' | 'due'>, endDate: ISODate | null | undefined, today: ISODate): boolean => x.kind !== 'other' && !!endDate && (endDate <= x.due || endDate < today);

const inDays = (n: number) => (n === 0 ? 'heute' : n === 1 ? 'morgen' : `in ${n} Tagen`);
/** "Probezeit endet am 31.1.2027 (in 12 Tagen)" */
export function dateText(x: Pick<ContractDate, 'kind' | 'label' | 'due'>, today: ISODate, day: string): string {
  const left = diffDays(today, x.due);
  if (x.kind === 'other') return `${x.label}: ${day}${left < 0 ? ', schon vorbei' : ` (${inDays(left)})`}`;
  const what = x.kind === 'probation' ? 'Probezeit' : 'Befristung';
  return left < 0 ? `${what} war am ${day} zu Ende` : `${what} endet am ${day} (${inDays(left)})`;
}

/** What is asked before the end of a term is entered as the last day of work. */
export const leaveText = (names: string[], day: string): string =>
  `${names.length === 1 ? names[0] : `${names.length} Personen`}: Austritt am ${day} eintragen? Urlaub und Zeitkonto werden dann bis zu diesem Tag gerechnet. Ändern lässt sich das bei ${names.length === 1 ? 'der Person' : 'jeder Person'} unter „Stammdaten“.`;

/** Why it matters, for as long as something can be done about it. */
export function dateHints(dates: Array<Pick<ContractDate, 'kind' | 'due'>>, today: ISODate): string[] {
  return [
    ...(dates.some((d) => d.kind === 'probation' && d.due >= today) ? ['In der Probezeit können beide Seiten ohne Frist beenden, danach gelten andere Regeln.'] : []),
    ...(dates.some((d) => d.kind === 'fixed_term') ? ['Wird nach dem Ende einer Befristung einfach weitergearbeitet, gilt der Vertrag meist als unbefristet.'] : []),
  ];
}
