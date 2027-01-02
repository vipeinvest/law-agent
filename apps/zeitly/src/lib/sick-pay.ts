import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { sickPayDays, sickPayEnds, type SickPay, type SickSpan } from '@/domain/sick-pay';
import { sickLeaves } from '@/domain/sick-leave';
import { spells } from '@/domain/stays';
import { addDays, addYears, eachDay, monthRange } from '@/domain/time';
import type { Employment } from '@/domain/types';
import { daysOff } from './days-off';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { listOrgAbsences, listUsers } from './repo';
import { isStaff } from './sick-subsidy';

interface Ill {
  user: UserRow;
  emp: Employment & { startDate: string };
  sick: SickSpan[];
}

/** Everybody who is ill between two days, with the sick leaves that count for the same working years. */
async function illBetween(db: DbClient, org: OrgRow, from: string, to: string): Promise<{ people: Ill[]; isHoliday: (d: string) => boolean; isOff: (user: UserRow, d: string) => boolean }> {
  const first = addYears(from, -1);
  const [users, notes] = await Promise.all([listUsers(db, org.id, { includeInactive: true }), listOrgAbsences(db, org.id, first, to, 'approved').then((all) => all.filter((a) => a.type === 'sick'))]);
  const holidays = holidayMap(yearsInRange(first, addYears(to, 1)));
  const people = users.filter(isStaff).flatMap((user): Ill[] => {
    const all = spells(userEmployment(user, orgRules(org)));
    // each time with the company has working years of its own
    return all.flatMap((emp): Ill[] => {
      const last = emp.endDate ?? '9999-12-31';
      const start = all.length > 1 ? (emp.startDate ?? '') : '';
      const sick = notes.filter((n) => n.user_id === user.id && n.date_from <= last && n.date_to >= start).map((n) => ({ from: n.date_from > start ? n.date_from : start, to: n.date_to < last ? n.date_to : last, half: n.half_day }));
      // without the first day of work nobody knows for how long
      return emp.startDate && !emp.freelance && sick.some((s) => s.from <= to && s.to >= from) ? [{ user, emp: { ...emp, startDate: emp.startDate }, sick }] : [];
    });
  });
  const isOff = await daysOff(db, org, people.map((p) => p.user), first, to);
  return { people, isOff, isHoliday: (d) => !!holidays.get(d)?.statutory };
}

/** Where the calculation can be wrong; goes with every list of it. */
export const SICK_PAY_NOTE = 'Berechnet aus den Krankenständen seit Beginn des Arbeitsjahres, gezählt nach den Arbeitstagen im Vertrag, auch wenn der Dienstplan andere Tage vorsieht. Andere Grenzen gelten nach einem Arbeitsunfall, für Lehrlinge, bei anrechenbaren Vordienstzeiten und wenn statt des Arbeitsjahres das Kalenderjahr gilt. Endet das Dienstverhältnis im Krankenstand, kann das Entgelt darüber hinaus zustehen (§ 5 EFZG, § 9 AngG).';

/** Days of a month for which only half pay or none is owed. */
export interface SickPayPart {
  userId: string;
  pn: string;
  name: string;
  pay: Exclude<SickPay, 'full'>;
  from: string;
  to: string;
  /** Work days in it, 0.5 for half a day. */
  days: number;
}

export async function reducedSickPay(db: DbClient, org: OrgRow, year: number, month: number, userIds?: string[]): Promise<SickPayPart[]> {
  const { from, to } = monthRange(year, month);
  const { people, isHoliday, isOff } = await illBetween(db, org, from, to);
  return people.filter((p) => !userIds || userIds.includes(p.user.id)).flatMap(({ user, emp, sick }) => {
    const out: SickPayPart[] = [];
    let last: { pay: SickPay; date: string } | undefined;
    const ill = (d: string) => sick.some((s) => s.from <= d && s.to >= d);
    /** Whether somebody was at work between two days of illness. */
    const back = (a: string, b: string) => addDays(a, 1) < b && Array.from(eachDay(addDays(a, 1), addDays(b, -1))).some((d) => !ill(d) && !isOff(user, d));
    for (const [date, pay] of sickPayDays(emp, sick, isHoliday)) {
      if (date > to) break;
      if (date < from) continue;
      if (pay !== 'full') {
        if (!last || last.pay !== pay || back(last.date, date)) out.push({ userId: user.id, pn: user.personnel_no ?? '', name: user.name, pay, from: date, to: date, days: 0 });
        const part = out[out.length - 1];
        part.to = date;
        part.days += sick.some((s) => !s.half && s.from <= date && s.to >= date) ? 1 : 0.5;
      }
      last = { pay, date };
    }
    return out;
  });
}

/** Who is ill today, and from when on they would get half pay or none if it goes on. */
export async function sickPayAhead(db: DbClient, org: OrgRow, today: string): Promise<Array<{ userId: string; name: string; half: string | null; none: string | null }>> {
  const { people, isHoliday, isOff } = await illBetween(db, org, today, today);
  return people.map(({ user, emp, sick }) => {
    // reported in parts, it began with the first one
    const current = sickLeaves(sick.map((s) => ({ dateFrom: s.from, dateTo: s.to })), (d) => isOff(user, d)).find((s) => s.from <= today && s.to >= today)!;
    const ends = sickPayEnds(emp, sick, current, today, isHoliday);
    const last = emp.endDate ?? '9999-12-31';
    return { userId: user.id, name: user.name, half: ends.half && ends.half <= last ? ends.half : null, none: ends.none && ends.none <= last ? ends.none : null };
  });
}
