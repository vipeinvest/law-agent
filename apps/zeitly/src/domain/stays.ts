import type { Employment, ISODate, Stay } from './types';

/** From when to when the other times with the company were. */
const besides = (emp: Employment, own?: Stay): NonNullable<Employment['besides']> =>
  [...(emp.stays ?? []), ...(own ? [emp] : [])].filter((x) => x !== own).map((x) => ({ from: x.startDate ?? '', to: x.endDate ?? null }));

/** An earlier time with the company as a contract of its own. */
export const fromStay = (emp: Employment, stay: Stay): Employment => ({ ...stay, former: true, besides: besides(emp, stay), birthDate: emp.birthDate, hourlyCost: emp.hourlyCost, ...(emp.splitRest && { splitRest: true }) });

/** All times with the company, today's last, each as a contract of its own. */
export const spells = (emp: Employment): Employment[] => [...(emp.stays ?? []).map((x) => fromStay(emp, x)), emp];

/** The contract a day belongs to: of an earlier time with the company up to its last day, else today's. */
export function contractAt(emp: Employment, date: ISODate): Employment {
  const stay = emp.stays?.find((x) => x.endDate! >= date);
  return stay ? fromStay(emp, stay) : emp;
}
/** The same for a month ("2027-03"): one in which somebody left and none in which they left and came back. */
export function contractIn(emp: Employment, month: string): Employment {
  const stay = emp.stays?.find((x) => x.endDate!.slice(0, 7) >= month);
  return stay ? fromStay(emp, stay) : emp;
}

/** Whether somebody was with the company on one of these days, in whichever contract. */
export const employedWithin = (emp: Pick<Employment, 'startDate' | 'endDate' | 'stays'>, from: ISODate, to: ISODate): boolean =>
  [...(emp.stays ?? []), emp].some((x) => (x.startDate ?? '') <= to && (x.endDate ?? '9999') >= from);

/** A day of another time with the company, which has its own month and account. */
export const inOtherJob = (emp: Employment, date: ISODate): boolean => (emp.besides ?? (emp.stays ? besides(emp) : [])).some((x) => x.from <= date && (x.to ?? '9999') >= date);

/** For a month that is stored: what belongs to other times with the company is no part of it, only when they were. */
export function withoutStays(emp: Employment): Employment {
  const { stays, ...out } = emp;
  return stays?.length ? { ...out, besides: besides(emp) } : out;
}

/** The account of a new job begins with it, also when its first day is put right: changes `next`. */
export function moveAccount(before: Partial<Employment> | null | undefined, next: { startDate?: ISODate | null; trackingStart?: ISODate | null }): void {
  if (before?.stays?.length && before.trackingStart === before.startDate && next.trackingStart === before.trackingStart) next.trackingStart = next.startDate;
}
