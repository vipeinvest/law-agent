import type { Employment, Stay } from './types';

/** An earlier time with the company as a contract of its own. */
export const fromStay = (emp: Employment, stay: Stay): Employment => ({ ...stay, former: true, birthDate: emp.birthDate, hourlyCost: emp.hourlyCost });

/** The contract a month ("2027-03") belongs to: of an earlier time with the company up to the month it ended in, else today's. */
export function contractIn(emp: Employment, month: string): Employment {
  const stay = emp.stays?.find((x) => x.endDate!.slice(0, 7) >= month);
  return stay ? fromStay(emp, stay) : emp;
}
