import 'server-only';
import { plainWords } from '@/domain/names';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { parseEuro } from '@/domain/costs';
import { parseDays, parseHours } from '@/domain/hours';
import { CASUAL, isFree, isMarginal, isWageColumn, marginalMinutes } from '@/domain/employment-kind';
import { daysByNumber, halfDays, onlyWhenCalled, parseDayLengths, parseDayTimes, parseWorkDays, looseDays, saysNoDays, spanLength, twoLengths, weekInDays, weeksInTurn } from '@/domain/work-days';
import { mergeWeek, ownTable, timesAndWork, WEEK_HEADING } from '@/domain/week-grid';
import { addDays, addYears, formatMinutes, toISODate } from '@/domain/time';
import { isJob, jobColumns, jobNames, paperColumns, paperIn, paperName } from '@/domain/staff-papers';
import { READINESS_WEEK, describeDays, weekDaysOf } from '@/domain/contract';
import { fitsWeek, usualDayHours, type DayHours } from '@/domain/day-hours';
import { readPhone } from '@/domain/phone';
import type { Lang } from '@/i18n/core';
import { isFirstName } from '@/domain/first-names';
import { PROBATIONS, probationEnd, type Probation } from '@/domain/contract-dates';
import { DEFAULT_EMPLOYMENT, type Employment, type TwoWeeks } from '@/domain/types';
import { beginTurn, readTurn, startWith } from '@/domain/two-weeks';
import { onOwnDays, vacationUnclear, type VacationSaid } from '@/domain/vacation-basis';
import { isYouth } from '@/domain/youth';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { addDates } from './contract-dates';
import { fmtDate } from './format';
import { assertCanReturn, comeBack } from './stays';
import { settleSwaps } from './swap-end';
import { parseDate, parseHireDate, readDate } from './import-file';
import { inviteUntold } from './invite';
import { inTx } from './locks';
import { orgRules, userEmployment, type UserRow } from './org';
import { forLog } from './own-details';
import { listQualifications } from './qualifications';
import { plannedPeople } from './team';
import { assertRoom } from './trial';
import { SERVICE_YEARS } from './upcoming';
import { insertVacationBooking } from './vacation';
import type { ListedTime } from './week-from-list';

export const MAX_STAFF = 200;

const EVERYWHERE = /^(?:(?:alle|beide|mehrere|verschiedene)(?: (?:standorte|filialen|häuser|abteilungen|bereiche|teams|stationen|betriebe))?|überall|springer(?::?in)?)$/i;
export const STAFF_FIELDS = ['name', 'firstName', 'lastName', 'email', 'personnelNo', 'weeklyHours', 'workDays', 'startDate', 'probation', 'fixedTerm', 'allIn', 'vacationDays', 'vacationLeft', 'balance', 'department', 'manager', 'birthDate', 'phone', 'lang', 'hourlyCost'] as const;
export type StaffField = (typeof STAFF_FIELDS)[number];
export type StaffColumns = Partial<Record<StaffField, number | null>>;

const cells = z.array(z.string().max(500)).max(100);
export const tableSchema = z.object({ headers: cells, rows: z.array(cells).min(1).max(MAX_STAFF * 2) });
export const staffSchema = z.object({
  table: tableSchema,
  columns: z.object(Object.fromEntries(STAFF_FIELDS.map((f) => [f, z.number().int().min(0).nullable().optional()])) as Record<StaffField, z.ZodOptional<z.ZodNullable<z.ZodNumber>>>),
  /** Work days of those for whom the list names none: the same every week, or changing ones by the roster. */
  byRoster: z.boolean().optional(),
  workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((days) => [...new Set(days)].sort()).optional(),
  /** Hours of each day for people with the usual week; null: all days equally long. */
  dayHours: z.record(z.string().regex(/^[1-7]$/), z.number().int().min(1).max(720)).nullable().optional(),
  /** The time account begins on the first of this month: its days so far are still to be entered. */
  fromMonthStart: z.boolean().default(false),
  /** The days left are those of last year: what this year gives comes on top. */
  leftFromLastYear: z.boolean().default(false),
  /** What the days of vacation in the list are counted on; to be said where they can't be days of each person. */
  vacationBasis: z.union([z.literal('own'), z.literal(5), z.literal(6)]).optional(),
  /** The end of a fixed term is the last day of work as well, as with a season. */
  leaveAtTerm: z.boolean().default(false),
  /** Contracts of more than 40 hours are work with readiness, as for guards. */
  readiness: z.boolean().default(false),
  /** Those with the papers of a truck driver rest as EC 561/2006 says. */
  drivers: z.boolean().default(false),
  /** With a short and a long week in turn: whether this week is a long one. */
  longWeek: z.boolean().optional(),
  /** Columns with papers, or with the job, that become qualifications. */
  qualifications: z.array(z.number().int().min(0)).max(20).default([]),
  /** Indexes of lines that are not wanted. */
  skip: z.array(z.number().int().min(0)).max(MAX_STAFF * 2).default([]),
  dryRun: z.boolean().default(true),
  /** Mail with the way to sign in; never sent unless asked for. */
  invite: z.boolean().default(false),
});

export interface StaffRow {
  row: number;
  /** back: was there before, left, and begins again on a day after that. */
  state: 'new' | 'back' | 'exists' | 'error' | 'skipped';
  /** The last day of the time before. */
  left?: string;
  error?: string;
  /** What the problems are about, so that it can be corrected on the spot. */
  faults?: StaffField[];
  name: string;
  /** Empty: the person has no login and clocks at the shared tablet. */
  email: string;
  personnelNo: string | null;
  weeklyMinutes: number;
  /** The list says nothing about the hours. */
  usualHours: boolean;
  /** The times of the list, for a week of the roster. */
  times?: ListedTime[];
  /** What a plan says for somebody who is there and is no time: "Di Urlaub". */
  timesOpen?: string;
  /** The name of the account, where the list has a short one. */
  account?: string;
  /** Who it is, of those who are there and can be planned. */
  userId?: string;
  /** There, but without hours of their own, or deactivated. */
  notPlanned?: true;
  /** The list says which part of a full week it is, so the hours depend on how long that is in the company. */
  ofFull?: true;
  /** … and the times next to it only go with that share of 40 hours. */
  fitsForty?: true;
  workDays: number[];
  dayHours?: DayHours;
  /** A long and a short week in turn. */
  weeks?: TwoWeeks;
  /** … as in the last contract, so which one this is is known. */
  weeksKept?: true;
  byRoster: boolean;
  /** Work with readiness in the last contract: how long the normal week is. */
  readinessWeekMinutes?: number;
  /** Hired by the day: each day is registered on its own. */
  casual?: true;
  /** Marginally employed ("geringfügig"): the limit of hours in a month is for the company to enter. */
  marginal?: true;
  /** By a free contract or a contract for work. */
  free?: true;
  /** And how many minutes a month go with the hourly pay, where the list has it. The pay itself is not kept. */
  monthMinutes?: number;
  /** Drives trucks or buses, by the papers or the job. */
  driver?: true;
  startDate: string | null;
  /** Days ahead in the contract that somebody has to think of. */
  probation: string | null;
  fixedTerm: string | null;
  /** The salary covers what is worked beyond the contract. */
  allIn: boolean;
  /** Longer than half an hour: taken from the opening hours to come to the hours of the contract. */
  pause?: number;
  /** Days off that the list speaks of, to be entered once the person is there; without an end that has to be asked. */
  away?: { type: 'training' | 'unpaid'; from: string; to: string | null; weekdays?: number[] };
  /** Papers with the last day they are good for; null: without end. */
  qualifications?: Array<{ name: string; until: string | null }>;
  /** What stands there about them and is not taken over. */
  datesLeftOut?: string[];
  vacationDays: number;
  /** Days left today, this year's entitlement included; null when the list says nothing. */
  vacationLeft: number | null;
  /** The days a year as the list has them, where it has a number of days. */
  vacationSaid?: VacationSaid;
  /** The list has the vacation in hours; here it is in days, each as long as a day of this person. */
  vacationInHours?: true;
  openingBalanceMinutes: number;
  department: string | null;
  /** What the list says instead of a department, "beide" or "Springer": the person steps in at all of them. */
  everywhere?: string;
  /** Only of people under 18: their hours have rules of their own. Older ones are not kept. */
  birthDate: string | null;
  phone: string | null;
  /** What stands in the list as a number but can't be dialled. */
  phoneUnread?: string;
  /** EUR per hour with what the employer pays on top; null = not known. */
  hourlyCost: number | null;
  /** Who leads them, by name; somebody we have or of this list. */
  lead?: string;
  /** How many new people of the list this one leads. */
  leads?: number;
  /** What is still to be done about it. */
  leadNote?: string;
  /** What the person reads the app and its mails in; null = as chosen at the login. */
  lang: Lang | null;
  /** What stands there and is none of the languages of the app, or several. */
  langUnknown?: string;
  /** The list calls this person an apprentice, but nothing says how old they are. */
  ageUnknown?: boolean;
}

/** The column for the superior. Also jobs: "Bert Bauer; Objektleiter" is a person, so these words alone make no headings. */
const LEADS = /vorgesetzt|führungskraft|vorarbeiter|(team|objekt|abteilungs|bereichs|filial|betriebs|gruppen|schicht)-?leit(er|ung)/;
const isLeadWord = (h: string) => LEADS.test(h.toLowerCase());

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const WEEKDAY = /^(mo|di|mi|do|fr|sa|so|(mon|diens|donners|frei|sams|sonn)tag|mittwoch)\.?$/;
/** Hours or money, but not the hours of a week. */
const OTHER_HOURS = /^(\+ ?\/ ?[-–−]|±)|\burl\b|urlaub|über|^ü-?\.? ?std|^m-?\.? ?std|mehr|gut|plus|minus|saldo|lohn|gehalt|satz|€|eur|brutto|netto|verdienst|kosten|tag|tägl|monat|jahr|\bza\b|ausgleich|konto|offen|pause|krank|nacht|anmerk|bemerk|notiz|kommentar/;
const otherHours = (h: string) => WEEKDAY.test(h) || OTHER_HOURS.test(h);
const BOTH_NAMES = /(nach|familien|zu)name.*vorname|vorname.*(nach|familien|zu)name|\bname\b.*\bvorname|vor-? ?(und|u\.|&|\+|\/) ?(nach|zu|familien)name/;
const PHONE = /^(telefon|tel|handy|mobil|mobile|mobiltelefon|diensthandy|firmenhandy|diensttelefon|phone|rufnummer|(telefon|tel|handy|mobil|mobiltelefon)(nr|nummer))$/;
/** Nothing else in the heading: a number of the parents, of the company or for emergencies is only taken when somebody chooses the column, and "Stunden mobil" are hours. */
const isPhone = (h: string) => ((words) => words.some((w) => PHONE.test(w)) && words.every((w) => PHONE.test(w) || /^(nr|nummer|dienstlich|beruflich)$/.test(w)))(h.split(/[^\p{L}]+/u).filter(Boolean));
/** Which heading means what; the first entry of a field that fits a column wins. */
const NEEDLES: Array<[StaffField, (h: string) => boolean]> = (
  [
    // before all others: "E-Mail Vorgesetzte" is not the person's own
    ['manager', LEADS],
    ['email', /e-?mail/],
    ['phone', isPhone],
    // a mother tongue says something about the origin and is only taken when somebody chooses the column
    ['lang', /^((app|korrespondenz|kontakt)-?)?sprache( \((?!.*mutter).*\))?$|^language$/],
    ['birthDate', /^(?!.*(name|kind|partner|gatt|ehe|angehör)).*(geburtsda|geburtstag|^geb\.?( ?(am|datum|dat\.?))?$|geboren|birth)/],
    ['department', /^(?!.*(leit|nr|nummer)).*(abteilung|^bereich$|^team$|^partie$)/],
    ['department', /^(einsatz|arbeits)bereich$/],
    // shops are planned and counted like departments, unless the list has both
    ['department', /^(?!.*(leit|nr\b|nummer)).*(filiale|standort|betriebsstätte)/],
    ['name', BOTH_NAMES],
    ['firstName', /vorname|first ?name/],
    ['lastName', /nachname|familienname|zuname|last ?name/],
    // a wage is without what the employer pays on top, so it is only taken when somebody chooses the column
    ['hourlyCost', /^((interner? )?kostensatz|(lohn|personal)?kosten(?= ?(pro|je|\/)))( ?(pro|je|\/) ?(stunde|std\.?|h))?( ?[([]?(€|eur|euro)( ?(pro|je|\/) ?(stunde|std\.?|h))?[)\]]?)?$|^stundenkosten(satz)?\b/],
    ['personnelNo', /pers.*n(r|ummer|o)\b|personalnummer|^pnr|^nr\.?$|^nummer$|(mitarbeiter|dienstnehmer)-?n(r|ummer)/],
    ['weeklyHours', /^(?!über|mehr|gut|plus|minus|rest|offen).*(wochenst|wochenarbeitszeit|\bwo?\.?-? ?std|(stunden|std\.?|\bh) ?(\/|pro|je|p\.) ?wo?)/],
    ['weeklyHours', (h) => /stunden|(?<!\p{L})(std|h)(?!\p{L})/u.test(h) && !/\bkv\b/.test(h) && !otherHours(h)],
    ['weeklyHours', /ausmaß/],
    ['weeklyHours', /^(wochensoll|soll(?!.*(tag|monat|jahr)).*\bwo(che)?)\b/],
    // full-time by the collective agreement, unless something says what is agreed
    ['weeklyHours', (h) => /stunden|(?<!\p{L})std(?!\p{L})/u.test(h) && !otherHours(h)],
    ['workDays', /^(?!.*(urlaub|frei)).*(arbeitstage|wochentage|einsatztage|diensttage|^tage$)/],
    ['startDate', /eintritt/],
    ['startDate', /dienstantritt/],
    ['startDate', /^(?!.*(karenz|lehr|ausbildung|saldo|probe|urlaub)).*(beginn|start|seit)/],
    // what is left of last year only, or money, is neither the balance nor the yearly days
    ['vacationLeft', /^(?!.*(vorjahr|\bvj\b|alturlaub|anspruch|geld|entgelt)).*(rest.*urlaub|urlaub.*(rest|offen|saldo)|urlaubsstand|offen.*urlaub)/],
    ['vacationDays', /^(?!.*(vorjahr|\bvj\b|alturlaub|übertrag|rest|offen|saldo|geld|entgelt|verbrauch|genommen|konsum|geplant)).*urlaub/],
    ['balance', /^(?!.*urlaub).*(saldo|zeitkonto|übertrag|gutstunden|plusstunden)/],
    ['balance', /^(\+ ?\/ ?[-–−]|±|plus ?\/ ?minus)( ?(std|stunden|h)\b\.?)?$/],
    ['balance', /^((gleit)?zeit|stunden|std\.?|glz|za)?-?guthaben\b(?!.*(€|eur))|^(za|zeitausgleichs?)[- ]?(konto|stand)\b/],
    ['allIn', /^all[- ]?in\b/],
    ['name', /^(?!.*(firm|benutzer|user|login|vorgesetz|leit|kurz|bank)).*(name|mitarbeiter|person|dienstnehmer|arbeitnehmer|beschäftigte)/],
  ] as Array<[StaffField, RegExp | ((h: string) => boolean)]>
).map(([f, m]) => [f, m instanceof RegExp ? (h) => m.test(h) : m]);

