/**
 * Client-safe formatting helpers. Numbers, times and short dates are Austrian for everybody; words and long
 * dates follow the language `t`. German is the default, so admin pages, exports and mails need not pass anything.
 * Names of months and days come from the dictionary and not from Intl: server and browser know different spellings.
 */
import type { DutyDay } from '@/domain/oncall';
import type { FlexLimits } from '@/domain/flex';
import type { Availability } from '@/domain/availability';
import { formatMinutes, isoWeekday, pad2, toLocalTime, zonedParts } from '@/domain/time';
import { de, tk, type T, type Translate } from '@/i18n/core';

export const WEEKDAYS_SHORT = [tk('Mo'), tk('Di'), tk('Mi'), tk('Do'), tk('Fr'), tk('Sa'), tk('So')];
export const WEEKDAYS_LONG = [tk('Montag'), tk('Dienstag'), tk('Mittwoch'), tk('Donnerstag'), tk('Freitag'), tk('Samstag'), tk('Sonntag')];
export const MONTHS = [tk('Jänner'), tk('Februar'), tk('März'), tk('April'), tk('Mai'), tk('Juni'), tk('Juli'), tk('August'), tk('September'), tk('Oktober'), tk('November'), tk('Dezember')];
/** Whole dates: the order and the form of the month differ ("25. decembra 2026.", "2026. december 25."). */
const LONG = [
  tk('{weekday}, {d}. Jänner {y}'), tk('{weekday}, {d}. Februar {y}'), tk('{weekday}, {d}. März {y}'), tk('{weekday}, {d}. April {y}'),
  tk('{weekday}, {d}. Mai {y}'), tk('{weekday}, {d}. Juni {y}'), tk('{weekday}, {d}. Juli {y}'), tk('{weekday}, {d}. August {y}'),
  tk('{weekday}, {d}. September {y}'), tk('{weekday}, {d}. Oktober {y}'), tk('{weekday}, {d}. November {y}'), tk('{weekday}, {d}. Dezember {y}'),
];

export function fmtDate(iso: string, opts: { weekday?: boolean; year?: boolean } = {}, t: Translate = de): string {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const base = `${d}.${m}.${opts.year === false ? '' : y}`.replace(/\.$/, '.');
  return opts.weekday ? `${t(WEEKDAYS_SHORT[(wd + 6) % 7])}, ${base}` : base;
}

/** What somebody lacks for a shift: „Staplerschein“ fehlt, „Erste Hilfe“ war nur bis 3.1.2027 gültig. */
export const lacksText = (lacks: Array<{ name: string; until: string | null }>) => lacks.map((x) => `„${x.name}“ ${x.until ? `war nur bis ${fmtDate(x.until)} gültig` : 'fehlt'}`).join(', ');

export function fmtDateLong(iso: string, t: Translate = de): string {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return t(LONG[m - 1], { weekday: t(WEEKDAYS_LONG[(wd + 6) % 7]), d, y });
}

export function fmtMonth(year: number, month: number, t: Translate = de): string {
  return t('{month} {y}', { month: t(MONTHS[month - 1]), y: year });
}

/** Not with Intl: a formatter for every single time takes long and a lot of memory in long lists. */
export function fmtTime(iso: string | null | undefined, timeZone = 'Europe/Vienna'): string {
  if (!iso) return '–';
  return toLocalTime(iso, timeZone);
}

