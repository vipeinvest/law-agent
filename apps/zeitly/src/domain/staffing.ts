import { describeDays } from './contract';
import { addDays } from './time';
import type { ISODate } from './types';

/** How many people it takes somewhere at least, such as two in the shop from 9:00 or somebody at the gate around the clock. */
export interface StaffingRule {
  id: string;
  /** One of the two, or neither: then everybody counts. */
  departmentId: string | null;
  projectId: string | null;
  /** 1 = Monday */
  days: number[];
  /** on public holidays as well */
  holidays: boolean;
  start: string;
  /** not after the start: on the next day; the same time: around the clock */
  end: string;
  people: number;
  /** Only who has it counts; null: anybody. */
  qualificationId?: string | null;
  /** Its name, for the page. */
  qualification?: string | null;
}
/** One shift would fill it, for each of those who are missing. */
export interface StaffingGap {
  ruleId: string;
  date: ISODate;
  start: string;
  end: string;
  missing: number;
}

const DAY = 1440;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const clock = (m: number) => `${String(Math.floor((m % DAY) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
type Span = [from: number, to: number];
/** In minutes of the week, by the clock on the wall. */
const span = (day: number, start: string, end: string): Span => [day * DAY + minutes(start), day * DAY + minutes(end) + (end <= start ? DAY : 0)];

/** The hours of this week in which too few are planned. `shifts`: also those of the day before and after the week. */
export function staffingGaps(rule: StaffingRule, monday: ISODate, shifts: Array<{ date: ISODate; start: string; end: string }>, holidays: ReadonlySet<ISODate>): StaffingGap[] {
  const wanted = Array.from({ length: 7 }, (_, i) => i).filter((i) => rule.days.includes(i + 1) && (rule.holidays || !holidays.has(addDays(monday, i)))).map((i) => span(i, rule.start, rule.end));
  const dates = Array.from({ length: 9 }, (_, i) => addDays(monday, i - 1));
  const planned = shifts.filter((x) => dates.includes(x.date)).map((x) => span(dates.indexOf(x.date) - 1, x.start, x.end));
  const marks = [...new Set([...wanted, ...planned].flat())].sort((a, b) => a - b);
  const inside = (spans: Span[], from: number, to: number) => spans.filter((s) => s[0] <= from && s[1] >= to).length;
  const found = new Map<string, StaffingGap>();
  // person by person: a second one may be missing for longer than the first
  for (let n = 1; n <= rule.people; n++) {
    const open: Span[] = [];
    for (let i = 1; i < marks.length; i++) {
      const [from, to] = [marks[i - 1], marks[i]];
      if (!inside(wanted, from, to) || inside(planned, from, to) >= n) continue;
      const last = open[open.length - 1];
      if (last?.[1] === from) last[1] = to;
      else open.push([from, to]);
    }
    for (const [from, to] of open) {
      for (let at = from; at < to; at += DAY) {
        const gap = { ruleId: rule.id, date: addDays(monday, Math.floor(at / DAY)), start: clock(at), end: clock(Math.min(at + DAY, to)), missing: 1 };
        const key = `${gap.date} ${gap.start} ${gap.end}`;
        if (found.has(key)) found.get(key)!.missing++;
        else found.set(key, gap);
      }
    }
  }
  return [...found.keys()].sort().map((k) => found.get(k)!);
}

/** "1 Person mit „Erste Hilfe“" */
export const peopleText = (n: number, qualification?: string | null) => `${n === 1 ? '1 Person' : `${n} Personen`}${qualification ? ` mit „${qualification}“` : ''}`;

/** "Mo–Fr 09:00–18:00, 2 Personen" */
export function describeStaffing(r: StaffingRule): string {
  const all = r.days.length === 7;
  const time = r.start === r.end ? `rund um die Uhr${r.start === '00:00' ? '' : ` ab ${r.start}`}` : `${r.start}–${r.end}`;
  return [`${all ? 'täglich' : describeDays(r.days)} ${time}`, peopleText(r.people, r.qualification), !r.holidays && 'nicht an Feiertagen'].filter(Boolean).join(', ');
}

/** Nobody is asked to work for longer (§ 9 AZG). */
const LONGEST = 720;
export interface GapShift {
  date: ISODate;
  start: string;
  end: string;
  breakMinutes: number;
}
/** The shifts that fill a gap, as many as it takes and equally long. */
export function shiftsForGap(g: Pick<StaffingGap, 'date' | 'start' | 'end'>): GapShift[] {
  const [from, to] = span(0, g.start, g.end);
  const parts = Math.ceil((to - from) / LONGEST);
  const mark = (i: number) => (i === parts ? to : from + Math.round((((to - from) / parts) * i) / 5) * 5);
  return Array.from({ length: parts }, (_, i) => ({ date: addDays(g.date, Math.floor(mark(i) / DAY)), start: clock(mark(i)), end: clock(mark(i + 1)), breakMinutes: mark(i + 1) - mark(i) > 360 ? 30 : 0 }));
}
/** The same for many gaps: what has the same times for the same rule is one entry for several days. */
export function shiftsForGaps(gaps: StaffingGap[]): Array<Omit<GapShift, 'date'> & { ruleId: string; missing: number; dates: ISODate[] }> {
  // two gaps of a day can end up with the same times
  const each = new Map<string, GapShift & { ruleId: string; missing: number }>();
  for (const g of gaps) {
    for (const x of shiftsForGap(g)) {
      const key = [g.ruleId, x.date, x.start, x.end].join(' ');
      each.set(key, { ...x, ruleId: g.ruleId, missing: (each.get(key)?.missing ?? 0) + g.missing });
    }
  }
  const out = new Map<string, ReturnType<typeof shiftsForGaps>[number]>();
  for (const { date, ...x } of each.values()) {
    const key = [x.ruleId, x.start, x.end, x.missing].join(' ');
    if (out.has(key)) out.get(key)!.dates.push(date);
    else out.set(key, { ...x, dates: [date] });
  }
  return [...out.values()];
}

interface OpenThere {
  date: ISODate;
  start: string;
  end: string;
  projectId: string | null;
  /** the department it counts for */
  countsFor: string | null;
  needs: string[];
}
/** Open shifts that would fill the gap for one person if only they asked for the qualification; none when a part is missing. */
export function openForGap<T extends OpenThere>(g: Pick<StaffingGap, 'date' | 'start' | 'end'>, rule: StaffingRule, open: T[]): T[] {
  const q = rule.qualificationId;
  if (!q) return [];
  const here = open.filter((x) => !x.needs.includes(q) && (rule.projectId ? x.projectId === rule.projectId : !rule.departmentId || x.countsFor === rule.departmentId));
  const parts = shiftsForGap(g).map((p) => here.find((x) => x.date === p.date && x.start === p.start && x.end === p.end));
  return parts.every((x): x is T => !!x) ? (parts as T[]) : [];
}