const DAYS_A_WEEK = /^(?:tage|at) ?(?:\/|pro|je|p\.) ?wo(?:che|\.)?$/;
const HOURS = /\d ?(h|std|stunden?)\b/i;
const filledCells = (row: string[]) => row.map((c) => c.trim()).filter(Boolean);
/** Words of headings. A job ("Mitarbeiter Service", "Personalchef") or a name has others as well. */
const WORDS = /(name|namens?|nummer|sprache|telefon|handy|mobil|stunden|tage|urlaub|adresse|datum|ausmaß|anspruch|saldo|konto|guthaben|arbeitszeit)$|^(mitarbeiter|dienstnehmer|arbeitnehmer|beschäftigte|person)(in|innen|nen|n|r|en|s)?$|^(personal|pers|nr|no|pnr|e|e?mail|std|wo?std|wochenstd|h|wo|woche|eintritt|eintritts|beginn|dienstbeginn|start|seit|jahr|übertrag|stand|rest|offen|soll|und|u|pro|je|p|lt|laut|vertrag|in|am|ab|inkl|ohne|der|des|vor|nach|first|last|nur|dienstlich|privat|vollständige[rn]?|wöchentliche?|vereinbarte?|ma|kv|tatsächliche?|normal|aktuelle?)$|^(personal|pers|mitarbeiter|dienstnehmer)nr$|^(vorgesetzte[rn]?|führungskraft|(team|objekt|abteilungs|bereichs|filial|betriebs|gruppen|schicht)leit(er|ung))$/;
const SIDE = /^(abteilung|bereich|filiale|standort|team|gruppe|tätigkeit|funktion|position|beruf|anrede|titel|tel|handy|geb|lfd|status|firma|mobil)/;
const wordsOf = (h: string) => h.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
const isHeading = (h: string) => h === WEEK_HEADING || DATE_HEADING.test(h.trim()) || (!HOURS.test(h) && !/^(seit|ab|am) \d|^[^\d]*\b20\d\d$/i.test(h) && NEEDLES.some(([, fits]) => fits(h.toLowerCase())) && wordsOf(h).every((w) => WORDS.test(w)));

/** A heading with words of its own ("Std (Winter)"); says less than a real one, so it only counts in the first line. */
const mayBeHeading = (h: string) => !/\d/.test(h) && !isLeadWord(h) && !/^(mitarbeiter|dienstnehmer|arbeitnehmer|beschäftigte|personal)/i.test(h) && NEEDLES.some(([, fits]) => fits(h.toLowerCase())) && wordsOf(h).some((w) => WORDS.test(w));

/** Where "von" stands with "bis" next to it, -1 when nowhere. */
const fromTo = (cells: string[]) => cells.findIndex((c, i) => /^(von|ab|vom)$/i.test(c.trim()) && /^bis( zum)?$/i.test(cells[i + 1]?.trim() ?? ''));

/** How many headings a line has; 0 when it is a person: an address gives it away, a number next to a single one ("Paul Klein", "Mitarbeiter", 20), or that single one being the job. */
function headingsIn(row: string[]): number {
  const cells = filledCells(row);
  const found = cells.filter(isHeading);
  // "Name, von, bis" is nobody called Name
  if (found.length && fromTo(cells) >= 0) return found.length + 2;
  if (found.every(isLeadWord)) return 0;
  if (cells.some((h) => EMAIL.test(h)) || (found.length === 1 && cells.some((h) => /^[+-]?\d[\d.,:/]*$/.test(h)))) return 0;
  const job = found.length === 1 && /^(mitarbeiter|dienstnehmer|arbeitnehmer|beschäftigte|person)/i.test(found[0]) && !isHeading(cells[0]) && !SIDE.test(cells[0].toLowerCase());
  return job ? 0 : found.length;
}

const LAST_FIRST = /^(\s*)([\p{L}'’-]+(?: [\p{L}'’-]+)*), ?([\p{L}'’-]+(?: [\p{L}'’.-]+)?)(?=\s*(?:<|,|$))/u;
const BEHIND = /\s*<([^<>\s]+@[^<>\s]+)>\s*$/;
const DAYNAME = '(?:mo(?:ntag)?|di(?:enstag)?|mi(?:ttwoch)?|do(?:nnerstag)?|fr(?:eitag)?|sa(?:mstag)?|so(?:nntag)?)\\.?';
const DASHED_DAYS = new RegExp(`(?<![\\p{L}-])${DAYNAME}(?: [-–—] ${DAYNAME})+(?![\\p{L}-])`, 'giu');
const CLOCK = '\\d{1,2}[:.]\\d\\d(?: ?uhr)?|\\d{1,2} ?uhr';
/** "8:00 - 12:00", and "8 - 12" behind a day, but not the hours of the week behind a time. */
const DASHED_TIMES = new RegExp(`((?<![\\p{L}\\d.:,–-])(?:${CLOCK})|(?<=(?<!\\p{L})(?:${DAYNAME}|von):? )\\d{1,2}) [-–—] ((?:${CLOCK}|\\d{1,2})(?![.:,]?\\d|\\.| ?(?:h|std|stunden?)(?!\\p{L})))`, 'giu');
/** "Mo-Fr 9 - 15 h", and the other half of a day behind "8-12 und". */
const DAY_TIMES = new RegExp(`(?<=(?:(?<!\\p{L})${DAYNAME}|\\d-\\d{1,2}(?:[:.]\\d\\d)?(?: ?(?:und|u\\.|[,/&+])):?) ?)(\\d{1,2}(?:[:.]\\d\\d)?) [-–—] (\\d{1,2}(?:[:.]\\d\\d)?)(?![.:,]?\\d)(?: ?(?:uhr|h)(?!\\p{L}))?`, 'giu');
const dayTimes = (t: string) => t.replace(DAY_TIMES, (all, from: string, to: string) => (parseInt(to) <= 24 ? `${from}-${to}` : all));
/** The fields between the dashes; those of a stretch of days or hours do not separate. */
const dashed = (line: string) =>
  line
    .replace(DASHED_DAYS, (all) => ((days) => days.join(days.length > 2 ? ', ' : '-'))(all.split(/ [-–—] /)))
    .replace(DASHED_TIMES, '$1-$2')
    // once for each half of the day
    .replace(/^.*$/, (t) => dayTimes(dayTimes(t)))
    .split(/ [-–—|] /);
