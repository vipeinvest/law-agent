/**
 * Limits for people under 18 (KJBG). They take the place of those of the AZG and ARG, day by day until the 18th birthday.
 * What the law allows only under conditions the app cannot know (collective agreement, sector) is a warning that names
 * them; an error is what no exception covers.
 */
import type { Employment, ISODate, ISOInstant, OrgRules, TimeEntry, Violation, ViolationCode } from './types';
import { entryPauses, longestPause } from './pauses';
import { addDays, addYears, compareISODate, formatMinutes, isoWeekday, localDateTimeToInstant, minutesBetween, nightOverlapMinutes, toISODate, weekStart } from './time';

const birthday = (birth: ISODate, age: number): string => `${Number(birth.slice(0, 4)) + age}${birth.slice(4)}`;
export const isUnder = (emp: Pick<Employment, 'birthDate'>, date: ISODate, age: number): boolean => !!emp.birthDate && date < birthday(emp.birthDate, age);
/** The 18th birthday. */
export const adultOn = (birth: ISODate): ISODate => addYears(birth, 18);
export const isYouth = (emp: Pick<Employment, 'birthDate'>, date: ISODate): boolean => isUnder(emp, date, 18);

/** Findings of the rules for adults that say something else for people under 18. */
const FOR_ADULTS: ViolationCode[] = ['DAILY_MAX_EXCEEDED', 'NORMAL_DAILY_EXCEEDED', 'BREAK_MISSING', 'REST_TOO_SHORT', 'SPLIT_REST', 'REPLACEMENT_REST', 'WEEKLY_MAX_EXCEEDED', 'AVG_17W_EXCEEDED', 'WEEKEND_REST_SHORT', 'NIGHT_WORK'];
export const isForAdults = (v: Violation) => FOR_ADULTS.includes(v.code);

/** Rest between two days of work (KJBG § 16). */
export const youthRestMinutes = (emp: Pick<Employment, 'birthDate'>, date: ISODate): number => (isUnder(emp, date, 15) ? 840 : 720);

export interface YouthShift {
  date: ISODate;
  start: ISOInstant | null;
  end: ISOInstant | null;
  workedMinutes: number;
  /** Those that count as work. */
  bookings: TimeEntry[];
  /** With travel that does not count as work: it is no break either. */
  all: TimeEntry[];
}
export interface YouthWeek {
  days: Array<{ date: ISODate; workedMinutes: number; /** hours of the contract */ contractMinutes: number; /** vocational school, booked as training */ schoolMinutes: number }>;
}

const DAY = 480;
const DAY_SPREAD = 540;
const DAY_MOST = 570;
const WEEK = 2400;
const WEEK_MOST = 2880; // 45 h when spread differently, and 3 h for work before opening and after closing
const BREAK_AFTER = 270;
const BREAK = 30;
const BREAK_LATEST = 360;
const SHORT_WEEK_REST = 43 * 60;

