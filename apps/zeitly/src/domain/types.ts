import type { AccountBooking, OvertimeRules, Settlement } from './settlement';

/**
 * Fairhours domain types – shared between rules engine, DB layer and UI.
 * All durations are integer minutes. Dates are ISO calendar dates (YYYY-MM-DD) in the
 * organisation's time zone (Europe/Vienna); instants are ISO-8601 strings in UTC.
 */

export type Minutes = number;
export type ISODate = string; // YYYY-MM-DD
export type ISOInstant = string; // 2026-11-02T07:00:00.000Z

export type Role = 'owner' | 'admin' | 'manager' | 'payroll' | 'employee';

/** `ride` is travel without driving: as a passenger or by train. */
export type EntryType = 'work' | 'travel' | 'ride' | 'oncall';
export const ENTRY_TYPES = ['work', 'travel', 'ride', 'oncall'] as const satisfies readonly EntryType[];
export const isTravel = (type: EntryType): boolean => type === 'travel' || type === 'ride';
export type EntryLocation = 'office' | 'remote' | 'field' | `site:${string}`;
export type EntrySource = 'timer' | 'manual' | 'import' | 'correction' | 'plan';
export type EntryStatus = 'open' | 'submitted' | 'approved' | 'locked';

export type AbsenceType =
  | 'vacation' // Urlaub (UrlG)
  | 'sick' // Krankenstand (EFZG/AngG)
  | 'time_comp' // Zeitausgleich
  | 'special_leave' // Sonderurlaub / Dienstverhinderung (§ 8 Abs 3 AngG, § 1154b ABGB)
  | 'care_leave' // Pflegefreistellung (§ 16 UrlG)
  | 'training' // Fortbildung (bezahlt)
  | 'unpaid' // unbezahlter Urlaub / Karenz
  | 'bad_weather' // Schlechtwetter am Bau, in Stunden
  | 'other';

export type RecordMode = 'full' | 'duration_only'; // § 26 Abs 3 AZG