/** "Anna Huber, Küche - Service, 20 Std" has commas between its fields; "Huber, Anna - Küche - 20 Std" has not. */
function commasSeparate(line: string): boolean {
  const comma = line.search(/,(?!\d)|(?<!\d),/);
  if (comma < 0 || comma > line.search(/ [-–—|] /)) return false;
  const [name] = line.split(/ [-–—|] /);
  const [before, behind, ...more] = name.split(',').map((p) => p.trim());
  if (!behind || (more.length && !TITLES.test(name))) return true;
  // "Huber, Zsófia", "Anna Huber, MSc", "Anna Huber, anna@mail.at", but not "Anna Huber, Küche"
  return !(TITLES.test(name) || EMAIL.test(behind) || isFirstName(behind.split(' ')[0]) || (/^[\p{L}'’. -]+$/u.test(behind) && !before.split(' ').some(isFirstName)));
}
/** A table with "|" between its columns, as chats and notes have them. */
function withoutStrokes(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const rows = lines.filter((l) => l.includes('|'));
  // "Küche|Service" in a list with other signs between its columns
  const columns = (l: string) => l.replace(/^\s*\||\|\s*$/g, '').split('|').length;
  if (rows.length < 2 || rows.length * 2 <= lines.length || lines.some((l) => l.includes('\t')) || (rows.every((l) => l.includes(';')) && rows.every((l) => columns(l) < 3))) return text;
  const field = (c: string) => (/[;"]/.test(c) ? `"${c.trim().replace(/"/g, '""')}"` : c.trim());
  return lines.filter((l) => !/^[\s|:+=-]+$/.test(l)).map((l) => (l.includes('|') ? l.trim().replace(/^\||\|$/g, '').split('|').map(field).join(';') : field(l.replace(/^[\s#*]+|[\s*]+$/g, '')))).join('\n');
}
/**
 * A list typed by hand has commas that do not separate: "38,5 Std" and "Huber, Anna". Nothing is changed where the
 * fields are separated by something else, or below headings. "Anna, Küche" is somebody and their department: only a
 * known first name behind the comma turns the two round.
 */
export function handTyped(typed: string): string {
  const text = withoutStrokes(typed);
  const lines = text.split(/\r?\n/).map((l) => l.replace(/ {3,}/g, '  '));
  const used = lines.filter((l) => l.trim());
  if (!/[;\t"]/.test(text) && !used.some(commasSeparate)) {
    // "Anna Huber - Kassa - 20h - Mo - Fr": the last dash is one of the days
    const fields = used.map(dashed);
    if (used.length > 1 && fields[0].length > 2 && fields.every((f) => f.length === fields[0].length)) return fields.map((f) => f.join(';')).join('\n');
  }
  if (used.some((l) => /[;\t"]/.test(l)) || headingsIn((used[0] ?? '').split(',')) > 0) return text;
  const pairs = used.map((l) => LAST_FIRST.exec(l)).filter((m) => m && !TITLES.test(m[0].trim()));
  const known = (i: number) => pairs.filter((m) => isFirstName(m![i])).length;
  // every line has a surname in front, most of them of a single word
  const names = pairs.length === used.length && known(3) > known(2) && pairs.filter((m) => !m![2].includes(' ')).length * 2 > pairs.length;
  const turned = (l: string) => {
    const m = LAST_FIRST.exec(l);
    if (!m || TITLES.test(m[0].trim())) return l;
    return names || (BEHIND.test(l) && !m[2].includes(' ') && (isFirstName(m[3]) || !isFirstName(m[2]))) ? l.replace(LAST_FIRST, '$1$3 $2') : l;
  };
  const out = lines.map((l) => turned(l).replace(/(?<![\d.,])(\d{1,2}),(\d{1,2})(?= ?(?:h|std|stunden?)\b)/gi, '$1.$2').replace(/(, +)(\d{2}),(\d{1,2})(?=\s*(?:, |$))/g, '$1$2.$3'));
  // "Anna Huber, Verkauf <anna@firma.at>": the address is a field like the others
  return (out.every((l) => !l.trim() || (l.includes(',') && BEHIND.test(l))) ? out.map((l) => l.replace(BEHIND, ', $1')) : out).join('\n');
}

const TOTAL = /^((zwischen|gesamt|end)?summe|(ins)?gesamt|s u m m e)( \p{L}+)?:?$|^(total|gesamtstunden|(wochen)?stunden gesamt|durchschnitt|anzahl|ø|σ|∑):?$/iu;
/** "Summe", "Gesamt 2 Mitarbeiter", "Total Stunden", but not somebody called "Peter Total". */
function isTotal(text: string): boolean {
  if (TOTAL.test(text)) return true;
  const m = /^((?:zwischen|gesamt|end)?summe|(?:ins)?gesamt|total)(?!\p{L})(.*)$/iu.exec(text);
  return !!m && (!/^total/i.test(m[1]) || /\d/.test(m[2]) || wordsOf(m[2]).some((w) => WORDS.test(w)));
}
/** A line below the headings that is no person: a total, the name of a group, a note. */
function isAside(row: string[], full: boolean): boolean {
  const cells = filledCells(row);
  const words = cells.filter((c) => /[\p{L}σ∑]/iu.test(c));
  // a name next to it makes it a person: "Summe", "Eva"
  if (words.length && isTotal(words[0]) && (words.slice(1).every((w) => /\d/.test(w)) || /\d/.test(cells[cells.indexOf(words[0]) + 1] ?? ''))) return true;
  if (cells.length !== 1) return false;
  return !words.length || (!HOURS.test(cells[0]) && /^[*•]|:|^stand\b|^seite \d|\d{1,2}\.\d{1,2}\.|\b20\d\d\b/i.test(cells[0])) || (full && (!/[ ,]/.test(cells[0]) || /^(team|abteilung|bereich|filiale|standort|station|wohnbereich|etage|gruppe)\b|\b(alle|ohne|bitte|nur|mit|und|für|ist|sind)\b/i.test(cells[0])));
}

/** "detto", "w.o." or a quotation mark: the same as in the line above. */
const SAME = /^(?:detto|ditto|d[io]to|dto\.?|w\. ?o\.|s\. ?o\.|(?:wie|siehe) oben|[-–]? ?(?:"|''|[″〃„“”]) ?[-–]?)$/i;
/** Writes out what stands there for short: "detto", and "wie Huber" where one line alone has that name. */
function writtenOut(rows: string[][], skip: number[]): string[][] {
  const out = rows.map((r) => [...r]);
  out.forEach((r, i) => r.forEach((c, j) => {
    const text = c.trim();
    const like = /^(?:wie|siehe|s\.) (\p{L}+)$/iu.exec(text)?.[1].toLowerCase();
    if (SAME.test(text)) {
      const above = out.slice(0, i).filter((_, k) => !skip.includes(k)).at(-1)?.[j];
      if (above?.trim()) r[j] = above;
    } else if (like) {
      const named = rows.filter((x, k) => k !== i && !skip.includes(k) && x.some((y, n) => n !== j && y.toLowerCase().split(/[^\p{L}]+/u).includes(like)));
      if (named.length === 1 && named[0][j]?.trim() && !/^(wie|siehe|s\.) /i.test(named[0][j].trim()) && !SAME.test(named[0][j].trim())) r[j] = named[0][j];
    }
  }));
  return out;
}
/** "Monteur (ausgetr. 30.11.26)", or a day that is over below "Austritt". Somebody called Ausgetreten stays. */
function hasLeft(row: string[], headers: string[], today: string): boolean {
  return row.some((c, i) => {
    const text = c.trim();
    if (!/(?:^|[(,;:/–-] ?)ausge(?:tr(?:eten|\.)?|schieden)(?!\p{L})/iu.test(text) && !(/^(austritt|ausgetreten|ausgeschieden)/i.test(headers[i].trim()) && /\d/.test(text))) return false;
    const date = [...text.matchAll(DAY)].pop();
    const day = date ? readDate(date[0], 2000) : null;
    return day ? day < today : !date;
  });
}

export interface StaffTable {
  headers: string[];
  rows: string[][];
  /** Indexes of lines that do not look like a person. */
  skip: number[];
  /** Lines above the headings. */
  above: string[];
}

const IN_FRONT_OF_GROUP = /^(?:abteilung|abt\.|bereich|team|filiale|standort|station|gruppe)(?: ?[:–-] ?| )(?=\S)/i;
/** What companies call their departments; a single word may as well be a name. */
const DEPARTMENT = /empfang|rezeption|küche|service|^bar$|schank|theke|saal|restaurant|café|housekeeping|zimmer|etage|reinigung|abwasch|spüle|verwaltung|büro|office|buchhaltung|einkauf|verkauf|kass[ae]|lager|logistik|versand|zustellung|fuhrpark|produktion|fertigung|werkstatt|montage|technik|backstube|konditorei|feinkost|filiale|pflege|station|ambulanz|ordination|labor|therapie|wellness|^spa$|fitness|kurse|garten|krippe|kindergarten|hort|portier|security|außendienst|innendienst|marketing/i;
/** Kinds of contracts and remarks stand between the lines as well. */
const NO_DEPARTMENT = /^(?:name|namen?|aushilf|lehrling|vollzeit|teilzeit|geringf|stamm|mitarbeiter|personal|angestellt|arbeiter|urlaub|krank|springer|leasing|(?:früh|spät|nacht|tag)(?:dienst|schicht)?$)/i;
/** The department of each person by the lines between them, such as "Küche"; null when there are none. */
function groupsOf(rows: string[][], asides: number[], above: string[]): string[] | null {
  const named = (text: string) => ({ name: (/^\D*\d+$/.test(text) ? text : text.replace(IN_FRONT_OF_GROUP, '')).replace(/ ?:$/, '').trim(), sure: IN_FRONT_OF_GROUP.test(text) });
  const isGroup = (text: string) => ((g) => !!g.name && g.name.length <= 40 && !/\d{2}|[:;„]/.test(g.name) && !NO_DEPARTMENT.test(g.name) && !isTotal(text) && (g.sure || (!isFirstName(g.name) && !/\b(?:bitte|nur|ohne|alle)\b/i.test(g.name))))(named(text));
  const clear = (text: string) => isGroup(text) && (named(text).sure || DEPARTMENT.test(named(text).name));
  const last = above.at(-1) ?? '';
  const lines = new Map(asides.flatMap((i) => ((c) => (c.length === 1 && isGroup(c[0]) ? [[i, c[0]] as const] : []))(filledCells(rows[i]))));
  if (![...lines.values()].some(clear)) return null;
  let now = clear(last) ? named(last).name : '';
  return rows.map((_, i) => (lines.has(i) ? (now = named(lines.get(i)!).name) : now));
}
/** A cell merged over several people comes with the first of them only. */
function unmerged(headers: string[], rows: string[][], asides: number[]): string[][] {
  const at = headers.findIndex((h) => NEEDLES.some(([f, fits]) => f === 'department' && fits(h.trim().toLowerCase())));
  const people = rows.flatMap((r, i) => (asides.includes(i) ? [] : [r]));
  const names = people.map((r) => r[at]?.trim() ?? '').filter(Boolean);
  if (at < 0 || !people[0]?.[at]?.trim() || names.length < 2 || new Set(names).size < names.length || people.length < names.length * 2) return rows;
  let now = '';
  return rows.map((r, i) => (asides.includes(i) ? r : r.map((c, j) => (j === at ? (now = c.trim() || now) : c))));
}

/** The plan of a week has a column for each day: one with all of them instead. */
function withWeek(lines: string[][]): string[][] {
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const t = mergeWeek(lines[i], lines.slice(i + 1));
    // opening hours above the list of the people
    if (t.headers !== lines[i] && lines.slice(i + 1, i + 15).some((r) => headingsIn([...new Set(r.map((c) => c.trim()))]) > 1 && ownTable(lines[i], r))) return lines;
    if (t.headers !== lines[i]) return [...lines.slice(0, i), t.headers, ...t.rows];
  }
  return lines;
}

const DAY_MONTH = /^(\d{1,2})\.(\d{1,2})\.?$/;
/** "1.9." and "15.10." below "von" and "bis": in the year the title names, otherwise the next time that is not over. */
function withYears(headers: string[], rows: string[][], above: string[]): string[][] {
  const from = fromTo(headers);
  if (from < 0) return rows;
  const today = new Date().toISOString().slice(5, 10);
  const named = /(?<!\d)20\d\d(?!\d)/.exec(above.join(' '))?.[0];
  const thisYear = Number(named ?? new Date().getUTCFullYear());
  return rows.map((r) => {
    const [a, b] = [r[from], r[from + 1]].map((c) => DAY_MONTH.exec(c?.trim() ?? ''));
    if (!a || (!b && r[from + 1]?.trim())) return r;
    const [first, last] = [a, b ?? a].map((m) => `${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
    const turn = last < first; // over New Year
    const year = !named && !turn && last < today ? thisYear + 1 : thisYear;
    return r.map((c, i) => (i === from ? `${a[1]}.${a[2]}.${year}` : i === from + 1 && b ? `${b[1]}.${b[2]}.${year + (turn ? 1 : 0)}` : c));
  });
}

/** Headings and people of a list as it was pasted or read: without a title above and columns with nothing in them. */
export function staffTable(lines: string[][]): StaffTable {
  // a sheet names its empty headings itself
  const raw = withWeek(lines.map((r) => r.slice(0, 100).map((c) => (/^Spalte \d+$/.test(c.trim()) ? '' : c))));
  const top = raw.slice(0, 10).map(headingsIn);
  // the first line, unless the headings come after a title: a line of its own, or one with fewer of them
  const later = top.findIndex((n, i) => {
    const cells = filledCells(raw[i]);
    if (!i || !n || cells.filter((c) => isHeading(c) || /^(von|ab|vom|bis)$/i.test(c) || SIDE.test(c.toLowerCase())).length * 2 < cells.length) return false;
    const titles = raw.slice(0, i).every((x) => filledCells(x).length < 2);
    return (n > top[0] && (n > 1 || titles)) || (titles && cells.length > 1);
  });
  const first = filledCells(raw[0] ?? []);
  const headed = top[0] > 0 || (first.some(mayBeHeading) && !first.some((c) => /\d|@/.test(c)));
  const at = later > 0 ? later : headed ? 0 : -1;
  const people = raw.slice(at + 1).filter((r) => filledCells(r).length);
  const names = (at < 0 ? [] : raw[at]).map((h) => h.trim());
  const width = Math.max(names.length, ...people.map((r) => r.length), 0);
  const used = Array.from({ length: width }, (_, i) => i).filter((i) => names[i] || people.some((r) => r[i]?.trim()));
  // "Küche" alone in a line is a group where the others have more to say
  const more = people.filter((r) => filledCells(r).length > 1).length * 2 >= people.length;
  const headers = used.map((c, i) => names[c] || `Spalte ${i + 1}`);
  const asides = people.flatMap((r, i) => (isAside(r, more) ? [i] : []));
  const above = raw.slice(0, Math.max(at, 0)).map((r) => filledCells(r).join(' ')).filter(Boolean);
  const rows = withYears(headers, unmerged(headers, writtenOut(people.map((r) => used.map((c) => r[c] ?? '')), asides), asides), above);
  const groups = headers.some((h) => NEEDLES.some(([f, fits]) => f === 'department' && fits(h.toLowerCase()))) ? null : groupsOf(rows, asides, above);
  const today = new Date().toISOString().slice(0, 10);
  return {
    headers: groups ? [...headers, 'Abteilung'] : headers,
    rows: groups ? rows.map((r, i) => [...r, asides.includes(i) ? '' : groups[i]]) : rows,
    skip: rows.flatMap((r, i) => (asides.includes(i) || hasLeft(r, headers, today) ? [i] : [])),
    above: groups && groups[0] && !asides.includes(0) ? above.slice(0, -1) : above,
  };
}
/** The sheet with the people: the one with the most headings, otherwise the first. Numbers do not count: a list of contacts has several. */
export const staffSheet = (sheets: string[][][]): number => ((n) => n.indexOf(Math.max(...n)))(sheets.map((raw) => Math.max(0, ...raw.slice(0, 10).map((r) => headingsIn(r) && headingsIn(r.filter((h) => !isPhone(h.trim().toLowerCase())))))));

/** "März 2028" on a paper means all of that month. */
const paperEnd = (s: string): string | null => {
  const day = readDate(s, 2000);
  if (day) return day;
  const first = hireDate(s);
  if (!first) return null;
  const [y, m] = first.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
export const papersIn = (t: { headers: string[]; rows: string[][] }, columns: StaffColumns, skip: number[] = []): number[] =>
  paperColumns(t.headers, t.rows.filter((_, i) => !skip.includes(i)), new Set(Object.values(columns).filter((i): i is number => i != null)), paperEnd);
/** The columns with the job of each person. */
export const jobsIn = (t: { headers: string[]; rows: string[][] }, columns: StaffColumns, skip: number[] = []): number[] =>
  jobColumns(t.headers, t.rows.filter((_, i) => !skip.includes(i)), new Set(Object.values(columns).filter((i): i is number => i != null)));

const ABSENT = /abwesen|krank|karenz|kurs|seminar|schulung/i;
/** Who is away, on a course or has a paper from when to when: not when people begin and end to work here. */
function aboutAbsences(t: { above?: string[] }, heads: string[], rows: string[][]): boolean {
  const from = fromTo(heads);
  const said = (c: string) => /^(urlaub|za|zeitausgleich|krank(enstand)?|sonderurlaub|pflegefreistellung|karenz)$/i.test(c.trim());
  const long = (r: string[]) => from >= 0 && /^(anzahl )?tage$/.test(heads[from + 2] ?? '') && Number(r[from + 2]) > 7;
  return (
    heads.some((h) => ABSENT.test(h) || /grund|bildung|schein|bewilligung|titel|ausweis|schutz|^(art|typ)$/.test(h)) ||
    (from > 0 && /^urlaub/.test(heads[from - 1])) ||
    !!t.above?.some((x) => ABSENT.test(x) || /urlaub|zeitausgleich|dienstreise/i.test(x)) ||
    rows.some((r) => r.some(said) || long(r))
  );
}

/** `above`: the lines over the headings, which say what the list is about. */
export function guessColumns(t: { headers: string[]; rows: string[][]; skip?: number[]; above?: string[] }): StaffColumns {
  const out: StaffColumns = {};
  const taken = new Set<number>();
  const heads = t.headers.map((h) => h.trim().toLowerCase().replace(/(?<!\p{L})(rest)?url\b\.? ?/gu, '$1urlaub ').replace(/\banspr\b\.?/, 'anspruch').replace(/\s+/g, ' ').trim());
  const rows = t.rows.filter((_, i) => !t.skip?.includes(i));
  const take = (field: StaffField, i: number) => {
    if (i < 0 || out[field] != null) return;
    out[field] = i;
    taken.add(i);
  };
  const drop = (field: StaffField) => {
    taken.delete(out[field]!);
    delete out[field];
  };
  for (const [field, fits] of NEEDLES) take(field, heads.findIndex((h, i) => !taken.has(i) && fits(h)));
  const mostly = (i: number, fits: (cell: string) => boolean) => ((cells) => cells.length > 0 && cells.filter(fits).length * 2 >= cells.length)(rows.map((r) => filled(r[i])).filter(Boolean));
  // "Führungskraft: ja" says what somebody is, not who leads them
  if (out.manager != null && mostly(out.manager, (c) => /^(ja|nein|j|n|x)$/i.test(c))) drop('manager');
  take('email', heads.findIndex((_, i) => i !== out.manager && rows.some((r) => EMAIL.test((r[i] ?? '').trim()))));
  if (out.name == null && out.lastName == null) take('name', heads.findIndex((_, i) => !taken.has(i) && rows.every((r) => /\p{L}{2}/u.test(r[i] ?? ''))));
  if (out.firstName != null && out.lastName != null) out.name = null;
  // the days of a plan are the work days also where many are away
  if (out.workDays != null && heads[out.workDays] !== WEEK_HEADING.toLowerCase() && !mostly(out.workDays, (c) => (parseWorkDays(schoolDays(c)?.rest ?? c) ?? daysByNumber(c, true)) !== null || saysNoDays(c))) drop('workDays');
  // a social security number next to it, or only the day and month: nothing to go by
  // "Soll pro Woche: 5 Tage" are no hours
  if (out.weeklyHours != null && mostly(out.weeklyHours, (c) => /^[1-7] ?tage?$/i.test(c))) drop('weeklyHours');
  if (out.birthDate != null && !mostly(out.birthDate, (c) => birthDate(c) !== null)) drop('birthDate');
  // when work starts in the morning, and a phone number below "Nr."
  if (out.startDate != null && mostly(out.startDate, (c) => /^\d{1,2}:\d{2}/.test(c))) drop('startDate');
  // … or where
  if (out.startDate != null && /dienstantritt/.test(heads[out.startDate]) && !mostly(out.startDate, (c) => hireDate(c) !== null)) drop('startDate');
  if (out.personnelNo != null && /tel|handy|mobil|^nr\.?$|^nummer$/.test(heads[out.personnelNo]) && mostly(out.personnelNo, (c) => /^(\+|0[1-9])[\d /()-]{6,}$/.test(c))) drop('personnelNo');
  // groups of children or teams, unless it is how somebody is insured or paid
  const group = heads.indexOf('gruppe');
  const groups = group < 0 ? [] : rows.map((r) => filled(r[group])).filter(Boolean);
  if (new Set(groups).size < groups.length && groups.every((c) => /^\p{L}{3}/u.test(c) && parseWorkDays(c) === null && !saysNoDays(c) && !/^(?:(?:früh|spät|nacht|tag|zwischen)(?:dienst|schicht)?|(?:vor|nach)mittags?|abends?)$|^(?:ang\.|arb\.|arbeiter|angestellt|lehrling|vollzeit|teilzeit|gering|beschäftigungs|verwendungs|lohn|gehalt)/i.test(c))) take('department', group);
  // without a heading only what cannot be a date or a personnel number
  take('phone', heads.findIndex((h, i) => !taken.has(i) && /^spalte \d+$/.test(h) && mostly(i, (c) => /^(\+|0[1-9])[\d /()-]{6,}$/.test(c) && c.replace(/\D/g, '').length >= 9)));
  // "20 Std" are hours and "Mo-Fr" are days, unless the heading speaks of others
  take('weeklyHours', heads.findIndex((h, i) => !taken.has(i) && !otherHours(h) && rows.some((r) => HOURS.test(r[i] ?? '')) && mostly(i, (c) => weekHours(c) !== null)));
  const daysIn = (heading: RegExp, read: (c: string) => boolean) => heads.findIndex((h, i) => !taken.has(i) && heading.test(h) && !/frei|ruhe|putz|kürzel|geschlossen|urlaub|schul|liefer|notdienst|bereitschaft|zusatz|extra|journal/.test(h) && mostly(i, read));
  const hasDays = (c: string) => parseWorkDays(schoolDays(c)?.rest ?? c) !== null;
  const aboutElse = (c: string) => !!c && !hasDays(c) && !saysNoDays(c) && !/\d|(?<!\p{L})(?:mo|di|mi|do|fr|sa|so)(?!\p{L})/iu.test(c);
  const DAYS = /^spalte \d+$|^az$|tag|dienst|arbeit|wann|einsatz|woche|plan|zeit/;
  const columnsInTurn = [
    daysIn(DAYS, (c) => hasDays(c) && !looseDays(c)),
    // the one shift of each person, like "Nachtschicht", says nothing about the days
    daysIn(/schicht/, (c) => hasDays(c) && !/^(?:früh|spät|nacht|tag|nachmittags?)[ -]?(?:schicht|dienst)?$/i.test(c)),
    // only when on a day: it still says who works half days, unless it is about something else, like the kitchen
    ((i) => (rows.some((r) => aboutElse(filled(r[i]))) ? -1 : i))(daysIn(DAYS, (c) => (hasDays(c) && !looseDays(c)) || saysNoDays(c))),
    daysIn(DAYS, hasDays),
  ];
  take('workDays', columnsInTurn.find((i) => i >= 0) ?? -1);
  // only how many: where nothing says which
  take('workDays', heads.findIndex((h, i) => !taken.has(i) && DAYS_A_WEEK.test(h) && mostly(i, (c) => daysByNumber(c, true) !== null)));
  // days off taken or a yes stand below "ZA" as well; hours show by a sign or as a time of the clock
  take('balance', heads.findIndex((h, i) => !taken.has(i) && /^(za|zeitausgleich)$/.test(h) && rows.some((r) => /^[+-]\d|^\d+:\d\d$/.test(filled(r[i]))) && mostly(i, (c) => parseHours(c, { signed: true }) !== null)));
  // last of all, so that no other field loses its column; "ja" and "nein" are no day to go by
  const today = new Date().toISOString().slice(0, 10);
  const reads = (field: DateField, i: number, fits: (c: string) => boolean) => rows.some((r) => ((c) => fits(c) && !!contractDay(field, c, today, today))(filled(r[i])));
  for (const [field, fits] of DATE_COLUMNS) take(field, heads.findIndex((h, i) => !taken.has(i) && fits.test(h) && !OTHER_DATE.test(h) && reads(field, i, () => true)));
  // "von" and "bis" alone: the season of each person, unless the list is about something else
  if (!aboutAbsences(t, heads, rows)) {
    if (out.startDate == null) take('startDate', heads.findIndex((h, i) => !taken.has(i) && /^(von|ab|vom)$/.test(h) && mostly(i, (c) => hireDate(c) !== null)));
    // only right next to the first day: behind a permit or a probation it is their end
    const next = (out.startDate ?? -2) + 1;
    if (out.fixedTerm == null && !taken.has(next) && /^bis( zum)?$/.test(heads[next] ?? '') && reads('fixedTerm', next, () => true)) take('fixedTerm', next);
  }
  // one column for several things about the contract: "All-in", "befristet bis 30.9.2027"
  const mixed = heads.flatMap((h, i) => (!taken.has(i) && MIXED.test(h) && !OTHER_DATE.test(h) ? [i] : []));
  for (const [field, , said] of DATE_COLUMNS) if (out[field] == null) out[field] = mixed.find((i) => reads(field, i, (c) => said.test(c)));
  if (out.allIn == null) out.allIn = mixed.find((i) => rows.some((r) => ALL_IN.test(filled(r[i]))));
  for (const field of ['probation', 'fixedTerm', 'allIn'] as const) if (out[field] === undefined) delete out[field];
  return out;
}

/** What only drivers of trucks and buses have; "Fahrer" alone may be one of a small van. */
const TRUCK_PAPER = /fahrerkarte|kontrollgerätekarte|(?<!\p{L})(?:c|d|code) ?95(?!\d)/iu;
const TRUCK_JOB = /(?<!\p{L})(?:lkw|last(?:kraft)?wagen|sattel(?:zug|schlepper)?|fern(?:verkehrs?)?|(?:auto|omni|linien|reise|schul|stadt)?bus)[- ]?(?:fahrer|lenker|kraftfahrer)(?:in|:in|\*in|\/in)?(?!\p{L})|(?<!\p{L})(?:berufs)?kraftfahrer(?:in|:in)?(?!\p{L})/iu;
/** Somebody who only drives cars and vans; "Kraftfahrer Klasse B, C, E" also drives trucks. */
const ONLY_CARS = (said: string) => {
  // (m/w/d) is no class, and a small bus is driven like a car
  const job = said.replace(/(?<!\p{L})(?:[mwdfx](?:\s*[/|,]\s*[mwdfx])+|(?:kein|ohne|nicht)\w* lkw|(?:klein|mini)bus(?:se)?)(?!\p{L})/giu, '');
  return /(?<!\p{L})(?:pkw|(?:klasse|kat\.?) ?b)(?!\p{L})/iu.test(job) && !/lkw|last(?:kraft)?wagen|sattel|fern(?:verkehr|fahr)|bus(?:(?:fahrer|lenker)(?:in)?|se)?(?!\p{L})|(?<!\p{L})(?:c95|[cd]1?e?)(?!\p{L})/iu.test(job);
};
/** The paper is not there, or not yet. */
const NO_PAPER = /^(?:nein|n|no|0|✗|✘|❌|(?:noch )?(?:keine?r?|nicht)(?: .*)?|fehlt|beantragt|offen|ausständig)$/i;
const filled = (s: string | undefined) => (s && !/^[-–—\s]*$/.test(s) ? s.normalize('NFC').trim().replace(/\s+/g, ' ') : '');
/** Excel hands over 38.333333333 for a calculated cell. */
export const short = (s: string) => (/^[+-]?\d+[.,]\d{3,}$/.test(s) ? String(Math.round(Number(s.replace(',', '.')) * 100) / 100) : s);

/** How long the days are by the list: as it says, or from the times, with half an hour of break on days over six hours or without it. Between two parts of a day is the break. */
const lengthsOf = (text: string, pause: number, loose = false): DayHours | null => {
  const times = parseDayTimes(text, loose);
  return times ? Object.fromEntries(Object.entries(times).map(([d, x]) => [d, x.reduce((n, w) => n + spanLength(w), 0) - (x.length === 1 && spanLength(x[0]) > 360 ? pause : 0)])) : parseDayLengths(text, loose);
};
/** "Huber Franz" above "Kovács Gábor": known first names behind, and nobody the other way round. "Otto Franz" alone says nothing. */
function surnamesInFront(names: string[]): boolean {
  const pairs = names.map((n) => n.split(' ')).filter((w) => w.length === 2 && !w[0].endsWith(','));
  const way = (i: number) => pairs.filter((w) => isFirstName(w[i]) && !isFirstName(w[1 - i])).length;
  return way(0) === 0 && way(1) > 1 && way(1) * 2 >= pairs.length;
}
/** "Di-Sa, Berufsschule Mi", "Mo-Fr (Mi Berufsschule)": the days of school, and the text without them. Without days it is in weeks of its own. */
function schoolDays(text: string): { rest: string; days: number[] | null } | null {
  const after = /^(.+?)[\s,;(+]+(?:berufsschule|bs)\b[\s:]*(?:jeden |am |immer )?([^()]*?)\)?$/i.exec(text);
  const before = /^(.+?)[\s,;(+]+(\p{L}+\.?) (?:berufsschule|bs)\)?$/iu.exec(text);
  for (const m of [before, after]) {
    const days = m && parseWorkDays(m[2]);
    if (m && Array.isArray(days)) return { rest: m[1], days };
  }
  return after && /^(geblockt|block\p{L}*|im block|)$/iu.test(after[2]) ? { rest: after[1], days: null } : null;
}
/** The shifts that go with these times, days of the same times together. The break is for what lasts longer than six hours in one go. */
function listedTimes(text: string, pause: number): ListedTime[] | undefined {
  const out = new Map<string, ListedTime>();
  for (const [day, parts] of Object.entries(parseDayTimes(text) ?? {}))
    for (const x of parts) {
      const end = x.to === '24:00' ? '00:00' : x.to;
      const same = out.get(`${x.from} ${end}`) ?? { days: [], start: x.from, end, breakMinutes: parts.length === 1 && spanLength(x) > 360 ? Math.floor(pause) : 0 };
      out.set(`${x.from} ${end}`, { ...same, days: [...same.days, Number(day)] });
    }
  return out.size ? [...out.values()] : undefined;
}
const NEXT_DAY = new RegExp(`, (?=${DAYNAME}(?!\\p{L}))`, 'iu');
const ONE_DAY = new RegExp(`^(${DAYNAME}(?:-${DAYNAME})?) `, 'iu');
const DAY_OFF = new RegExp(`^(${DAYNAME}(?:-${DAYNAME})?) (?:urlaub|url\\.?|ul|krank(?:enstand)?|ks|za|zeitausgleich|feiertag|ft|pflegeurlaub|pflegefreistellung)$`, 'iu');
/** Days of a plan on which somebody is away would be days of work otherwise. */
function daysAway(text: string): { rest: string; days: number[] } | null {
  const parts = text.split(NEXT_DAY);
  const off = parts.filter((p) => DAY_OFF.test(p));
  return off.length ? { rest: parts.filter((p) => !off.includes(p)).join(', '), days: off.flatMap((p) => ((d) => (Array.isArray(d) ? d : []))(parseWorkDays(DAY_OFF.exec(p)![1]))) } : null;
}
/** The next plan of somebody who is there already: what has times, and the rest for a person to look at. */
function timesOf(text: string, isPlan: boolean): Pick<StaffRow, 'times' | 'timesOpen'> {
  const all = listedTimes(text, 30);
  if (all) return { times: all };
  // "8-12, 13-17" is one day
  const parts = text.split(NEXT_DAY);
  const times = listedTimes(parts.filter((p) => parseDayTimes(p)).join(', '), 30);
  return times ? { times, timesOpen: parts.filter((p) => !parseDayTimes(p)).join(', ') } : isPlan && text ? { timesOpen: text } : {};
}
const KIND = '(?:tz|teilzeit|vz|vollzeit|gfb?|geringf(?:ügig|\\.)?)(?:[ -]?beschäftigt)?\\.?';
const KIND_HOURS = '(\\d{1,2}(?:[.,]\\d{1,2})? ?(?:%|(?:h|std\\.?|stunden?)(?: ?(?:/|pro|je) ?wo(?:che|\\.)?)?))';
const WITH_KIND = new RegExp(`^(?:${KIND}[ ,:(/-]*${KIND_HOURS}\\)?|${KIND_HOURS}[ ,:(/-]*${KIND}\\)?)$`, 'i');
/** "TZ 30h" below "Anmeldung": the hours of the week, where no column has them. */
const hoursOfKind = (cells: string[]): string => cells.map((c) => WITH_KIND.exec(c)).map((m) => m?.[1] ?? m?.[2] ?? '').find(Boolean) ?? '';
/** Opening hours and the hours of the contract: what lies between them is the break of the days over six hours, if it can be one. In whole minutes, so that the week is as in the contract. */
function withBreak(text: string, weeklyMinutes: number): { hours: DayHours; pause: number } | null {
  const times = parseDayTimes(text);
  const hours = times && lengthsOf(text, 0);
  const long = hours ? Object.keys(hours).map(Number).filter((d) => times[d].length === 1 && hours[d]! > 360) : [];
  if (!hours || !long.length) return null;
  const over = Object.values(hours).reduce((n: number, m) => n + (m ?? 0), 0) - weeklyMinutes;
  const pause = over / long.length;
  if (pause < 30 || pause > 120) return null;
  long.forEach((d, i) => (hours[d]! -= Math.floor(pause) + (i >= long.length - (over % long.length) ? 1 : 0)));
  return { hours, pause: Math.round(pause) };
}

/** The part of a full week that a text speaks of: "50 %", "7/10 Dienst" in a pharmacy, "1/2 Stelle", "Vollzeit". Null where it is none, NaN where it makes no sense. */
function shareOfFull(s: string): number | null {
  if (/^(vollzeit|vz|vollbeschäftigt|voll)$/i.test(s)) return 1;
  const [, percent] = /^(\d{1,3}(?:[.,]\d+)?) ?%$/.exec(s) ?? [];
  const [, some, of] = /^(\d{1,2}) ?\/ ?(\d{1,2})(?:[ -]?(?:dienst|stelle|tel|vollzeit))?$/i.exec(s) ?? [];
  if (!percent && !some) return null;
  const share = percent ? Number(percent.replace(',', '.')) / 100 : Number(some) / Number(of);
  return share > 0 && share <= 1 ? share : NaN;
}
/** Hours of the week, also as "20 Std/Woche" or as a share of full-time work. */
function weekHours(s: string, full = 2400): number | null {
  if (onlyWhenCalled(s)) return 0;
  const share = shareOfFull(s);
  if (share !== null) return Math.round(full * share) || null;
  const n = parseHours(s.replace(/wochen(?=st)/i, '').replace(/ ?(?:\/|pro|je|p\.)? ?w(?:o(?:che)?|ö(?:ch(?:entl(?:ich)?)?)?)?\.?$/i, ''));
  return n !== null && n <= 3600 ? n : null;
}
/** Two digits stand for a year that is over: "48" is 1948. */
const birthDate = (s: string): string | null => ((d) => (d && d > new Date().toISOString().slice(0, 10) && !/\d{4}/.test(s) ? `${Number(d.slice(0, 4)) - 100}${d.slice(4)}` : d))(readDate(s, 1900));
const MONTH_NAMES = ['jän|jan', 'feb', 'mär|mrz|maer', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez'];
/** Many lists only know the month: "März 2021" or "03/2021" is its first day. */
function hireDate(s: string): string | null {
  const m = /^(?:(\d{1,2})[./ ]|(\p{L}+)\.? )(\d{4})$/u.exec(s);
  const month = m && (m[1] ? Number(m[1]) : MONTH_NAMES.findIndex((re) => new RegExp(`^(?:${re})`, 'i').test(m[2])) + 1);
  return parseHireDate(m ? `1.${month}.${m[3]}` : s);
}

type DateField = 'probation' | 'fixedTerm';
const DATE_COLUMNS: Array<[DateField, RegExp, RegExp]> = [
  ['probation', /probezeit|probemonat/, /^(in )?(der )?probezeit/i],
  ['fixedTerm', /befrist|saison-?ende|saison (bis|endet)|\bende (der )?saison|vertrags-?(ende|ablauf)|\bvertrag (bis|ende)\b|\bende (des )?(dienst|arbeits)?vertrag/, /^befrist/i],
];
/** Columns in which one cell speaks of the end and the next of the salary. */
const MIXED = /^spalte \d+$|vertrag|anmerk|bemerk|notiz|hinweis|entlohnung/;
/** "All-in", "unbefristet, All-in-Vertrag", but not "kein All-in". */
const ALL_IN = /(?:^|[,;/+]\s*)all[- ]?in(?:-?vertrag)?(?=$|\s*[,;/+(])/i;
/** When it began, what somebody earns in it, or something else about it. */
const OTHER_DATE = /beginn|start|seit|\b(von|ab|(?<!endet )am)\b|grund|gehalt|lohn|gespräch|kündigung|beurteil|feedback|letzte|vorige|frühere/;
/** Headings that nobody would write next to a person. "Befristet" and "Probezeit" alone are said about people as well. */
const DATE_HEADING = /^(probezeit|befristet|befristung|vertrag) bis( zum)?$|^(ende (der |des )?|bis ende )(probezeit|befristung|(dienst|arbeits)?vertrag(e?s)?)$|^(probezeit|vertrags)-?ende$|^vertragsablauf$/i;
const DAY = /\d{4}-\d{2}-\d{2}(?!\d)|(?<!\d)\d{1,2}([./])\d{1,2}\1(\d{4}|\d{2})(?!\d)/g;
const LENGTHS: Record<Probation, RegExp> = { '14d': /^(14 ?(tage?|t\.?)|(2|zwei) ?(wochen|wo\.?))$/, '1m': /^(1|ein) ?(monat|mon\.?|m)$/, '3m': /^(3|drei) ?(monate|mon\.?|m)$/ };

/** The day itself, or how long after the first one; null when there is none, undefined when nobody can tell. */
function contractDay(field: DateField, text: string, start: string | null, today: string): string | null | undefined {
  const s = text.toLowerCase().replace(/^(befristet|befristung|probezeit|probe|vertragsende)\b:? */, '');
  if (!text || /^(nein|keine?|unbefristet|ohne|n|no|0|vorbei|erledigt|beendet|abgelaufen)$/.test(s)) return null;
  const length = lengthOf(field, text);
  if (length) return start ? probationEnd(start, length) : undefined;
  // "September 2027" is all of it
  if (field === 'fixedTerm' && /^(?:\d{1,2}[./ ]|\p{L}+\.? )\d{4}$/u.test(s) && hireDate(s)) return paperEnd(s) ?? undefined;
  // "1.2.2027 - 31.8.2027" ends with the second one; "ab 1.2.2027" or "1.2.2027 + 6 Monate" is no end
  const last = [...s.matchAll(DAY)].pop();
  if (!last || !/^$|(\bbis( zum)?|[-–—]|\bende:?) *$/.test(s.slice(0, last.index)) || /^ *([-–—+]|bis|für)/.test(s.slice(last.index + last[0].length))) return undefined;
  const day = parseDate(last[0]);
  // "31.3.99" is not in 2099
  return day && day <= addDays(today, 3660) ? day : undefined;
}
const lengthOf = (field: DateField, text: string): Probation | undefined => {
  const s = text.toLowerCase().replace(/^probezeit\b:? */, '');
  return field === 'probation' ? PROBATIONS.find((p) => LENGTHS[p].test(s)) : undefined;
};

/** Excel takes away the zero or the plus in front. An unreadable number keeps nobody out. */
function listPhone(text: string): Pick<StaffRow, 'phone' | 'phoneUnread'> {
  const phone = text ? readPhone(text.replace(/^(?=6\d{7,}$)/, '0').replace(/^(?=43\d{8,}$|491[5-7]\d{8,9}$|36[237]0\d{7}$)/, '+')) : null;
  // of other numbers nobody can say what is missing in front
  return !text || (phone && /^\(?[+0]/.test(phone)) ? { phone } : { phone: null, phoneUnread: text };
}

const SPOKEN: Array<[Lang, RegExp]> = [
  ['de', /^(de|ger|deu|deutsch|german)$/],
  ['en', /^(en|eng|englisch|english)$/],
  ['bks', /^(bks|bs|hr|sr|bos|hrv|srp|bosnisch|kroatisch|serbisch|serbokroatisch|bosanski|hrvatski|srpski)$/],
  ['tr', /^(tr|tur|türkisch|tuerkisch|türkçe|turkish)$/],
  ['hu', /^(hu|hun|ungarisch|magyar|hungarian)$/],
  ['ro', /^(ro|ron|rum|rumänisch|rumaenisch|română|romana|romanian)$/],
];
/**
 * "Bosnisch/Kroatisch" is one of ours; with "Deutsch, Türkisch" nobody can say which one is meant. Region, level and
 * remarks do not count: "de-AT", "Deutsch B2", "Deutsch (Muttersprache)".
 */
function spoken(text: string): Pick<StaffRow, 'lang' | 'langUnknown'> {
  const ours = (w: string) => SPOKEN.find(([, re]) => re.test(w))?.[0];
  const words = (x: string) => x.split(/[^\p{L}]+/u).filter(Boolean);
  const plain = text.normalize('NFC').toLocaleLowerCase('de').trim().replace(/^([a-z]{2})[-_][a-z]{2}$/, '$1').replace(/serbo[- ]?kroat/g, 'serbokroat').replace(/(^|[^\p{L}])[abc][12](?![\p{L}\d])/gu, '$1');
  const remarks = (plain.match(/\([^)]*\)?/g) ?? []).flatMap(words).filter(ours);
  const found = new Set([...words(plain.replace(/\([^)]*\)?/g, ' ')), ...remarks].map(ours));
  const lang = found.size === 1 ? [...found][0] : undefined;
  return lang || !text ? { lang: lang ?? null } : { lang: null, langUnknown: text };
}

/** "Paul Klein, BA" is no surname followed by a first name. */
/** "Dr. Huber", but "Di Angelo" is a surname. */
const IN_FRONT = /^(?:(?:[Dd]r|[Mm]ag|[Ii]ng|[Dd]ipl|DI|[Pp]rof)\b[.()]*[ -]?(?:(?:[Ii]ng|[Mm]ed|[Ii]ur|[Pp]hil|[Tt]echn)\b\.? ?)*)+(?=\S)/;
const TITLES = /,(?: ?(?:dr|mag|ing|di|fh|dipl|ba|bsc|bed|msc|ma|mba|med|bakk|phd|ll\.?[bm]|jun|sen|jr|sr)\b[.()]*)+$/i;
type Known = Pick<UserRow, 'id' | 'name' | 'email' | 'role' | 'personnel_no' | 'active' | 'invited_at' | 'last_login_at' | 'employment'>;

/** "dzt. Karenz bis 15.3.2027", but nobody who stands in for somebody. */
const PARENTAL_LEAVE = /(?<!\p{L})(?:eltern)?karenz(?:iert)?(?!\p{L})/iu;
function parentalLeave(text: string): { from: string | null; to: string | null } | null {
  if (!PARENTAL_LEAVE.test(text)) return null;
  const dates = [...text.matchAll(/(ab|seit|vom?)?\s*(\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4}|\d{4}-\d\d-\d\d)/gi)].map((m) => ({ starts: !!m[1], date: readDate(m[2], 2000) }));
  const first = dates[0]?.starts || dates.length > 1 ? dates.shift()!.date : null;
  return { from: first, to: dates[0]?.date ?? null };
}
const APPRENTICE = /\blehrling(?!s\p{L})|\blehrjahr|\bauszubildende|\bazubi/iu;

/** A plan on the wall says "Anna", "Huber" or "Anna H."; the full name goes before. */
function meantBy(text: string, known: Known[]): Known[] {
  const words = plainWords(text).map((w) => w.replace(/\.$/, ''));
  const full = known.filter((u) => plainWords(u.name).join(' ') === words.join(' '));
  if (full.length || !words.some((w) => w.length > 1)) return full;
  // "Thomas" is not Peter Thomas
  if (words.length === 1 && isFirstName(words[0])) return known.filter((u) => plainWords(u.name)[0] === words[0]);
  // each word is another part of the name: "Maria M." is not Maria Huber
  return known.filter((u) => {
    const own = plainWords(u.name);
    return [...words].sort((a, b) => b.length - a.length).every((w) => ((at) => at >= 0 && own.splice(at, 1))(own.findIndex((x) => (w.length > 1 ? x === w : x.startsWith(w)))));
  });
}

function readRows(req: z.infer<typeof staffSchema>, known: Known[], today: string, defaults: Employment, usual: { defaultDayHours?: DayHours | null }, /** names of the departments there are, in small letters */ taken: Set<string>, /** names of the qualifications there are */ held: string[]): StaffRow[] {
  const { columns, table } = req;
  const skip = new Set(req.skip);
  const papers = [...new Set(req.qualifications)].filter((i) => !Object.values(columns).includes(i) && paperName(table.headers[i] ?? ''));
  const jobs = new Map(papers.filter((i) => isJob(table.headers[i])).map((i) => [i, jobNames(table.rows.map((r) => r[i] ?? ''), held)]));
  const heading = (f: StaffField) => (columns[f] == null ? '' : (table.headers[columns[f]!] ?? '').toLowerCase());
  // 100 and 50 below "Beschäftigungsausmaß" are percentages, also the 50
  const most = columns.weeklyHours == null ? 0 : Math.max(...table.rows.map((r, i) => (skip.has(i) ? 0 : Number((r[columns.weeklyHours!] ?? '').replace(',', '.')) || 0)));
  const inPercent = /%/.test(heading('weeklyHours')) && !/\d/.test(heading('weeklyHours')) ? true : /%|ausmaß/.test(heading('weeklyHours')) && most === 100;
  const lastFirst = /name.*vorname/.test(heading('name')) || surnamesInFront(req.table.rows.filter((_, i) => !skip.has(i)).map((c) => filled(c[columns.name ?? -1])));
  const emails = new Set<string>();
  const unreachable = new Set<string>(); // people of the list without an address, by name and number
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  // "Ing. Thomas Wagner" of the account is the "Thomas Wagner" of the list
  const sameName = (a: string, b: string) => plainWords(a).join(' ') === plainWords(b).join(' ');
  const numbers = new Map(known.filter((u) => u.personnel_no).map((u) => [u.personnel_no!.toLowerCase(), u.name]));
  const wage = table.headers.findIndex(isWageColumn);
  const isPlan = heading('workDays') === WEEK_HEADING.toLowerCase();
  const entered = new Set<string>();
  // whoever stands there with the full name is not meant by a short one
  const words = (text: string) => plainWords(text).sort().join(' ');
  const inList = new Set(table.rows.filter((_, i) => !skip.has(i)).map((r) => (['firstName', 'lastName', 'name'] as const).map((f) => filled(r[columns[f] ?? -1])).join(' ').trim().toLowerCase()));
  const inFull = !isPlan ? new Set<string>() : ((written) => new Set(known.filter((u) => written.has(words(u.name))).map((u) => u.id)))(new Set(table.rows.filter((_, i) => !skip.has(i)).map((r) => words((['firstName', 'lastName', 'name'] as const).map((f) => filled(r[columns[f] ?? -1])).join(' ')))));
  return table.rows.map((r, i): StaffRow => {
    const cell = (f: StaffField) => (columns[f] == null ? '' : filled(r[columns[f]!]));
    const [first, last] = [cell('firstName'), cell('lastName')];
    const written = cell('name') || last || first;
    // "Anna Huber anna@mail.at 20 Std" typed in one line on the phone
    const inName = columns.email == null || !cell('email') ? /[<([]?(?:mailto:)?([^\s<>()[\],;]+@[^\s<>()[\],;]+\.\p{L}{2,})[>)\]]?/iu.exec(written) : null;
    const single = inName ? written.replace(inName[0], ' ').replace(/\s+/g, ' ').replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '') : written;
    // "Petra Meier 20 Std" in a single column
    const withHours = columns.weeklyHours == null ? /^(.*?\p{L}\.?)[ ,(:–-]+(\d{1,2}(?:[.,:]\d{1,2})? ?(?:h|std|stunden?)\b[^)]*)\)?$/iu.exec(single) : null;
    // "Hr. Karl Binder"; "Herr Anna" is somebody called Herr
    const plain = withHours ? withHours[1] : single;
    // surnames in front: "Herr Huber Franz", but "Herr Anna Maria" is called Herr
    const mister = lastFirst || columns.lastName != null ? /^herrn? (?=(\S+?),? \S)/i.exec(plain) : null;
    const whole = (mister && !isFirstName(mister[1]) ? plain.slice(mister[0].length) : plain).replace(lastFirst ? /^(?:hr|fr)\. ?|^frau (?=\S+ \S)/i : /^(?:(?:hr|fr)\. ?|(?:herrn?|frau) (?=\S+ \S))/i, '');
    // "Huber, Anna", or "Huber Anna" below "Nachname Vorname"
    const swapped = (TITLES.test(whole) ? null : /^([^,]+), ?([^,]+)$/.exec(whole)) ?? (lastFirst ? /^(\S+) (\S+)$/.exec(whole) ?? ((m) => (m && isFirstName(m[2]) ? m : null))(/^(\S+) (\S+ \S+)$/.exec(whole)) : null);
    const title = swapped ? (IN_FRONT.exec(swapped[1])?.[0] ?? '') : '';
    const full = first && last ? `${first} ${written === last ? single : last}` : swapped ? `${title}${swapped[2]} ${swapped[1].slice(title.length)}` : first && !whole.toLowerCase().includes(first.toLowerCase()) ? `${first} ${whole}` : whole;
    const name = full.trim();
    if (skip.has(i)) return { row: i + 1, state: 'skipped', name: filledCells(r).join(' '), email: '', personnelNo: null, weeklyMinutes: 0, usualHours: true, workDays: [], byRoster: false, startDate: null, probation: null, fixedTerm: null, allIn: false, vacationDays: 0, vacationLeft: null, openingBalanceMinutes: 0, department: null, hourlyCost: null, phone: null, lang: null, birthDate: null };
    // somebody who is free all week works on the usual days
    if (isPlan && /^frei$/i.test(cell('workDays'))) r = r.map((c, j) => (j === columns.workDays ? '' : c));
    const school = schoolDays(cell('workDays'));
    if (school) r = r.map((c, j) => (j === columns.workDays ? school.rest : c));
    // "Traktor 6-19": the times count, and the work becomes the note of the shift
    const notes = new Map<number, string>();
    if (isPlan) {
      const cells = cell('workDays').split(NEXT_DAY).map((p) => {
        const day = ONE_DAY.exec(p);
        const on = day && parseWorkDays(day[1]);
        const found = Array.isArray(on) && !parseDayTimes(p) ? timesAndWork(p.slice(day![0].length)) : null;
        if (!found || !parseDayTimes(`${day![1]} ${found.times}`)) return p;
        for (const d of on as number[]) notes.set(d, found.work);
        return `${day![1]} ${found.times}`;
      });
      if (notes.size) r = r.map((c, j) => (j === columns.workDays ? cells.join(', ') : c));
    }
    const withNotes = (list: ListedTime[]): ListedTime[] => list.flatMap((t) => [...new Set(t.days.map((d) => notes.get(d)))].map((note) => ({ ...t, days: t.days.filter((d) => notes.get(d) === note), ...(note && { note }) })));
    const planned = cell('workDays');
    const off = isPlan ? daysAway(planned) : null;
    if (off) r = r.map((c, j) => (j === columns.workDays ? off.rest : c));
    // a remark on a day keeps nobody out: the other days say enough
    const parts = isPlan ? cell('workDays').split(NEXT_DAY) : [];
    const remarks = parts.some((p) => parseDayTimes(p)) ? parts.filter((p) => !parseDayTimes(p) && ONE_DAY.test(p)) : [];
    if (remarks.length) r = r.map((c, j) => (j === columns.workDays ? parts.filter((p) => !remarks.includes(p)).join(', ') : c));
    const worksOn = ((d): number[] => (Array.isArray(d) ? d : []))(parseWorkDays(cell('workDays')));
    /** Days as long as the others, without a time in the list. Vacation over the weekend makes nobody work seven days. */
    const untimed = [...(school?.days ?? []), ...remarks.flatMap((p) => ((d) => (Array.isArray(d) ? d : []))(parseWorkDays(ONE_DAY.exec(p)![1])))];
    for (const d of [...(off?.days ?? [])].sort()) if (!worksOn.includes(d) && !untimed.includes(d) && new Set([...worksOn, ...untimed]).size < 5) untimed.push(d);
    const email = (cell('email') || inName?.[1] || '').replace(/^mailto:/i, '').toLowerCase();
    const errors: string[] = [];
    const faults: StaffField[] = [];
    const wrong = (f: StaffField, message: string) => {
      errors.push(message);
      // without a column of its own it can only be put right next to the name
      faults.push(columns[f] != null ? f : columns.name != null ? 'name' : 'lastName');
    };
    const read = <T>(f: StaffField, fallback: T, parse: (s: string) => T | null, message: string, text = cell(f)): T => {
      if (!text) return fallback;
      const value = parse(f === 'startDate' ? text : short(text)); // 03.2021 is a month
      if (value === null) wrong(f, `${message} („${text}“)`);
      return value ?? fallback;
    };
    if (!name) wrong('name', 'Name fehlt');
    else if (name.length > 120) wrong('name', 'Name ist zu lang');
    else if (columns.weeklyHours == null && /\d/.test(name)) wrong('name', 'Im Namen steht eine Zahl. Sind es die Wochenstunden, schreib sie als „20 Std“ dahinter');
    if (email && (!EMAIL.test(email) || email.length > 200)) wrong('email', 'E-Mail ist ungültig');
    else if (emails.has(email)) wrong('email', 'E-Mail steht schon weiter oben in der Liste');
    // without an address the name decides, and the number where both have one
    const number = cell('personnelNo');
    const namesakes = known.filter((u) => (sameName(u.name, name) || (!!swapped && sameName(u.name, whole)) || (isPlan && !!number && words(u.name) === words(name) && !inList.has(u.name.toLowerCase()))) && (!number || !u.personnel_no || same(u.personnel_no, number)));
    const reached = email ? known.find((u) => u.email?.toLowerCase() === email) : undefined;
    /** Somebody who left and begins again: what the list does not say stays as it was. */
    const former = ((u, from) => (!isPlan && u?.employment?.endDate && from && from > u.employment.endDate ? { ...u, employment: userEmployment(u) } : undefined))(reached ?? (!email && namesakes.length === 1 ? namesakes[0] : undefined), hireDate(cell('startDate')));
    const own = former?.employment ?? defaults;
    // a shared address may belong to somebody else by now; a new surname alone says nothing
    const sameNumber = !!number && !!former?.personnel_no && same(former.personnel_no, number);
    if (former && reached && !sameNumber && ((number && former.personnel_no) || (!sameName(former.name, name) && !plainWords(name).includes(plainWords(former.name)[0]))))
      wrong('email', `Mit dieser E-Mail ist ${former.name} (${former.personnel_no ? `Nr. ${former.personnel_no}` : 'ohne Personalnummer'}) angelegt. Ist es dieselbe Person, schreib Name und Nummer wie dort. Sonst braucht die neue Person eine andere Adresse`);
    const three = /(?:(?:lange?|kurze?) ?[/,-] ?){2,}(?:lange?|kurze?)\b/i.test(cell('workDays'));
    if (three) wrong('workDays', 'Drei Wochen im Wechsel gehen nur nach Dienstplan. Schreib „Dienstplan“ in die Spalte');
    const few = daysByNumber(cell('workDays'), true) ? 'Welche Tage? Schreib z. B. Mo–Do oder Dienstplan' : 'Arbeitstage unklar, z. B. Mo–Fr oder Dienstplan';
    const days = read<number[] | 'plan' | null>('workDays', null, (t) => (three ? 'plan' : (parseWorkDays(t) ?? (daysByNumber(t, true)?.length === own.workDays.length ? own.workDays : daysByNumber(t, own.targetMode === 'plan')))), few, saysNoDays(cell('workDays')) ? '' : cell('workDays'));
    // how somebody is employed; "TZ" below "Kürzel" is a person
    const kinds = r.filter((_, j) => !/kürzel|kurz|initial|code|zeichen|login|benutzer/i.test(table.headers[j] ?? '')).map((c) => c.trim());
    const regular = kinds.some((c) => /^(?:vollzeit|teilzeit|vz|tz|100 ?%|(?:fix ?)?angestellt(?:er?|e[:*/]r)?|arbeiter(?:[:*/]?in)?)$/i.test(c));
    // what was special about the last contract ends where the list speaks of another one
    const casual = kinds.some((c) => CASUAL.test(c)) || (!!former?.employment.casual && !regular && !kinds.some((c) => isFree(c) || isMarginal(c)) && !Array.isArray(days) && !cell('weeklyHours'));
    const free = kinds.some(isFree) || (!!former?.employment.freelance && !regular && !casual && !kinds.some(isMarginal) && !((parseDays(cell('vacationDays')) ?? 0) > 0));
    // without hours, whoever comes when needed has no week to fill
    const called = casual || onlyWhenCalled(cell('workDays')) || (kinds.some(isFree) && !former?.employment.freelance && !kinds.some((c) => /^(?:vollzeit|vz|100 ?%)$/i.test(c)));
    // a number of days says nothing against the roster
    const byRoster = days === 'plan' || (casual && days === null) || (days === null && onlyWhenCalled(cell('weeklyHours'))) || (own.targetMode === 'plan' && (days === null || !!daysByNumber(cell('workDays'), true)));
    const workDays = [...new Set([...(Array.isArray(days) ? days : own.workDays), ...(byRoster ? [] : untimed)])].sort();
    const hoursText = withHours?.[2] ?? (cell('weeklyHours') || hoursOfKind(kinds));
    // a share of full-time work: "50 %", 50 below "Ausmaß in %", or 0.5
    const share = inPercent ? hoursText : heading('weeklyHours').includes('ausmaß') && /^(1|[01][.,]\d+)$/.test(hoursText) ? String(Number(hoursText.replace(',', '.')) * 100) : '';
    const startDate = read<string | null>('startDate', null, hireDate, 'Eintritt unklar, z. B. 01.09.2020');
    const weeks = startDate && addYears(startDate, SERVICE_YEARS) <= today ? 6 : 5;
    const times = byRoster ? null : lengthsOf(cell('workDays'), 30);
    // without a number for the week the times say it
    const worked = times ? Object.values(times).reduce((n: number, m) => n + (m ?? 0), 0) : 0;
    // a day at school is as long as the others
    const timed = hoursText || byRoster ? 0 : times ? worked + Math.round((untimed.filter((d) => !times[d]).length * worked) / Object.keys(times).length) : (weekInDays(cell('workDays')) ?? 0);
    /** The hours of the last contract go with part-time work. */
    const partly = !!former && own.weeklyMinutes > 0 && own.weeklyMinutes < defaults.weeklyMinutes;
    // the days are certain, but not how long they are
    const vague = byRoster || times ? null : lengthsOf(cell('workDays'), 30, true);
    if (vague && !hoursText && !timed) {
      const either = twoLengths(cell('workDays'));
      const why = either ? `kann ${either.join(' oder ')} Stunden heißen` : `sagt nicht, ${parseDayTimes(cell('workDays'), true) ? 'wie lang die Tage sind' : 'ob ein Tag oder die Woche gemeint ist'}`;
      wrong('workDays', `Wochenstunden fehlen: „${cell('workDays')}“ ${why}`);
    }
    else if (!hoursText && !timed && !byRoster && !called && !kinds.some((c) => /^(?:vollzeit|vz|100 ?%)$/i.test(c))) {
      // it may stand next to the days: "vormittags" and "Mo-Fr"
      const half = halfDays(cell('workDays')) ? cell('workDays') : r.find((c, j) => !/schul|erreich|tel|kontakt|notiz|bemerk/i.test(table.headers[j] ?? '') && /^(?:nur |immer )?(?:halbtags|vormittags?|nachmittags?)$/i.test(c.trim()))?.trim();
      if (half && !partly) wrong('workDays', `Wochenstunden fehlen: „${half}“ sagt nicht, wie viele es sind`);
      else if (former && !own.weeklyMinutes && !free) wrong('weeklyHours', 'Wochenstunden fehlen: Im letzten Vertrag stehen auch keine');
      else if (!former && Array.isArray(days) && defaults.weeklyMinutes > workDays.length * 720) wrong('weeklyHours', `Wochenstunden fehlen: Für ${workDays.length === 1 ? 'einen Tag' : `${workDays.length} Tage`} in der Woche sind ${formatMinutes(defaults.weeklyMinutes)} h zu viel`);
    }
    if (!errors.length && !hoursText && !timed && !called) {
      const less = kinds.some(isMarginal) && !(partly && (own.maxMonthMinutes || own.weeklyMinutes <= 720)) ? 'geringfügig beschäftigt ist' : kinds.some((c) => /^(?:teilzeit|tz)$/i.test(c)) && !partly ? 'in Teilzeit arbeitet' : null;
      if (less) wrong('weeklyHours', `Wochenstunden fehlen: Wer ${less}, hat keine ${formatMinutes(defaults.weeklyMinutes)} h`);
    }
    const inTurn = weeksInTurn(cell('workDays'));
    const weeklyMinutes = read('weeklyHours', timed || (called ? 0 : former && !kinds.some((c) => /^(?:vollzeit|vz|100 ?%)$/i.test(c)) ? own.weeklyMinutes : defaults.weeklyMinutes), (t) => weekHours(/^\d+([.,]\d+)?$/.test(share) ? `${share}%` : t, defaults.weeklyMinutes), 'Wochenstunden unklar, z. B. 38,5', hoursText);
    /** The week is as it was, so it is as long on each day as it was. */
    const unchanged = !!former && own.weeklyMinutes === weeklyMinutes && own.workDays.join() === workDays.join() && !inTurn && !times && !vague;
    const perWeek = inTurn ? 4.5 : unchanged ? weekDaysOf(own) : workDays.length;
    /** As many weeks as before, on the days of now. */
    const vacationBefore = former && own.vacationDaysPerYear && weekDaysOf(own) ? Math.round((own.vacationDaysPerYear * perWeek * 100) / weekDaysOf(own)) / 100 : null;
    // "Wochenende" may be about extra duties
    if (hoursText && !errors.length && !byRoster && looseDays(cell('workDays')) && weeklyMinutes > workDays.length * 720) wrong('workDays', `${formatMinutes(weeklyMinutes)} h sind für ${workDays.length === 1 ? 'einen Tag' : `${workDays.length} Tage`} in der Woche zu viel. Stimmen die Arbeitstage („${cell('workDays')}“)?`);
    const inHours = (f: StaffField) => /(?<!\p{L})(h|std|stunden)(?!\p{L})/u.test(heading(f)) || /\d ?(h|std\.?|stunden)$/i.test(cell(f));
    const vacation = (f: 'vacationDays' | 'vacationLeft') => (s: string) => {
      if (!inHours(f)) return ((n) => (n === null ? null : onOwnDays(n, perWeek, req.vacationBasis)))(parseDays(s));
      const minutes = parseHours(s, { signed: true });
      // whoever comes when needed has no hours a week: a full week says how long a day is
      return minutes === null || !perWeek ? null : Math.round((minutes / ((weeklyMinutes || defaults.weeklyMinutes) / perWeek)) * 100) / 100 || 0;
    };
    const left = read<number | null>('vacationLeft', null, vacation('vacationLeft'), 'Resturlaub unklar, z. B. 12,5');
    if (left !== null && Math.abs(left) > 100) wrong('vacationLeft', `${cell('vacationLeft')} Tage Resturlaub sind sehr viel. Sind es Stunden, schreib „${cell('vacationLeft')} h“`);
    const listed = inHours('vacationDays') || !perWeek ? null : parseDays(cell('vacationDays'));
    const row: StaffRow = {
      row: i + 1,
      state: 'new',
      name,
      email,
      personnelNo: cell('personnelNo') || null,
      weeklyMinutes,
      usualHours: !hoursText && !timed && !called,
      ...((share || shareOfFull(hoursText)) && { ofFull: true as const }),
      workDays,
      byRoster,
      ...(casual && { casual }),
      ...(free && { free: true as const }),
      ...(kinds.some(isMarginal) && { marginal: true as const, ...((minutes) => minutes && { monthMinutes: minutes })(marginalMinutes(parseEuro((r[wage] ?? '').replace(/ ?(\/|pro|je) ?(h|std\.?|stunde)$/i, '')))) }),
      ...(r.some((c, j) => (TRUCK_JOB.test(c.trim()) && !ONLY_CARS(c)) || (TRUCK_PAPER.test(table.headers[j] ?? '') && filled(c) && !NO_PAPER.test(c.trim()))) && { driver: true as const }),
      startDate,
      probation: null,
      fixedTerm: null,
      vacationDays: read('vacationDays', free ? (former?.employment.freelance ? own.vacationDaysPerYear : 0) : (vacationBefore ?? perWeek * weeks), (s) => ((n) => (n !== null && n >= 0 && n <= 60 ? n : null))(/^\d ?wo(chen?)?\.?$/i.test(s) ? Number(s[0]) * perWeek : vacation('vacationDays')(s)), 'Urlaubstage unklar, 0 bis 60'),
      vacationLeft: left,
      ...(listed && { vacationSaid: { days: listed, perWeek, due: weeks as 5 | 6 } }),
      ...((['vacationDays', 'vacationLeft'] as const).some((f) => cell(f) && inHours(f)) && { vacationInHours: true as const }),
      openingBalanceMinutes: read('balance', 0, (s) => ((n) => (n !== null && Math.abs(n) <= 60000 ? n : null))(parseHours(s, { signed: true })), 'Startsaldo unklar, z. B. 12,5 oder -3'),
      ...(EVERYWHERE.test(cell('department')) && !taken.has(cell('department').toLowerCase()) ? { department: null, everywhere: cell('department') } : { department: cell('department') || null }),
      hourlyCost: read<number | null>('hourlyCost', null, (s) => ((n) => (n !== null && n <= 1000 ? n : null))(parseEuro(s.replace(/ ?(\/|pro|je) ?(h|std\.?|stunde)$/i, ''))), 'Kostensatz unklar, z. B. 28,50'),
      allIn: ALL_IN.test(cell('allIn')) || (/^all[- ]?in/.test(heading('allIn')) && /^(ja?|x|✓|1|yes)$/i.test(cell('allIn'))) || (!!former?.employment.allIn && !(/^all[- ]?in/.test(heading('allIn')) && /^(n|nein|no|0|✗)$/i.test(cell('allIn')))),
      birthDate: null,
      ...listPhone(cell('phone')),
      ...spoken(cell('lang')),
    };
    const from = [req.fromMonthStart ? `${today.slice(0, 7)}-01` : today, startDate ?? ''].sort()[1];
    const said = r.find((c) => PARENTAL_LEAVE.test(c));
    const leave = said ? parentalLeave(said) : null;
    if (leave && !(leave.to && leave.to < from)) row.away = { type: 'unpaid', from: leave.from && leave.from > from ? leave.from : from, to: leave.to };
    else if (school?.days) row.away = { type: 'training', from, to: null, weekdays: school.days };
    else if (school) row.datesLeftOut = ['Berufsschule in Blöcken: bitte als Abwesenheit eintragen, sobald die Wochen feststehen'];
    if (said && said === cell('phone')) row.phoneUnread = undefined;
    if (req.leftFromLastYear && row.vacationLeft !== null && !(startDate && startDate.slice(0, 4) >= today.slice(0, 4))) row.vacationLeft += row.vacationDays;
    for (const [f, label] of [['probation', 'Probezeit'], ['fixedTerm', 'Befristung']] as const) {
      const text = cell(f);
      // in a column for several things only what speaks of it
      if (MIXED.test(heading(f)) && !DATE_COLUMNS.some(([x, fits, said]) => x === f && (fits.test(heading(f)) || said.test(text) || /^[\d./ -]+$/.test(text)))) continue;
      const day = contractDay(f, text, row.startDate, today);
      if (day === undefined) (row.datesLeftOut ??= []).push(`${label} „${text}“ ${lengthOf(f, text) ? 'ohne Eintritt nicht berechenbar' : 'nicht lesbar'}, wird nicht übernommen`);
      else if (day && day >= today) {
        if (row.startDate && day < row.startDate) wrong(f, `Ende der ${label} liegt vor dem Eintritt`);
        else row[f] = day;
      }
      // a trial period that is over is nothing to talk about
      else if (day && f === 'fixedTerm') (row.datesLeftOut ??= []).push(`Befristung war am ${fmtDate(day)} zu Ende, wird nicht übernommen`);
    }
    const mixed = (['allIn', 'fixedTerm', 'probation'] as const).find((f) => columns[f] != null && MIXED.test(heading(f)));
    const about = mixed ? cell(mixed) : '';
    if (about && !row.allIn && !DATE_COLUMNS.some(([, , said]) => said.test(about)) && !/^((un)?befristet|normal|standard|üblich|vollzeit|teilzeit|ja|nein)$|^[\d./ -]+$/i.test(about)) (row.datesLeftOut ??= []).push(`„${about}“ aus „${table.headers[columns[mixed!]!]}“ wird nicht übernommen`);
    if (row.department && row.department.length > 60) wrong('department', 'Name der Abteilung ist zu lang');
    // only needed for those under 18, so an unreadable one keeps nobody out
    const bornText = cell('birthDate');
    const born = birthDate(bornText);
    if (born && born < today && isYouth({ birthDate: born }, today)) row.birthDate = born;
    if (born ? born >= today : bornText || r.some((c) => APPRENTICE.test(c))) row.ageUnknown = true;
    for (const col of papers) {
      const until = jobs.has(col) ? null : paperIn(r[col] ?? '', paperEnd);
      for (const name of jobs.get(col)?.[i] ?? [paperName(table.headers[col])]) {
        if (until === undefined) (row.datesLeftOut ??= []).push(`${name} „${r[col].trim()}“ ist kein Datum, wird nicht übernommen`);
        else if (until !== false && !row.qualifications?.some((q) => q.name.toLowerCase() === name.toLowerCase())) (row.qualifications ??= []).push({ name, until });
      }
    }
    row.dayHours = usualDayHours(usual, { weeklyMinutes: row.weeklyMinutes, workDays, targetMode: byRoster ? 'plan' : undefined });
    const turn = inTurn && readTurn(startWith(beginTurn(workDays, row.weeklyMinutes, today), today, req.longWeek ?? true));
    if (turn && turn.weeks) Object.assign(row, { weeks: turn.weeks, dayHours: undefined });
    else if (turn) wrong('weeklyHours', 'Wochenstunden passen nicht zu einer langen und einer kurzen Woche');
    // not at school, and not while on leave
    const attended = (list: ListedTime[] | undefined) => {
      if (row.away?.type === 'unpaid' && row.away.from === from) return undefined;
      const there = list?.map((t) => ({ ...t, days: t.days.filter((d) => !row.away?.weekdays?.includes(d)) })).filter((t) => t.days.length);
      return there?.length ? withNotes(there) : undefined;
    };
    if (times || vague) {
      // "7.30 h" may be half past seven
      const clock = cell('workDays').replace(/(\d)[.,]([0-5]\d)(?=\s*(?:h|std|stunden?)\b)/gi, '$1:$2');
      const atSchool = (h: DayHours): DayHours => ({ ...Object.fromEntries(untimed.map((d) => [d, Math.round(row.weeklyMinutes / workDays.length)])), ...h });
      const ways = [cell('workDays'), clock].flatMap((text) => [0, 30].map((pause) => atSchool(lengthsOf(text, pause, true)!)));
      const fitting = (minutes: number) => ways.find((h) => fitsWeek(Object.keys(h).map(Number), minutes, h));
      const hours = fitting(row.weeklyMinutes);
      // the sum beside a plan is often that of the days somebody was there
      const only = !hours && off && times ? [0, 30].find((pause) => ((h) => !!h && Object.values(h).reduce((n: number, m) => n + (m ?? 0), 0) === row.weeklyMinutes)(lengthsOf(cell('workDays'), pause))) : undefined;
      if (!hours && row.ofFull && defaults.weeklyMinutes < 2400 && fitting(weekHours(share ? `${share}%` : hoursText) ?? 0)) row.fitsForty = true;
      const open = hours || only !== undefined ? null : withBreak(cell('workDays'), row.weeklyMinutes);
      if (open) row.pause = open.pause;
      if (hours || open) row.times = attended(listedTimes(cell('workDays'), hours && fitsWeek(Object.keys(hours).map(Number), row.weeklyMinutes, atSchool(lengthsOf(cell('workDays'), 0, true) ?? {})) ? 0 : (open?.pause ?? 30)));
      if (only !== undefined) row.times = attended(listedTimes(cell('workDays'), only));
      if (hours || open) row.dayHours = new Set(Object.values(hours ?? open!.hours)).size > 1 ? (hours ?? open!.hours) : undefined;
      // the hours of the week may stand there once more
      else if (only === undefined && !(vague && Object.values(vague).every((m) => m === row.weeklyMinutes)) && (times || hoursText)) (row.datesLeftOut ??= []).push(`Zeiten „${cell('workDays')}“ ergeben nicht ${formatMinutes(row.weeklyMinutes)} h pro Woche, ${row.dayHours ? 'es gelten die üblichen Tageslängen' : 'die Tage sind gleich lang verteilt'}`);
    }
    if (email) emails.add(email);
    const there = (u: { id: string; name: string }): StaffRow => {
      if (isPlan && entered.has(u.id)) {
        wrong('name', `${u.name} steht schon weiter oben in der Liste`);
        return { ...row, state: 'error', error: errors.join('; '), faults: [...new Set(faults)] };
      }
      entered.add(u.id);
      const plan = school && !school.days ? {} : timesOf(planned, isPlan);
      return { ...row, state: 'exists', userId: u.id, ...(!sameName(u.name, name) && { account: u.name }), ...plan, times: row.times ?? attended(plan.times) };
    };
    if (former) {
      if (entered.has(former.id)) wrong('name', `${former.name} steht schon weiter oben in der Liste`);
      entered.add(former.id);
      if (!byRoster && weeklyMinutes > workDays.length * 720) wrong('weeklyHours', `${formatMinutes(weeklyMinutes)} h sind für ${workDays.length === 1 ? 'einen Tag' : `${workDays.length} Tage`} in der Woche zu viel`);
      if (row.openingBalanceMinutes || row.vacationLeft) (row.datesLeftOut ??= []).push('Saldo und Resturlaub beginnen bei null, die aus der Liste werden nicht übernommen');
      const as = unchanged ? { dayHours: own.dailyPattern ?? undefined, ...(own.weeks && { weeks: own.weeks, weeksKept: true as const }) } : {};
      // the limit of a marginal job goes with its hours
      const limit = row.monthMinutes ?? (own.maxMonthMinutes && !regular && !free && !casual && (weeklyMinutes === own.weeklyMinutes || weeklyMinutes * 52 <= own.maxMonthMinutes * 12) ? own.maxMonthMinutes : undefined);
      const owner = number && !sameNumber ? numbers.get(number.toLowerCase()) : undefined;
      if (number.length > 40) wrong('personnelNo', 'Personalnummer ist zu lang');
      else if (owner) wrong('personnelNo', `Personalnummer hat schon ${owner}`);
      else if (number) numbers.set(number.toLowerCase(), former.name);
      const back: StaffRow = { ...row, ...as, ...(limit && { monthMinutes: limit, marginal: true as const }), ...(own.birthDate && { ageUnknown: undefined }), readinessWeekMinutes: own.readinessWeekMinutes, personnelNo: number || former.personnel_no, openingBalanceMinutes: 0, vacationLeft: null, left: own.endDate!, userId: former.id, ...(!sameName(former.name, name) && { account: former.name }) };
      return errors.length ? { ...back, state: 'error', error: errors.join('; '), faults: [...new Set(faults)] } : { ...back, state: 'back' };
    }
    if (reached) return there(reached);
    if (isPlan && !email && !row.personnelNo) {
      // somebody who stands in the list just so is nobody written the other way round
      const fitting = meantBy(name, known.filter((u) => u.active && (sameName(u.name, name) || words(u.name) !== words(name) || !inList.has(u.name.toLowerCase()))));
      // "Kovács Bence" is Bence Kovács, and written in full as well
      const others = fitting.filter((u) => !inFull.has(u.id) || words(u.name) === words(name));
      const meant = others.length ? others : fitting;
      if (meant.length > 1) wrong('name', `Wer ist gemeint: ${meant.slice(0, 3).map((u) => u.name).join(' oder ')}? Bitte den Namen ergänzen`);
      else if (meant.length && !others.length) wrong('name', `${meant[0].name} steht auch mit dem ganzen Namen in der Liste`);
      else if (meant.length) return there(meant[0]);
    }
    const sure = namesakes.find((u) => (row.personnelNo && u.personnel_no) || (u.active && !row.personnelNo && !u.personnel_no));
    const namesake = sure ?? namesakes[0];
    if (!email && sure) return there(sure);
    const other = isPlan ? undefined : known.find((u) => sameName(u.name, name) && (email ? u.email : u.personnel_no) && u.employment?.endDate && startDate && startDate > u.employment.endDate);
    if (other) (row.datesLeftOut ??= []).push(`${other.name} war mit ${email ? other.email : `Nr. ${other.personnel_no}`} bis ${fmtDate(other.employment!.endDate!)} schon da. Ist es dieselbe Person, lass die Zeile weg und trag dort den Wiedereintritt ein`);
    if (email && namesake && !namesake.email) errors.push(`${namesake.name} ist schon ohne E-Mail angelegt. Bitte die Adresse dort unter „Stammdaten“ eintragen`);
    if (!email && namesake && !(isPlan && errors.length)) errors.push(`${namesake.name} gibt es schon (${[namesake.personnel_no ? `Nr. ${namesake.personnel_no}` : 'ohne Personalnummer', !namesake.active && 'deaktiviert'].filter(Boolean).join(', ')}). Ist es dieselbe Person, bitte dort ändern. Sonst bei beiden eine Personalnummer eintragen`);
    if (!email && name) {
      const key = `${name}|${row.personnelNo ?? ''}`.toLowerCase();
      if (unreachable.has(key)) wrong('personnelNo', 'Name steht schon weiter oben in der Liste. Sind es zwei Personen, bitte Personalnummern ergänzen');
      unreachable.add(key);
    }
    if (row.personnelNo) {
      if (row.personnelNo.length > 40) wrong('personnelNo', 'Personalnummer ist zu lang');
      const owner = numbers.get(row.personnelNo.toLowerCase());
      if (owner) wrong('personnelNo', `Personalnummer hat schon ${owner}`);
      else numbers.set(row.personnelNo.toLowerCase(), name);
    }
    return errors.length ? { ...row, state: 'error', error: errors.join('; '), faults: [...new Set(faults)] } : remarks.length ? { ...row, datesLeftOut: [...(row.datesLeftOut ?? []), `Nicht gelesen: ${remarks.join(', ')}`] } : row;
  });
}

/** Somebody in the list or whom we have already; `row` is set for those who are still to be created. */
interface Lead {
  name: string;
  email: string | null;
  no: string | null;
  role: UserRow['role'];
  id?: string;
  row?: number;
}
/** Who is meant in the column for the superior: an address, a number, a name in any order, or only the last name when there is just one. */
function findLead(text: string, all: Lead[]): Lead[] {
  const wanted = text.toLowerCase().replace(/^mailto:/, '');
  const [words, sorted] = [plainWords(text), plainWords(text).sort().join(' ')];
  for (const fits of [(x: Lead) => x.email?.toLowerCase() === wanted, (x: Lead) => x.no?.toLowerCase() === wanted, (x: Lead) => plainWords(x.name).sort().join(' ') === sorted, (x: Lead) => words.length === 1 && plainWords(x.name).at(-1) === words[0]]) {
    const found = all.filter(fits);
    if (found.length) return found;
  }
  return [];
}
/** Puts next to each new person who leads them. Nobody stays out because of it: what does not fit is said, and can be set later. */
function withLeads(rows: StaffRow[], req: z.infer<typeof staffSchema>, known: Known[]): Map<number, Lead> {
  const out = new Map<number, Lead>();
  const col = req.columns.manager;
  if (col == null) return out;
  const fresh = rows.filter((r) => r.state === 'new');
  const starting = rows.filter((r) => r.state === 'new' || r.state === 'back');
  const all: Lead[] = [...known.filter((u) => (u.active || rows.some((r) => r.state === 'back' && r.userId === u.id)) && u.role !== 'payroll').map((u) => ({ name: u.name, email: u.email, no: u.personnel_no, role: u.role, id: u.id })), ...fresh.map((r) => ({ name: r.name, email: r.email || null, no: r.personnelNo, role: 'employee' as const, row: r.row }))];
  for (const r of starting) {
    const text = filled(req.table.rows[r.row - 1][col]);
    if (!text) continue;
    const found = findLead(text, all);
    if (found.length !== 1) r.leadNote = `Vorgesetzte:r „${text}“ ${found.length ? 'passt zu mehreren' : 'nicht gefunden'}, bitte später eintragen`;
    else if (found[0].id ? found[0].id === r.userId : found[0].row === r.row) r.leadNote = 'als Vorgesetzte:r steht sie selbst, bleibt offen';
    else {
      r.lead = found[0].name;
      out.set(r.row, found[0]);
      if (found[0].role === 'employee' && found[0].id) r.leadNote = `${found[0].name} braucht noch die Rolle Führungskraft`;
    }
  }
  for (const r of fresh) {
    const leads = [...out.values()].filter((x) => x.row === r.row).length;
    if (!leads) continue;
    r.leads = leads;
    if (!r.email) r.leadNote = 'kann ohne E-Mail nichts freigeben, das macht vorerst ein Admin';
  }
  return out;
}

/** Days of the company; somebody without any would have no vacation either. */
export const usualDays = (rules: { defaultWorkDays: number[] }) => (rules.defaultWorkDays.length ? rules.defaultWorkDays : [1, 2, 3, 4, 5]);

export interface StaffResult {
  dryRun: boolean;
  rows: StaffRow[];
  /** The days of vacation can't all be working days of the person; what they are counted on has to be said. */
  askVacation?: boolean;
  created: number;
  /** How many who were there before have begun again. */
  returned: number;
  /** Accounts of this save, to take it back. */
  ids: string[];
  /** People of the list who can still get their first invitation: new ones, and earlier ones who have not had any. */
  invitable: number;
  invited: number;
  notSent: string[];
}

const asksVacation = (rows: StaffRow[]) => vacationUnclear(rows.flatMap((r) => ((r.state === 'new' || r.state === 'back') && r.vacationSaid ? [r.vacationSaid] : [])));

/** Creates the people of a list as employees with the company's usual working time, or shows what would be created. */
export const ONLY_PLANS = 'Für dein Team geht hier ein Wochenplan mit einer Spalte für jeden Tag. Neue Personen legen Admins an.';
/** The weekly plan of somebody who leads a team: the times of people who are there. Nobody is created, and nothing is said about others. */
export async function readTeamPlan(db: DbClient, s: Session, req: z.infer<typeof staffSchema>): Promise<StaffResult> {
  const plan = req.columns.workDays != null && req.table.headers[req.columns.workDays]?.toLowerCase() === WEEK_HEADING.toLowerCase();
  if (!req.dryRun || !plan) throw new ApiError(403, ONLY_PLANS);
  if (req.columns.name == null && req.columns.lastName == null) throw new ApiError(400, 'Bitte die Spalte für den Namen auswählen.');
  const rules = orgRules(s.org);
  const defaults: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: rules.normalWeeklyMinutes, workDays: usualDays(rules) };
  const { name, firstName, lastName, workDays } = req.columns;
  const rows = readRows({ ...req, columns: { name, firstName, lastName, workDays }, qualifications: [] }, await plannedPeople(db, s), toISODate(new Date(), s.org.time_zone), defaults, { defaultDayHours: null }, new Set(), []);
  // what is wrong with the name helps to find somebody, anything else does not
  for (const r of rows) if (r.state === 'new' || (r.state === 'error' && !r.faults?.some((f) => f !== 'workDays'))) Object.assign(r, { state: 'error', error: 'Nicht in deinem Team gefunden', faults: [name != null ? 'name' : 'lastName'] });
  return { dryRun: true, rows, askVacation: false, created: 0, returned: 0, ids: [], invitable: 0, invited: 0, notSent: [] };
}

export async function importStaff(db: DbClient, s: Session, actor: AuditActor, req: z.infer<typeof staffSchema>): Promise<StaffResult> {
  if (req.columns.name == null && req.columns.lastName == null) throw new ApiError(400, 'Bitte die Spalte für den Namen auswählen.');
  if (req.table.rows.length - new Set(req.skip).size > MAX_STAFF) throw new ApiError(400, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`);
  const rules = orgRules(s.org);
  const usual = { defaultDayHours: req.dayHours === undefined ? rules.defaultDayHours : req.dayHours };
  const defaults: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: rules.normalWeeklyMinutes, workDays: req.workDays ?? usualDays(rules), ...((req.byRoster ?? rules.defaultByRoster) ? { targetMode: 'plan' as const } : {}) };
  const today = toISODate(new Date(), s.org.time_zone);
  const people = async (c: DbClient) => (await c.query<Known>(`select id, name, email, role, personnel_no, active, invited_at, last_login_at, employment from zt_users where org_id = $1`, [s.org.id])).rows;
  const departmentsOf = async (c: DbClient) => new Map((await c.query<{ id: string; name: string }>(`select id, name from zt_departments where org_id = $1`, [s.org.id])).rows.map((d) => [d.name.toLowerCase(), d.id]));
  const onlyPlanned = async (c: DbClient, rows: StaffRow[]) => {
    if (!rows.some((r) => r.state === 'exists' && r.userId)) return;
    const planned = new Set((await plannedPeople(c, s)).map((u) => u.id));
    for (const r of rows) if (r.state === 'exists' && r.userId && !planned.has(r.userId)) Object.assign(r, { userId: undefined, notPlanned: true });
  };
  const untold = (known: Known[], rows: StaffRow[]) => known.filter((u) => (u.active || rows.some((r) => r.state === 'back' && r.userId === u.id)) && u.email && !u.invited_at && !u.last_login_at && rows.some((r) => r.state !== 'error' && r.state !== 'skipped' && r.email === u.email!.toLowerCase()));
  /** What is in the way of one person keeps nobody else out. */
  const notBack = (r: StaffRow) => (e: unknown) => {
    if (!(e instanceof ApiError)) throw e;
    Object.assign(r, { state: 'error', error: `Austritt am ${fmtDate(r.left!)}, der neue Eintritt geht noch nicht: ${e.message}`, faults: [] });
  };
  // before anybody is put under them
  const whoCanReturn = async (c: DbClient, rows: StaffRow[]) => {
    for (const r of rows) if (r.state === 'back') await assertCanReturn(c, s, { id: r.userId!, from: r.startDate! }, r.personnelNo).catch(notBack(r));
  };
  if (req.dryRun) {
    const known = await people(db);
    const rows = readRows(req, known, today, defaults, usual, new Set((await departmentsOf(db)).keys()), req.qualifications.length ? (await listQualifications(db, s.org.id)).map((q) => q.name) : []);
    await whoCanReturn(db, rows);
    withLeads(rows, req, known);
    await onlyPlanned(db, rows);
    const away = new Set(known.filter((u) => !u.active && u.role !== 'payroll').map((u) => u.id));
    await assertRoom(db, s.org, rows.filter((r) => r.state === 'new' || (r.state === 'back' && away.has(r.userId!))).length);
    return { dryRun: true, rows, askVacation: asksVacation(rows), created: 0, returned: 0, ids: [], invitable: rows.filter((r) => r.state === 'new' && r.email).length + untold(known, rows).length, invited: 0, notSent: [] };
  }
  const { rows, ids, leadOf, departments, qualifications } = await inTx(db, async (c) => {
    // two saves of the same list at the same time: the second one finds everybody there
    await c.query(`select id from zt_orgs where id = $1 for update`, [s.org.id]);
    const known = await people(c);
    const departments = await departmentsOf(c);
    const qualifications = new Map((await listQualifications(c, s.org.id)).map((q) => [q.name.toLowerCase(), q]));
    const list = readRows(req, known, today, defaults, usual, new Set(departments.keys()), [...qualifications.values()].map((q) => q.name));
    await whoCanReturn(c, list);
    const leads = withLeads(list, req, known);
    await onlyPlanned(c, list);
    if (req.longWeek === undefined && list.some((r) => (r.state === 'new' || r.state === 'back') && r.weeks && !r.weeksKept)) throw new ApiError(400, 'Bitte angeben, ob diese Woche die lange oder die kurze ist.');
    if (req.vacationBasis === undefined && asksVacation(list)) throw new ApiError(400, 'Bitte angeben, wie die Urlaubstage in der Liste gezählt sind.');
    const ids = new Map(list.map((r) => [r.row, randomUUID()]));
    await assertRoom(c, s.org, list.filter((r) => r.state === 'new').length);
    const made: string[] = [];
    for (const name of new Set(list.filter((x) => (x.state === 'new' || x.state === 'back') && x.department).map((x) => x.department!))) {
      if (departments.has(name.toLowerCase())) continue;
      const { rows: d } = await c.query<{ id: string; name: string }>(`insert into zt_departments (org_id, name) values ($1,$2) on conflict (org_id, lower(name)) do update set name = zt_departments.name returning id, name`, [s.org.id, name]);
      await audit(c, actor, s.org.id, 'department.create', 'department', d[0].id, null, { ...d[0], source: 'list' });
      departments.set(name.toLowerCase(), d[0].id);
    }
    for (const name of new Set(list.filter((x) => x.state === 'new' || x.state === 'back').flatMap((x) => x.qualifications?.map((q) => q.name) ?? []))) {
      if (qualifications.has(name.toLowerCase())) continue;
      const { rows: q } = await c.query<{ id: string; name: string }>(`insert into zt_qualifications (org_id, name) values ($1,$2) on conflict (org_id, lower(name)) do update set name = zt_qualifications.name returning id, name`, [s.org.id, name]);
      await audit(c, actor, s.org.id, 'qualification.create', 'qualification', q[0].id, null, { ...q[0], source: 'list' });
      qualifications.set(name.toLowerCase(), q[0]);
    }
    for (const r of list.filter((x) => x.state === 'new')) {
      // the hire date may lie years back, and without one it stays open instead of looking like a new hire; the account starts now with the balance of the list
      const employment: Employment = { ...defaults, weeklyMinutes: r.weeklyMinutes, workDays: r.workDays, dailyPattern: r.dayHours, weeks: r.weeks, targetMode: r.byRoster ? 'plan' : undefined, ...(r.casual && { casual: true }), ...(r.free && { freelance: true }), ...(r.everywhere && { anyDepartment: true }), ...(r.monthMinutes && { maxMonthMinutes: r.monthMinutes }), ...(req.drivers && r.driver && { euDriver: true }), ...(req.readiness && r.weeklyMinutes > 2400 && { readinessWeekMinutes: Math.max(READINESS_WEEK, r.weeklyMinutes) }), allIn: r.allIn || defaults.allIn, vacationDaysPerYear: r.vacationDays, openingBalanceMinutes: r.openingBalanceMinutes, startDate: r.startDate ?? undefined, ...(req.leaveAtTerm && r.fixedTerm && { endDate: r.fixedTerm }), trackingStart: req.fromMonthStart ? `${today.slice(0, 7)}-01` : today, ...(r.birthDate && { birthDate: r.birthDate }), ...(r.hourlyCost !== null && { hourlyCost: r.hourlyCost }) };
      const { rows: user } = await c.query<UserRow>(`insert into zt_users (id, org_id, email, name, role, personnel_no, employment, department_id, phone, lang) values ($9,$1,$2,$3,$10,$4,$5,$6,$7,$8) returning *`, [s.org.id, r.email || null, r.name, r.personnelNo, JSON.stringify(employment), r.department && departments.get(r.department.toLowerCase()), r.phone, r.lang, ids.get(r.row), r.leads && r.email ? 'manager' : 'employee']);
      const lead = leads.get(r.row);
      if (lead) user[0].manager_id = lead.id ?? ids.get(lead.row!)!;
      await audit(c, actor, s.org.id, 'user.create', 'user', user[0].id, null, { ...forLog(user[0]), source: 'list' });
      if (r.vacationLeft !== null) await insertVacationBooking(c, actor, s.org.id, { userId: user[0].id, kind: 'start', date: `${(r.startDate && r.startDate > today ? r.startDate : today).slice(0, 7)}-01`, days: r.vacationLeft, note: 'aus der Mitarbeiterliste' });
      const dates = [r.probation && { kind: 'probation' as const, due: r.probation }, r.fixedTerm && { kind: 'fixed_term' as const, due: r.fixedTerm }].filter((d) => !!d);
      await addDates(c, s.org, actor, user[0], dates);
      for (const q of r.qualifications ?? []) {
        const known = qualifications.get(q.name.toLowerCase())!;
        await c.query(`insert into zt_user_qualifications (org_id, user_id, qualification_id, valid_until) values ($1,$2,$3,$4)`, [s.org.id, user[0].id, known.id, q.until]);
        await audit(c, actor, s.org.id, 'qualification.set', 'qualification', known.id, null, { user_id: user[0].id, qualification: known.name, valid_until: q.until });
      }
      made.push(user[0].id);
    }
    // now that everybody is there, also those further down
    const leadOf = new Map([...leads].map(([row, lead]) => [row, lead.id ?? ids.get(lead.row!)!]));
    for (const r of list) if (r.state === 'new' && leadOf.has(r.row)) await c.query(`update zt_users set manager_id = $2 where id = $1`, [ids.get(r.row), leadOf.get(r.row)]);
    return { rows: list, ids: made, leadOf, departments, qualifications };
  });
  // each on their own, as the people are locked before the company
  for (const r of rows.filter((x) => x.state === 'back')) {
    const employment: Partial<Employment> = { weeklyMinutes: r.weeklyMinutes, workDays: r.workDays, dailyPattern: r.dayHours, weeks: r.weeks, targetMode: r.byRoster ? 'plan' : undefined, vacationDaysPerYear: r.vacationDays, allIn: r.allIn, casual: r.casual, freelance: r.free, maxMonthMinutes: r.monthMinutes, ...(r.everywhere && { anyDepartment: true }), ...(req.drivers && r.driver && { euDriver: true }), ...(req.readiness && r.weeklyMinutes > 2400 && { readinessWeekMinutes: Math.max(READINESS_WEEK, r.weeklyMinutes) }), ...(r.birthDate && { birthDate: r.birthDate }), ...(r.hourlyCost !== null && { hourlyCost: r.hourlyCost }) };
    const person = { personnel_no: r.personnelNo, department_id: r.department && departments.get(r.department.toLowerCase()), manager_id: leadOf.get(r.row), phone: r.phone, lang: r.lang };
    const papers = (r.qualifications ?? []).map((q) => ({ ...qualifications.get(q.name.toLowerCase())!, until: q.until }));
    await comeBack(db, s, actor, { id: r.userId!, from: r.startDate! }, { employment, person, papers, endDate: req.leaveAtTerm && r.fixedTerm ? r.fixedTerm : undefined, probation: r.probation, fixedTerm: r.fixedTerm }).catch(notBack(r));
  }
  // something got in between after all
  const missing = rows.filter((r) => r.state === 'error' && r.left).map((r) => r.userId!);
  if (missing.length) await db.query(`update zt_users set manager_id = null where id = any($1) and manager_id = any($2)`, [ids, missing]);
  const returned = rows.filter((r) => r.state === 'back').length;
  if (returned) await settleSwaps(db, s.org);
  const waiting = untold(await people(db), rows);
  const sent = req.invite && waiting.length ? await inviteUntold(db, s.org, s.user.name, waiting.map((u) => u.id)) : { invited: [], notSent: [] };
  return { dryRun: false, rows, created: ids.length, returned, ids, invitable: waiting.length - sent.invited.length, invited: sent.invited.length, notSent: sent.notSent };
}
