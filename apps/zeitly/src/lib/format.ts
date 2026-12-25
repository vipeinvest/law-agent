/** Client-safe formatting helpers (German, Austria). */
import type { Availability } from '@/domain/availability';
import { formatMinutes } from '@/domain/time';

export const WEEKDAYS_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const WEEKDAYS_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const MONTHS = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

export function fmtDate(iso: string, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const base = `${d}.${m}.${opts.year === false ? '' : y}`.replace(/\.$/, '.');
  return opts.weekday ? `${WEEKDAYS_SHORT[(wd + 6) % 7]}, ${base}` : base;
}

export function fmtDateLong(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS_LONG[(wd + 6) % 7]}, ${d}. ${MONTHS[m - 1]} ${y}`;
}

export function fmtMonth(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`;
}

export function fmtTime(iso: string | null | undefined, timeZone = 'Europe/Vienna'): string {
  if (!iso) return '–';
  return new Intl.DateTimeFormat('de-AT', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso));
}

export function fmtDateTime(iso: string | null | undefined, timeZone = 'Europe/Vienna'): string {
  if (!iso) return '–';
  return new Intl.DateTimeFormat('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso));
}

/** One figure before and after: "Soll 176:00 → 132:00". */
/** "Pause 12:00–12:30" where the times are on record, otherwise "Pause 30 min"; empty without a break. */
export function fmtBreaks(e: { breakMinutes: number; breaks?: Array<{ start: string; end: string }> | null }, timeZone?: string): string {
  if (e.breaks?.length) return `Pause ${e.breaks.map((b) => `${fmtTime(b.start, timeZone)}–${fmtTime(b.end, timeZone)}`).join(', ')}`;
  return e.breakMinutes > 0 ? `Pause ${e.breakMinutes} min` : '';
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
export function fmtDays(n: number): string {
  if (n === 0.5) return '½ Tag';
  return `${fmtNumber(n)} ${n === 1 ? 'Tag' : 'Tage'}`;
}

/** "4.1.2027" or "4.1. – 8.1.2027" */
export const fmtRange = (from: string, to: string) => (from === to ? fmtDate(from) : `${fmtDate(from, { year: from.slice(0, 4) !== to.slice(0, 4) })} – ${fmtDate(to)}`);

/** "25 Tage Anspruch + 5 Tage Übertrag − 2 Tage Korrektur" */
export function vacationParts(v: { year: number; start: { date: string; days: number } | null; carryOver: number | null; entitlement: number; corrections: number }): string {
  const signed = (n: number, label: string) => (n ? ` ${n < 0 ? '−' : '+'} ${fmtDays(Math.abs(n))} ${label}` : '');
  const base = v.start ? `Stand ${fmtDate(v.start.date)}: ${fmtDays(v.start.days)}` : `${fmtDays(v.entitlement)} Anspruch${signed(v.carryOver ?? 0, `Übertrag aus ${v.year - 1}`)}`;
  return base + signed(v.corrections, 'Korrektur');
}

/** "von 25 Tagen", "von 1 Tag" */
export const ofDays = (n: number) => (n === 1 || n === 0.5 ? `von ${fmtDays(n)}` : `von ${fmtNumber(n)} Tagen`);

export const ABSENCE_LABELS: Record<string, string> = {
  vacation: 'Urlaub',
  sick: 'Krankenstand',
  time_comp: 'Zeitausgleich',
  special_leave: 'Sonderurlaub',
  care_leave: 'Pflegefreistellung',
  training: 'Fortbildung',
  unpaid: 'Unbezahlt',
  other: 'Sonstiges',
};
/** "Urlaub (½) + Zeitausgleich (½)" – empty when the person was not away. */
export function absenceLabel(d: { absenceType?: string; absencePortion?: number; absences?: Array<{ type: string; portion: number }> }, half = '½'): string {
  const list = d.absences ?? (d.absenceType ? [{ type: d.absenceType, portion: d.absencePortion ?? 1 }] : []);
  return list.map((a) => ABSENCE_LABELS[a.type] + (a.portion === 0.5 ? ` (${half})` : '')).join(' + ');
}
/** When an entry about availability applies, e.g. "jeden Montag ab 14:00" or "24.12.–26.12.2026". */
export function availabilityText(a: Availability): string {
  const time = a.start && a.end ? ` ${a.start}–${a.end}` : a.start ? ` ab ${a.start}` : a.end ? ` bis ${a.end}` : '';
  if (a.weekday === null) return (a.from === a.to ? fmtDate(a.from!, { weekday: true }) : `${fmtDate(a.from!, { year: a.from!.slice(0, 4) !== a.to!.slice(0, 4) })} bis ${fmtDate(a.to!)}`) + time;
  const limits = [a.from && `ab ${fmtDate(a.from)}`, a.to && `bis ${fmtDate(a.to)}`].filter(Boolean).join(' ');
  return `jeden ${WEEKDAYS_LONG[a.weekday - 1]}${time}${limits && ` (${limits})`}`;
}
export { placeLabel } from '@/domain/places';
export const TYPE_LABELS: Record<string, string> = { work: 'Arbeit', travel: 'Reisezeit', oncall: 'Rufbereitschaft' };
export const ROLE_LABELS: Record<string, string> = { owner: 'Inhaber:in', admin: 'Admin', manager: 'Vorgesetzte:r', payroll: 'Lohnverrechnung', employee: 'Mitarbeiter:in' };
export const PERIOD_LABELS: Record<string, string> = { open: 'Offen', submitted: 'Eingereicht', approved: 'Freigegeben', exported: 'Exportiert', reopened: 'Wieder geöffnet' };
export const CORRECTION_LABELS: Record<string, string> = { open: 'Beantragt', applied: 'Übernommen', rejected: 'Abgelehnt', withdrawn: 'Zurückgezogen' };