export function youthFindings(emp: Employment, rules: OrgRules, tz: string, shifts: YouthShift[], timed: TimeEntry[], weeks: YouthWeek[], isHoliday: (d: ISODate) => boolean): { days: Violation[]; weeks: Violation[] } {
  const days: Violation[] = [];
  const add = (list: Violation[], code: ViolationCode, severity: Violation['severity'], date: ISODate, message: string, legalRef: string) => list.push({ code, severity, date, message, legalRef });
  /** Hotels and restaurants may employ people from 16 on until 23:00 and on Sundays. */
  const inHospitality = (d: ISODate) => !!rules.youthHospitality && !isUnder(emp, d, 16);
  /** Companies with several shifts may employ people from 16 on until 22:00, in turn week by week. */
  const inShifts = (d: ISODate) => !!rules.youthShifts && !inHospitality(d) && !isUnder(emp, d, 16);
  const lateWeeks = new Set(rules.youthShifts ? timed.filter((e) => nightOverlapMinutes(e.startAt!, e.endAt!, '20:00', '04:00', tz) > 0).map((e) => weekStart(e.date)) : []);
  let saidLate = '';
  /** Who learns the trade of a baker may do work that serves the training from 4:00 on, from 15 on. */
  const inBakery = (d: ISODate) => !!emp.bakerApprentice && !isUnder(emp, d, 15);
  const contract = new Map(weeks.flatMap((w) => w.days.map((d) => [d.date, d.contractMinutes] as const)));

  // calendar days with work
  const worked = new Set<ISODate>();
  for (const e of timed) for (let d = toISODate(e.startAt!, tz); localDateTimeToInstant(d, '00:00', tz) < e.endAt!; d = addDays(d, 1)) worked.add(d);
  const untimed = new Set(shifts.filter((s) => !s.start && s.workedMinutes > 0).map((s) => s.date));
  for (const d of untimed) worked.add(d);

  let prevEnd: ISOInstant | null = null;
  for (const s of [...shifts].sort((a, b) => (a.start ?? a.date).localeCompare(b.start ?? b.date))) {
    const youth = isYouth(emp, s.date);
    if (youth) {
      const hours = formatMinutes(s.workedMinutes);
      const most = isUnder(emp, s.date, 16) ? DAY_SPREAD : DAY_MOST;
      if (s.workedMinutes > most) add(days, 'YOUTH_DAILY', 'error', s.date, `Unter 18: ${hours} h an einem Tag, erlaubt sind höchstens ${formatMinutes(most)} h.`, 'KJBG §§ 11, 12');
      else if (s.workedMinutes > DAY_SPREAD) add(days, 'YOUTH_DAILY', 'warn', s.date, `Unter 18: ${hours} h an einem Tag. Mehr als 9 h sind nur mit unbedingt nötigen Vor- und Abschlussarbeiten erlaubt.`, 'KJBG § 12');
      else if (s.workedMinutes > Math.max(DAY, contract.get(s.date) ?? 0)) add(days, 'YOUTH_DAILY', 'warn', s.date, `Unter 18: ${hours} h an einem Tag. Mehr als 8 h sind nur erlaubt, wenn die Wochenstunden für längere Freizeit oder nach Kollektivvertrag anders verteilt sind.`, 'KJBG § 11');

      const pauses = entryPauses(s.all);
      if (s.workedMinutes > BREAK_AFTER && s.start && !rules.fixedBreakAgreement) {
        const first = pauses.find((p) => p.minutes >= BREAK);
        if (!first) add(days, 'YOUTH_BREAK', 'error', s.date, `Unter 18: Bei mehr als 4:30 h Arbeit ist eine Pause von mindestens 30 Minuten am Stück nötig (längste erfasste Pause: ${longestPause(s.all)} min).`, 'KJBG § 15');
        else if (first.start && pauses.every((p) => p.start) && workBefore(s.bookings, first.start) > BREAK_LATEST) add(days, 'YOUTH_BREAK', 'error', s.date, 'Unter 18: Die Pause muss spätestens nach 6 h Arbeit beginnen.', 'KJBG § 15');
      }

      let evening = 0;
      let early = 0;
      let deep = 0;
      let late = 0;
      for (const e of s.bookings.filter((x) => x.startAt && x.endAt)) {
        evening += nightOverlapMinutes(e.startAt!, e.endAt!, inHospitality(s.date) ? '23:00' : inShifts(s.date) ? '22:00' : '20:00', '04:00', tz);
        if (inShifts(s.date)) late += nightOverlapMinutes(e.startAt!, e.endAt!, '20:00', '22:00', tz);
        if (!inBakery(s.date)) early += nightOverlapMinutes(e.startAt!, e.endAt!, '04:00', '06:00', tz);
        deep += nightOverlapMinutes(e.startAt!, e.endAt!, '23:00', '04:00', tz);
      }
      if (deep > 0) add(days, 'YOUTH_NIGHT', 'error', s.date, 'Unter 18: Arbeit zwischen 23:00 und 4:00 Uhr ist grundsätzlich nicht erlaubt.', 'KJBG § 17');
      else if (evening > 0) add(days, 'YOUTH_NIGHT', 'warn', s.date, 'Unter 18: Arbeit zwischen 20:00 und 6:00 Uhr ist nur in Ausnahmen erlaubt, zum Beispiel ab 16 Jahren im Gastgewerbe bis 23:00 Uhr oder in Schichtbetrieben bis 22:00 Uhr.', 'KJBG § 17');
      else if (late > 0 && saidLate !== weekStart(s.date) && lateWeeks.has(addDays(weekStart(s.date), -7))) {
        saidLate = weekStart(s.date);
        add(days, 'YOUTH_NIGHT', 'warn', s.date, 'Unter 18: Auch in der Woche davor nach 20:00 Uhr gearbeitet. In Schichtbetrieben ist das ab 16 Jahren nur jede zweite Woche erlaubt.', 'KJBG § 17');
      } else if (early > 0) add(days, 'YOUTH_NIGHT', 'warn', s.date, 'Unter 18: Arbeit vor 6:00 Uhr ist nur in Ausnahmen erlaubt, zum Beispiel in der Lehre als Bäcker:in ab 4:00 Uhr.', 'KJBG § 17');

      if (s.start && prevEnd) {
        const rest = minutesBetween(prevEnd, s.start);
        const least = youthRestMinutes(emp, s.date);
        if (rest >= 0 && rest < least) add(days, 'YOUTH_REST', 'error', s.date, `Unter 18: Nur ${formatMinutes(rest)} h Ruhezeit seit dem Vortag (mindestens ${formatMinutes(least)} h).`, 'KJBG § 16');
      }
    }
    if (s.end && (!prevEnd || s.end > prevEnd)) prevEnd = s.end;
  }

  for (const d of [...worked].sort(compareISODate)) {
    if (!isYouth(emp, d) || (isoWeekday(d) !== 7 && !isHoliday(d))) continue;
    if (!inHospitality(d)) add(days, 'YOUTH_SUNDAY', 'warn', d, 'Unter 18: Arbeit an Sonn- und Feiertagen ist nur in Ausnahmen erlaubt, zum Beispiel im Gastgewerbe.', 'KJBG § 18');
    else if (isoWeekday(d) === 7 && worked.has(addDays(d, -7))) add(days, 'YOUTH_SUNDAY', 'warn', d, 'Unter 18: Auch am Sonntag davor gearbeitet. Jeder zweite Sonntag muss frei sein, außer der Kollektivvertrag erlaubt mehr.', 'KJBG § 18');
  }

  const ofWeeks: Violation[] = [];
  for (const w of weeks) {
    const monday = w.days[0].date;
    const sunday = addDays(monday, 6);
    // in the week of the 18th birthday the days before it count
    const minutes = w.days.filter((d) => isYouth(emp, d.date)).reduce((sum, d) => sum + d.workedMinutes + d.schoolMinutes, 0);
    if (minutes > WEEK_MOST) add(ofWeeks, 'YOUTH_WEEKLY', 'error', sunday, `Unter 18: ${formatMinutes(minutes)} h in der Woche samt Berufsschule, erlaubt sind höchstens ${formatMinutes(WEEK_MOST)} h.`, 'KJBG §§ 11, 12');
    else if (minutes > WEEK) add(ofWeeks, 'YOUTH_WEEKLY', 'warn', sunday, `Unter 18: ${formatMinutes(minutes)} h in der Woche samt Berufsschule. Mehr als 40 h sind nur erlaubt, wenn sie sich in anderen Wochen ausgleichen.`, 'KJBG § 11');

    if (!isYouth(emp, sunday) || !w.days.some((d) => worked.has(d.date))) continue;
    const free = (d: ISODate) => !worked.has(d) && !worked.has(addDays(d, 1));
    // two whole days: with the Sunday, in hotels and restaurants any two of the week
    if ([5, 6].some((i) => free(addDays(monday, i))) || (inHospitality(sunday) && [-1, 0, 1, 2, 3, 4].some((i) => free(addDays(monday, i))))) continue;
    const rest = worked.has(sunday) || nextTo(sunday, worked).some((d) => untimed.has(d)) ? 0 : restAround(sunday, timed, tz);
    if (rest >= SHORT_WEEK_REST) add(ofWeeks, 'YOUTH_WEEK_REST', 'info', sunday, `Unter 18: Wochenfreizeit von ${formatMinutes(rest)} h. Weniger als zwei ganze Tage sind nur mit Ausgleich oder nach Kollektivvertrag erlaubt.`, 'KJBG § 19');
    else add(ofWeeks, 'YOUTH_WEEK_REST', 'warn', sunday, inHospitality(sunday) ? 'Unter 18: Keine zwei zusammenhängenden freien Tage in dieser Woche.' : 'Unter 18: Keine zwei zusammenhängenden freien Tage mit dem Sonntag.', 'KJBG § 19');
  }
  return { days, weeks: ofWeeks };
}