export interface OrgRules {
  /** Normalarbeitszeit pro Tag in Minuten (AZG § 3: 480). */
  normalDailyMinutes: number;
  /** Normalarbeitszeit pro Woche in Minuten (AZG § 3: 2400; viele KV 2310 = 38,5 h). */
  normalWeeklyMinutes: number;
  /** Höchstgrenze Tagesarbeitszeit (AZG § 9: 720). */
  maxDailyMinutes: number;
  /** Höchstgrenze Wochenarbeitszeit (AZG § 9: 3600). */
  maxWeeklyMinutes: number;
  /** Durchschnittliche Wochenarbeitszeit im 17-Wochen-Zeitraum (AZG § 9: 2880 = 48 h). */
  avgWeeklyMinutes17w: number;
  /** Ab welcher Tagesarbeitszeit eine Ruhepause nötig ist (AZG § 11: > 360). */
  breakAfterMinutes: number;
  /** Mindestdauer Ruhepause (AZG § 11: 30). */
  minBreakMinutes: number;
  /** Tägliche Ruhezeit (AZG § 12: 660 = 11 h). */
  minDailyRestMinutes: number;
  /** Wochenend-/Wochenruhe (ARG §§ 3, 4: 2160 = 36 h). */
  weeklyRestMinutes: number;
  /** Nachtarbeitsfenster für Auswertung (Standard 22:00–06:00). */
  nightStart: string; // HH:MM
  nightEnd: string; // HH:MM
  /** Hours in which overtime counts with 100 %, where the collective agreement names other ones than for night work; empty: the same. */
  overtimeNight?: { start: string; end: string } | null;
  /** Whether overtime at night, and on Sundays and public holidays, counts with 100 %; some collective agreements only know 50 %. Rules kept from before have neither: yes. */
  doubleAtNight?: boolean;
  doubleOnRestDays?: boolean;
  /** Tagesgrenze, ab der Stunden als Überstunden gelten (Standard = normalDailyMinutes, Gleitzeit oft 600). */
  overtimeThresholdDailyMinutes: number;
  /** Wochengrenze für Überstunden (Standard = normalWeeklyMinutes). */
  overtimeThresholdWeeklyMinutes: number;
  /** Vollzeit-Wochenstunden des Betriebs (Grenze Mehrarbeit → Überstunden bei Teilzeit, AZG § 19d). */
  fullTimeWeeklyMinutes: number;
  /** Where the collective agreement has a shorter week than the law: its surcharge for the hours up to 40 is smaller than the 25 % of § 19d (or none), or not. Until the company has said so they have no wage type of their own. */
  differenceSurcharge?: 'low' | 'high' | null;
  /** Rundung von Buchungen (0 = keine). */
  roundingMinutes: 0 | 1 | 5 | 10 | 15;
  /** Pausen sind durch Betriebsvereinbarung/schriftliche Vereinbarung fix geregelt (AZG § 26 Abs 5) → keine Pausenaufzeichnung nötig. */
  fixedBreakAgreement: boolean;
  /** Bei fehlender Pause > 6 h automatisch 30 min abziehen (nur mit fixedBreakAgreement sinnvoll; wird im Journal ausgewiesen). */
  autoBreakDeduction: boolean;
  /** Reisezeit zählt als Arbeitszeit (AZG § 20b) – Standard true, eigener Bucket im Export. */
  travelCountsAsWork: boolean;
  /** Der Kollektivvertrag erlaubt Rufbereitschaft an 30 Tagen in drei Monaten statt an 10 Tagen im Monat (AZG § 20a Abs 1). */
  oncallByQuarter: boolean;
  /** Gastgewerbe: ab 16 Jahren Arbeit bis 23 Uhr und an jedem zweiten Sonntag (KJBG §§ 17, 18). */
  youthHospitality: boolean;
  /** Mehrschichtiger Betrieb: ab 16 Jahren im wöchentlichen Wechsel Arbeit bis 22 Uhr (KJBG § 17 Abs 3). */
  youthShifts: boolean;
  /** Departments of kitchen and service in hotels and restaurants, or 'all': after a split shift eight hours of rest are enough (AZG § 12 Abs 2a). */
  splitRestFor: string[];
  /** Shops: after work on a Saturday after 13:00 the next Saturday is free, by the collective agreement. */
  freeSaturday: boolean;
  /** Farms: the limits of the Landarbeitsgesetz (§ 160 LAG 2021), and the peaks of the year (MM-DD) in which more is allowed; null: another trade. */
  farm?: { peaks: Array<{ from: string; to: string }> } | null;
  /** Arbeit am Wochenende ist für den Betrieb zulässig: geprüft wird die Wochenruhe an beliebigen Tagen (ARG § 4). */
  weekendWork: boolean;
  /** Gleitzeitperiode in Monaten ab Jänner (AZG § 4b Abs 3). */
  flexPeriodMonths: 1 | 3 | 6 | 12;
  /** Höchstes Guthaben und höchste Zeitschuld, die in die nächste Periode übertragen werden; null = nicht geprüft. */
  flexCreditMinutes: number | null;
  flexDebtMinutes: number | null;
  /** The hours in which people on flexitime choose when they begin and end (AZG § 4b Abs 3), HH:MM; an end of 00:00 is midnight. null: not checked. */
  flexFrame?: { start: string; end: string } | null;
  /** The hours in which they have to be at work, on these days of the week; null: none agreed. */
  flexCore?: { start: string; end: string; days: number[] } | null;
  /** Month with whose end the time is over that hours are averaged over (§ 4 Abs 6 AZG), once a year; null: not watched. */
  averagingEndMonth?: number | null;
  /** Zusätzliche betriebliche Feiertage/Halbtage, MM-DD → Faktor (1 = frei, 0.5 = halber Tag). */
  extraHolidays: Record<string, number>;
  /** Standard-Arbeitstage ISO (1 = Mo … 7 = So). */
  defaultWorkDays: number[];
  /** Usual hours of each of these days, when they are not equally long; for new people with the usual week. */
  defaultDayHours?: Partial<Record<number, number>> | null;
  /** New people work on changing days: their hours of a day come from the published roster. */
  defaultByRoster: boolean;
  /** Vacation of the year somebody is hired in: the whole of it, or a twelfth per month begun when the waiting time of six months is not over by New Year (§ 2 Abs 4 UrlG). */
  firstYearVacation: 'full' | 'months';
  /** Overtime is settled every month: paid, or kept as time with its surcharge. null: it is reported and stays in the account as well. */
  overtimeAccount?: OvertimeRules | null;
  /** First month ("2027-01") from which work on public holidays is paid (§ 9 Abs 5 ARG); null: it stays in the account as time. */
  holidayPayFrom?: string | null;
  /** Zeitzone des Betriebs. */
  timeZone: string;
}