export function fmtDateTime(iso: string | null | undefined, timeZone = 'Europe/Vienna'): string {
  if (!iso) return '–';
  const p = zonedParts(iso, timeZone);
  return `${pad2(p.day)}.${pad2(p.month)}.${p.year}, ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** One figure before and after: "Soll 176:00 → 132:00". */
/** "Pause 12:00–12:30" where the times are on record, otherwise "Pause 30 min"; empty without a break. */
export function fmtBreaks(e: { breakMinutes: number; breaks?: Array<{ start: string; end: string }> | null }, timeZone?: string, t: Translate = de): string {
  if (e.breaks?.length) return t('Pause {time}', { time: e.breaks.map((b) => `${fmtTime(b.start, timeZone)}–${fmtTime(b.end, timeZone)}`).join(', ') });
  return e.breakMinutes > 0 ? t('Pause {time}', { time: t('{n} min', { n: e.breakMinutes }) }) : '';
}

export function fmtChange(d: { field: string; label: string; unit: 'min' | 'days'; stored: number; recalculated: number }): string {
  const f = (n: number) => (d.unit === 'days' ? `${n} T` : fmtH(n, d.field.startsWith('balance')));
  return `${d.label} ${f(d.stored)} → ${f(d.recalculated)}`;
}
export function fmtH(min: number, sign = false): string {
  return formatMinutes(min, { sign }) + ' h';
}

export const fmtNumber = (n: number) => String(n).replace('.', ',');

/** Whole euros: "1.240 €" is enough to plan by. */
export const fmtEuro = (n: number) => new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);

/** 0.5 → "½ Tag", 1 → "1 Tag", 7.5 → "7,5 Tage" */
export function fmtDays(n: number, t: Translate = de): string {
  if (n === 0.5) return t('½ Tag');
  return n === 1 ? t('1 Tag') : t('{n} Tage', { n: fmtNumber(n) });
}

/** "4.1.2027" or "4.1. – 8.1.2027" */
export const fmtRange = (from: string, to: string) => (from === to ? fmtDate(from) : `${fmtDate(from, { year: from.slice(0, 4) !== to.slice(0, 4) })} – ${fmtDate(to)}`);

/** "25 Tage Anspruch + 5 Tage Übertrag − 2 Tage Korrektur" */
export function vacationParts(v: { year: number; start: { date: string; days: number } | null; carryOver: number | null; entitlement: number; after: number; corrections: number }, t: Translate = de): string {
  const signed = (n: number, label: string) => (n ? ` ${n < 0 ? '−' : '+'} ${fmtDays(Math.abs(n), t)} ${label}` : '');
  const base = v.start ? t('Stand {date}: {days}', { date: fmtDate(v.start.date), days: fmtDays(v.start.days, t) }) : `${t('{days} Anspruch', { days: fmtDays(v.entitlement, t) })}${signed(v.carryOver ?? 0, t('Übertrag aus {year}', { year: v.year - 1 }))}`;
  return base + signed(-v.after, t('Anteil nach dem letzten Arbeitstag')) + signed(v.corrections, t('Korrektur'));
}

/** "von 25 Tagen", "von 1 Tag" */
export const ofDays = (n: number, t: Translate = de) => (n === 1 || n === 0.5 ? t('von {days}', { days: fmtDays(n, t) }) : t('von {n} Tagen', { n: fmtNumber(n) }));

/** Care leave of a working year, with what applies once the first week is used up. */
export function careLeaveText(c: { from: string; days: number; week: number }, t: Translate = de): string {
  const used = t('Pflegefreistellung im Arbeitsjahr ab {date}: {days} {total}.', { date: fmtDate(c.from), days: fmtNumber(c.days), total: ofDays(c.week, t) });
  return c.days < c.week ? used : `${used} ${t('Eine weitere Woche gibt es nur, wenn ein Kind unter 12 Jahren neuerlich krank wird (§ 16 UrlG).')}`;
}

/** The time account for somebody who takes time off in lieu, with everything that is already planned. */
export function timeOffParts(a: { now: number; asOf: string; ahead: number; settled: number; left: number }, t: Translate = de): string {
  const parts = [t('Zeitkonto mit Stand {date}: {time}.', { date: fmtDate(a.asOf), time: fmtH(a.now) })];
  if (a.settled) parts.push(t('Überstunden bis gestern, Abrechnung am Monatsende: {time}.', { time: fmtH(a.settled, true) }));
  if (a.ahead) parts.push(t('Zeitausgleich, eingetragen oder beantragt: {time}.', { time: fmtH(a.ahead) }));
  if (a.settled || a.ahead) parts.push(a.left < 0 ? t('Es fehlen {time}.', { time: fmtH(-a.left) }) : t('Es bleiben {time}.', { time: fmtH(a.left) }));
  return parts.join(' ');
}

/** Until when hours that are averaged have to come out even. */
export const averagingText = (end: string, t: Translate = de): string => t('Durchrechnung bis {date}: Plus und Minus sollen sich bis dahin ausgleichen.', { date: fmtDate(end) });
/** "Gleitzeitperiode bis 31.12.2026: übertragbar sind höchstens 40:00 h Guthaben." */
export function flexText(f: FlexLimits, t: Translate = de): string {
  const date = fmtDate(f.end);
  if (f.debt === null) return t('Gleitzeitperiode bis {date}: übertragbar sind höchstens {credit} Guthaben.', { date, credit: fmtH(f.credit!) });
  if (f.credit === null) return t('Gleitzeitperiode bis {date}: übertragbar sind höchstens {debt} Zeitschuld.', { date, debt: fmtH(f.debt) });
  return t('Gleitzeitperiode bis {date}: übertragbar sind höchstens {credit} Guthaben und {debt} Zeitschuld.', { date, credit: fmtH(f.credit), debt: fmtH(f.debt) });
}

/** Health is nothing for mails: they call sick and care leave an absence, the app says which. */
export const mailAbsence = (type: string, t: Translate = de): string => (isHealth(type) ? t('Abwesenheit') : t(ABSENCE_LABELS[type]));
export const isHealth = (type: string): boolean => type === 'sick' || type === 'care_leave';

export const ABSENCE_LABELS: Record<string, string> = {
  vacation: tk('Urlaub'),
  sick: tk('Krankenstand'),
  time_comp: tk('Zeitausgleich'),
  special_leave: tk('Sonderurlaub'),
  care_leave: tk('Pflegefreistellung'),
  training: tk('Fortbildung'),
  unpaid: tk('Unbezahlt'),
  bad_weather: tk('Schlechtwetter'),
  other: tk('Sonstiges'),
};
/** " (halber Tag)" or " (1:30 h)" behind an absence that takes a part of one day, otherwise empty. */
export const partOfDay = (a: { half_day?: boolean; halfDay?: boolean; minutes?: number | null }, t: Translate = de, half = 'halber Tag'): string => (a.minutes ? ` (${fmtH(a.minutes)})` : a.half_day || a.halfDay ? ` (${t(half)})` : '');
/** "Urlaub (½) + Zeitausgleich (½)" – empty when the person was not away. */
export function absenceLabel(d: { absenceType?: string; absencePortion?: number; absences?: Array<{ type: string; portion: number; minutes?: number }> }, half = '½', t: Translate = de): string {
  const list: Array<{ type: string; portion: number; minutes?: number }> = d.absences ?? (d.absenceType ? [{ type: d.absenceType, portion: d.absencePortion ?? 1 }] : []);
  return list.map((a) => t(ABSENCE_LABELS[a.type]) + (a.minutes ? ` (${fmtH(a.minutes)})` : a.portion === 0.5 ? ` (${half})` : '')).join(' + ');
}
/** "Soll 8:00 h"; a day off says what it is instead, as its hours are not to be worked. */
export function targetHint(d: { targetMinutes: number; creditMinutes: number; holidayName?: string } & Parameters<typeof absenceLabel>[0], t: T = de): string {
  const why = [d.holidayName ? t.msg(d.holidayName) : '', absenceLabel(d, '½', t)].filter(Boolean).join(' + ');
  if (d.creditMinutes > 0 && d.creditMinutes >= d.targetMinutes && why) return t('{what}: {time} gutgeschrieben', { what: why, time: fmtH(d.creditMinutes) });
  return d.creditMinutes > 0 ? t('Soll {time}, davon {credit} gutgeschrieben', { time: fmtH(d.targetMinutes), credit: fmtH(d.creditMinutes) }) : t('Soll {time}', { time: fmtH(d.targetMinutes) });
}
/** Notes that the app wrote itself are stored in German; what people wrote is shown as it is. */
export function noteText(e: { note: string | null; source: string }, t: Translate): string {
  const note = e.note ?? '';
  if (e.source === 'plan') {
    if (note === 'wie geplant') return t('wie geplant');
    if (note === 'wie geplant (automatisch)') return t('wie geplant (automatisch)');
    const [, auto, own] = note.match(/^Plan( \(automatisch\))?: ([^]*)$/) ?? [];
    if (own) return auto ? t('Plan (automatisch): {note}', { note: own }) : t('Plan: {note}', { note: own });
  }
  if (e.source === 'correction') return note.replace(/(^| · )Ende eingetragen von ([^:]+): /, (_, before: string, name: string) => `${before}${t('Ende eingetragen von {name}: ', { name })}`);
  return note;
}
/** Payslips are named by the app: "Lohnzettel November 2026". The German word stays, as it is on the paper. */
export function documentTitle(d: { kind: string; title: string }, t: Translate): string {
  const [, month, year, more = ''] = (d.kind === 'payslip' && d.title.match(/^Lohnzettel (\S+) (\d{4})(, [^]*)?$/)) || [];
  const at = MONTHS.findIndex((m) => m === month);
  if (at >= 0) return t('Lohnzettel {month}', { month: fmtMonth(Number(year), at + 1, t) }) + more;
  const [, annual, rest = ''] = (d.kind === 'annual' && d.title.match(/^Jahreslohnzettel (\d{4})(, [^]*)?$/)) || [];
  return annual ? t('Jahreslohnzettel {year}', { year: annual }) + rest : d.title;
}
/** When an entry about availability applies, e.g. "jeden Montag ab 14:00" or "24.12.–26.12.2026". */
export function availabilityText(a: Availability, t: Translate = de): string {
  const time = a.start && a.end ? ` ${a.start}–${a.end}` : a.start ? ` ${t('ab {time}', { time: a.start })}` : a.end ? ` ${t('bis {time}', { time: a.end })}` : '';
  if (a.weekday === null) return (a.from === a.to ? fmtDate(a.from!, { weekday: true }, t) : t('{from} bis {to}', { from: fmtDate(a.from!, { year: a.from!.slice(0, 4) !== a.to!.slice(0, 4) }), to: fmtDate(a.to!) })) + time;
  const limits = [a.from && t('ab {time}', { time: fmtDate(a.from) }), a.to && t('bis {time}', { time: fmtDate(a.to) })].filter(Boolean).join(' ');
  return `${t(EVERY[a.weekday - 1])}${time}${limits && ` (${limits})`}`;
}
/** Whole phrases: other languages bend the name of the day here. */
const EVERY = [tk('jeden Montag'), tk('jeden Dienstag'), tk('jeden Mittwoch'), tk('jeden Donnerstag'), tk('jeden Freitag'), tk('jeden Samstag'), tk('jeden Sonntag')];
export { placeLabel, placeText } from '@/domain/places';
export const TYPE_LABELS: Record<string, string> = { work: tk('Arbeit'), travel: tk('Reisezeit'), ride: tk('Reisezeit, nicht selbst gefahren'), oncall: tk('Rufbereitschaft') };
export const ROLE_LABELS: Record<string, string> = { owner: tk('Inhaber:in'), admin: tk('Admin'), manager: tk('Vorgesetzte:r'), payroll: tk('Lohnverrechnung'), employee: tk('Mitarbeiter:in') };
export const PERIOD_LABELS: Record<string, string> = { open: tk('Offen'), submitted: tk('Eingereicht'), approved: tk('Freigegeben'), exported: tk('Exportiert'), reopened: tk('Wieder geöffnet') };
export const CORRECTION_LABELS: Record<string, string> = { open: tk('Beantragt'), applied: tk('Übernommen'), rejected: tk('Abgelehnt'), withdrawn: tk('Zurückgezogen') };

/** "17:00–08:00", or "08:00–08:00 (24 h)". */
export const dutyHours = (d: Pick<DutyDay, 'start' | 'end'>) => `${d.start}–${d.end}${d.start === d.end ? ' (24 h)' : ''}`;
/** "Mo, 4.1. – So, 10.1.: Mo–Fr 17:00–08:00, Sa, So 08:00–08:00 (24 h)", or one after the other where weeks differ. */
export function dutyText(days: DutyDay[], t: Translate = de): string {
  const day = (d: string) => fmtDate(d, { weekday: true, year: false }, t);
  const [first, last] = [days[0], days[days.length - 1]];
  if (days.length === 1) return `${day(first.date)} ${dutyHours(first)}`;
  const span = `${day(first.date)} – ${day(last.date)}`;
  const kinds = [...new Set(days.map(dutyHours))];
  if (kinds.length === 1) return `${span}, ${kinds[0]}`;
  const on = (kind: string) => [...new Set(days.filter((d) => dutyHours(d) === kind).map((d) => isoWeekday(d.date)))].sort();
  if (days.length > 7 && kinds.reduce((n, k) => n + on(k).length, 0) > 7) return `${dutyText(days.slice(0, 7), t)}; ${dutyText(days.slice(7), t)}`;
  const names = (list: number[]) => {
    const run = list.length > 2 && list.every((d, i) => d === list[0] + i);
    return run ? `${t(WEEKDAYS_SHORT[list[0] - 1])}–${t(WEEKDAYS_SHORT[list[list.length - 1] - 1])}` : list.map((d) => t(WEEKDAYS_SHORT[d - 1])).join(', ');
  };
  return `${span}: ${kinds.map((k) => `${names(on(k))} ${k}`).join(', ')}`;
}

/** "Jänner, Februar und März" */
export const listOf = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names.at(-1)}` : names[0]);