/** Work done before this moment, without the breaks taken until then. */
function workBefore(bookings: TimeEntry[], until: ISOInstant): number {
  let minutes = 0;
  for (const e of bookings) {
    if (!e.startAt || !e.endAt || e.startAt >= until) continue;
    minutes += minutesBetween(e.startAt, e.endAt < until ? e.endAt : until);
    for (const b of e.breaks ?? []) if (b.start < until) minutes -= minutesBetween(b.start, b.end);
  }
  return minutes;
}

/** The next days with work before and after this one, looking three days back and ahead. */
const nextTo = (day: ISODate, worked: Set<ISODate>): ISODate[] => [-1, 1].flatMap((way) => [1, 2, 3].map((n) => addDays(day, way * n)).find((d) => worked.has(d)) ?? []);

/** Minutes without work around a free day, looking three days back and ahead. */
function restAround(day: ISODate, timed: TimeEntry[], tz: string): number {
  const [from, to] = [localDateTimeToInstant(day, '00:00', tz), localDateTimeToInstant(addDays(day, 1), '00:00', tz)];
  let [before, after] = [localDateTimeToInstant(addDays(day, -3), '00:00', tz), localDateTimeToInstant(addDays(day, 4), '00:00', tz)];
  for (const e of timed) {
    if (e.endAt! <= from && e.endAt! > before) before = e.endAt!;
    if (e.startAt! >= to && e.startAt! < after) after = e.startAt!;
  }
  return minutesBetween(before, after);
}