export const DEFAULT_RULES: OrgRules = {
  normalDailyMinutes: 480,
  normalWeeklyMinutes: 2400,
  maxDailyMinutes: 720,
  maxWeeklyMinutes: 3600,
  avgWeeklyMinutes17w: 2880,
  breakAfterMinutes: 360,
  minBreakMinutes: 30,
  minDailyRestMinutes: 660,
  weeklyRestMinutes: 2160,
  nightStart: '22:00',
  nightEnd: '06:00',
  overtimeNight: null,
  doubleAtNight: true,
  doubleOnRestDays: true,
  overtimeThresholdDailyMinutes: 480,
  overtimeThresholdWeeklyMinutes: 2400,
  fullTimeWeeklyMinutes: 2400,
  differenceSurcharge: null,
  roundingMinutes: 0,
  fixedBreakAgreement: false,
  autoBreakDeduction: false,
  travelCountsAsWork: true,
  oncallByQuarter: false,
  youthHospitality: false,
  youthShifts: false,
  splitRestFor: [],
  freeSaturday: false,
  farm: null,
  weekendWork: false,
  flexPeriodMonths: 12,
  flexCreditMinutes: null,
  flexDebtMinutes: null,
  flexFrame: null,
  flexCore: null,
  averagingEndMonth: null,
  extraHolidays: { '12-24': 0.5, '12-31': 0.5 },
  defaultWorkDays: [1, 2, 3, 4, 5],
  defaultDayHours: null,
  defaultByRoster: false,
  firstYearVacation: 'full',
  overtimeAccount: null,
  holidayPayFrom: null,
  timeZone: 'Europe/Vienna',
};

export interface TwoWeeks {
  since: ISODate;
  first: Partial<Record<number, number>>;
  second: Partial<Record<number, number>>;
}

/** What a change of contract can alter from one day to the next. */
export type ContractTerms = Pick<Employment, 'weeklyMinutes' | 'workDays' | 'dailyPattern' | 'weeks' | 'gleitzeit' | 'allIn' | 'targetMode' | 'readinessWeekMinutes' | 'averagingWeekMinutes'> & Partial<Pick<Employment, 'vacationDaysPerYear'>>;

/**
 * The contract of a person. Hours, work days and the other ContractTerms are those entered last; `earlier` holds the
 * ones before. Read them with contractOn(employment, day), never directly, when the day matters.
 */
export interface Employment {
  /** Contracts before, the oldest first, each with its last day. */
  earlier?: Array<ContractTerms & { until: ISODate }>;
  /** Vertragliche Wochenarbeitszeit in Minuten. */
  weeklyMinutes: number;
  /** Arbeitstage ISO 1..7. */
  workDays: number[];
  /** Optionales Tagesmuster (Minuten je ISO-Wochentag), überschreibt gleichmäßige Verteilung. */
  dailyPattern?: Partial<Record<number, number>>;
  /**
   * Two weeks in turn, such as every other Friday off: the hours of each day, free days are missing. `since` is the
   * Monday of a first one. `weeklyMinutes` is then the average and `workDays` are the days of both.
   */
  weeks?: TwoWeeks;
  recordMode: RecordMode;
  /** Works in kitchen or service with split shifts; comes from the department, see `splitRestFor`. */
  splitRest?: boolean;
  /** Gleitzeitvereinbarung (AZG § 4b) – erlaubt 10 h Normalarbeitszeit. */
  gleitzeit: boolean;
  /** Work that is largely readiness, as for guards: by the collective agreement days of 12 hours and weeks up to this long are normal (§ 5 AZG). */
  readinessWeekMinutes?: number;
  /** Hours are averaged over up to a year (§ 4 Abs 6 AZG): by the collective agreement weeks up to this long are normal, what is more or less than the contract stays in the time account. */
  averagingWeekMinutes?: number;
  /** Urlaubsanspruch in Arbeitstagen pro Jahr (UrlG: 30 Werktage = 25 Arbeitstage bei 5-Tage-Woche). */
  vacationDaysPerYear: number;
  startDate?: ISODate;
  endDate?: ISODate | null;
  /** Earlier times with the company, each with the contract as it was on its last day; see `contractIn`. */
  stays?: Stay[];
  /** This is such an earlier time; never stored with the person. */
  former?: boolean;
  /** From when to when the other times were, for a contract that stands alone; never stored with the person. */
  besides?: Array<{ from: ISODate; to: ISODate | null }>;
  /**
   * First day of the time account ("Zeiterfassung ab"): no target before it, and earlier bookings do not change the
   * balance. Accounts created before this setting existed have none and count from the hire date.
   */
  trackingStart?: ISODate | null;
  /** false: no target, no account, not in team lists and exports (owners by default). */
  recordsTime?: boolean;
  /** Zeitkonto-Saldo zu Beginn der Nutzung (Minuten, kann negativ sein). */
  openingBalanceMinutes: number;
  /** Überstundenpauschale/All-in: Überstunden werden ausgewiesen, aber als abgegolten markiert. */
  allIn: boolean;
  /** What happens to overtime of this person when the company settles it monthly; empty: as the company does. */
  overtimeRule?: 'pay' | 'time' | null;
  /** Work on public holidays of this person where the company pays it; empty: as the company does, with all-in it stays time. */
  holidayRule?: 'pay' | 'time' | null;
  /** Vom AZG ausgenommen (z. B. leitende Angestellte, AZG § 1 Abs 2 Z 8) – Aufzeichnung ja, Grenzwert-Prüfung nein. */
  azgExempt?: boolean;
  /** Only for people under 18: until their 18th birthday the limits of the KJBG apply. */
  birthDate?: ISODate | null;
  /** Learns the trade of a baker: under 18 work may begin at 4:00 (KJBG § 17 Abs 5). */
  bakerApprentice?: boolean;
  /** Shops: has agreed in writing to work on every Saturday, see `freeSaturday`. */
  everySaturday?: boolean;
  /** Drives vehicles above 3.5 t: rest and breaks as in `driver.ts`. */
  euDriver?: boolean;
  /** Schriftliche Telearbeitsvereinbarung liegt vor (§ 2h AVRAG). */
  teleworkAgreement?: boolean;
  /** Soll-Ermittlung: aus Vertrag (gleichmäßig auf Arbeitstage) oder aus dem veröffentlichten Dienstplan. */
  targetMode?: 'contract' | 'plan';
  /** Kostensatz in EUR je Stunde inkl. Lohnnebenkosten – Grundlage für das Personalkosten-Budget im Dienstplan (nur für Admin/Inhaber sichtbar). */
  hourlyCost?: number | null;
  /** Customers pay the project's rate for apprentices and helpers, where it has one. */
  helper?: boolean;
  /** Steps in for every department: the open shifts of all of them can go to this person. */
  anyDepartment?: boolean;
  /** Hired by the day, "fallweise beschäftigt": each day is registered with the health insurance on its own. */
  casual?: boolean;
  /** A free contract or one for work (trainers, lecturers): paid for the hours, without a time account, extra hours or overtime. Somebody who is employed later enters anew. */
  freelance?: boolean;
  /** Veröffentlichte Schichten am Folgetag automatisch als Ist übernehmen, wenn nichts gestempelt wurde (Bestätigung beim Monatsabschluss). */
  autoAdoptPlan?: boolean;
  /** Not more than these minutes in a month, for somebody paid by the hour below the earnings limit (§ 5 Abs 2 ASVG). */
  maxMonthMinutes?: number | null;
}

/** A time with the company that is over. Hourly costs and the birthday are kept once, with the contract of today. */
export type Stay = Omit<Employment, 'stays' | 'former' | 'besides' | 'splitRest' | 'hourlyCost' | 'birthDate'>;

export const DEFAULT_EMPLOYMENT: Employment = {
  weeklyMinutes: 2400,
  workDays: [1, 2, 3, 4, 5],
  recordMode: 'full',
  gleitzeit: false,
  vacationDaysPerYear: 25,
  openingBalanceMinutes: 0,
  allIn: false,
};

/** One break with its times. */
export interface Break {
  start: ISOInstant;
  end: ISOInstant;
}

export interface TimeEntry {
  id: string;
  userId: string;
  date: ISODate;
  startAt: ISOInstant | null;
  endAt: ISOInstant | null;
  breakMinutes: number;
  /** The breaks behind breakMinutes; missing when only their length is on record. */
  breaks?: Break[] | null;
  /** Nur bei recordMode duration_only oder Importen ohne Uhrzeiten. */
  durationMinutes: number | null;
  type: EntryType;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
  source: EntrySource;
  status: EntryStatus;
}

export interface Absence {
  id: string;
  userId: string;
  dateFrom: ISODate;
  dateTo: ISODate;
  type: AbsenceType;
  /** 1 = ganzer Tag, 0.5 = halber Tag (nur bei eintägigen Abwesenheiten). */
  portion: 1 | 0.5;
  /** So many hours of the one day, in minutes; then the portion only says that it is a part. */
  minutes?: number | null;
  note: string | null;
  status: 'requested' | 'approved' | 'rejected';
}

export type ViolationCode =
  | 'DAILY_MAX_EXCEEDED'
  | 'NORMAL_DAILY_EXCEEDED'
  | 'BREAK_MISSING'
  | 'REST_TOO_SHORT'
  | 'SPLIT_REST'
  | 'WEEKLY_MAX_EXCEEDED'
  | 'AVG_17W_EXCEEDED'
  | 'WEEKEND_REST_SHORT'
  | 'REPLACEMENT_REST'
  | 'FREE_SATURDAY'
  | 'ONCALL_DAYS'
  | 'ONCALL_REST'
  | 'FLEX_CARRY'
  | 'FLEX_FRAME'
  | 'FLEX_CORE'
  | 'FLEX_AVERAGE'
  | 'YOUTH_DAILY'
  | 'YOUTH_WEEKLY'
  | 'YOUTH_BREAK'
  | 'YOUTH_REST'
  | 'YOUTH_NIGHT'
  | 'YOUTH_SUNDAY'
  | 'YOUTH_WEEK_REST'
  | 'SUNDAY_WORK'
  | 'HOLIDAY_WORK'
  | 'NIGHT_WORK'
  | 'ENTRY_OVERLAP'
  | 'ENTRY_OPEN'
  | 'ENTRY_ON_ABSENCE_DAY'
  | 'PLAN_ON_ABSENCE'
  | 'PLAN_OUTSIDE_CONTRACT'
  | 'PLAN_ON_WISH'
  | 'PLAN_UNQUALIFIED'
  | 'PLAN_MONTH_LIMIT'
  | 'DURATION_ONLY_WITHOUT_DURATION';

export type Severity = 'error' | 'warn' | 'info';

export interface Violation {
  code: ViolationCode;
  severity: Severity;
  date: ISODate;
  message: string;
  legalRef: string;
  minutes?: number;
  entryIds?: string[];
}

export interface DayResult {
  date: ISODate;
  weekday: number; // ISO 1..7
  isHoliday: boolean;
  holidayName?: string;
  holidayFactor: number; // 0..1
  isWorkDay: boolean;
  targetMinutes: number; // Soll
  workedMinutes: number; // Ist (inkl. Reisezeit wenn travelCountsAsWork)
  travelMinutes: number;
  rideMinutes?: number;
  oncallMinutes: number;
  breakMinutes: number;
  autoBreakMinutes: number;
  nightMinutes: number;
  creditMinutes: number; // Gutschrift durch Feiertag/Urlaub/Krankenstand etc.
  /** Work on this public holiday that is paid, so it does not count in the account. */
  holidayPaidMinutes?: number;
  timeCompMinutes: number; // Zeitausgleich-Verbrauch
  absenceType?: AbsenceType;
  absencePortion?: number;
  /** Before the first day of the time account, or no account at all: the day does not change the balance. */
  beforeAccount?: true;
  /** Only when there is more than one on the day, or one that takes some hours; the first one is absenceType. */
  absences?: Array<{ type: AbsenceType; portion: number; minutes?: number }>;
  /** Longer day that the contract or roster agrees on; overtime begins only after it. */
  agreedMinutes?: number;
  overtimeMinutes: number; // täglich ermittelte Überstunden (über Tagesgrenze)
  firstStart: ISOInstant | null;
  lastEnd: ISOInstant | null;
  locations: Partial<Record<EntryLocation, number>>;
  projects: Record<string, number>; // projectId|'none' → minutes
  entries: TimeEntry[];
  violations: Violation[];
}

export interface WeekResult {
  isoWeek: string; // 2026-W45
  workedMinutes: number;
  targetMinutes: number;
  overtimeMinutes: number; // wöchentlich zusätzlich (über Tages-ÜSt hinaus)
  violations: Violation[];
  /** There are shifts in this week, also on days off and in the other month. */
  roster?: true;
}

export interface PeriodSummary {
  userId: string;
  year: number;
  month: number; // 1..12
  from: ISODate;
  to: ISODate;
  days: DayResult[];
  weeks: WeekResult[];
  targetMinutes: number;
  workedMinutes: number;
  travelMinutes: number;
  /** Of the travel, what was no driving; missing when there was none. */
  rideMinutes?: number;
  oncallMinutes: number;
  creditMinutes: number;
  timeCompMinutes: number;
  balanceStartMinutes: number;
  balanceEndMinutes: number;
  /** In balanceStartMinutes enthalten: spätere Korrektur bereits abgeschlossener Vormonate (nur im ersten offenen Monat danach). */
  balanceCorrectionMinutes?: number;
  /** Überstunden gesamt (Tages- + Wochenmethode, ohne Doppelzählung). */
  overtimeMinutes: number;
  /** Mehrarbeit bei Teilzeit bis Vollzeitgrenze (AZG § 19d). */
  mehrarbeitMinutes: number;
  /** Part of it for which the collective agreement has a rule of its own: the difference between its week and the 40 hours of the law, see `differenceSurcharge`. */
  differenceMinutes?: number;
  /** Überstunden mit 100 %-Indikation (Nacht/Sonn-/Feiertag) – endgültige Zuschläge laut KV. */
  overtime100Minutes: number;
  overtime50Minutes: number;
  nightMinutes: number;
  sundayMinutes: number;
  holidayMinutes: number;
  /** Of these, paid on top of the holiday instead of standing in the account. */
  holidayPaidMinutes?: number;
  absenceDays: Record<AbsenceType, number>;
  /** Hours lost to the weather on building sites, paid at 60 %. */
  badWeatherMinutes?: number;
  holidayDays: number;
  remoteOnlyDays: number;
  workedDays: number;
  oncallDays: number;
  /** Hours the roster had planned beyond the contract; in a running week those already worked. They are in the target of their days, so the balance gets them back here. */
  rosterOverMinutes?: number;
  /** Of these what counts by yesterday evening, where that differs. */
  rosterOverToDate?: number;
  /** What becomes of the overtime, for companies that settle it monthly. Part of balanceEndMinutes, like the bookings. */
  settlement?: Settlement;
  bookings?: AccountBooking[];
  /** Only when the contract changed from or to all-in within the month: overtime and extra hours that the salary covers. */
  allInOvertime?: { ot50: number; ot100: number; extra: number; /** part of `extra`, see `differenceMinutes` */ difference?: number };
  byProject: Record<string, number>;
  byLocation: Partial<Record<EntryLocation, number>>;
  violations: Violation[];
  errorCount: number;
  warnCount: number;
}

/** The hours up to 40 have a wage type of their own: a week between 35 and 40 hours, overtime from 40 on, and the company has said what they bring. */
export const hasDifference = (r: OrgRules): boolean =>
  !!r.differenceSurcharge && r.normalWeeklyMinutes >= 2100 && r.normalWeeklyMinutes < 2400 && r.fullTimeWeeklyMinutes === 2400 && r.overtimeThresholdWeeklyMinutes === 2400;
