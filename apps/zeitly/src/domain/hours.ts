/** Reading and writing hours the way people type them ("38,5", "38:30", "7 h 30", "730"). No database, no React. */
import { de, type Translate } from '@/i18n/core';
import { formatMinutes } from './time';

const UNIT = '(?:h|std\\.?|stunden?)';

function clean(text: string): string {
  return text.trim().toLowerCase().replace(/\u2212|\u2013/g, '-').replace(/\s+/g, ' ');
}

/**
 * Contract hours, balances and limits: decimal hours ("38,5", "38.5", "38,5 h") or h:mm ("38:30").
 * Returns minutes, or null when the text is not a clear number of hours.
 */
export function parseHours(text: string, opts: { signed?: boolean } = {}): number | null {
  const m = clean(text).match(new RegExp(`^([+-]?) ?(\\d{1,4})(?::([0-5]\\d)|[.,](\\d{1,2}))? ?${UNIT}?$`));
  if (!m) return null;
  if (m[1] && !opts.signed) return null;
  const minutes = Number(m[2]) * 60 + (m[3] ? Number(m[3]) : m[4] ? Math.round(Number(`0.${m[4]}`) * 60) : 0);
  return m[1] === '-' && minutes ? -minutes : minutes;
}

/** 12,5, -3, 4.5 or "25 Tage"; at most two decimals count. */
export function parseDays(text: string): number | null {
  const t = text.trim().replace(/^[−–]/, '-').replace(/ ?(tage?|at)$/i, '').replace(',', '.');
  return /^[+-]?\d{1,3}(\.\d+)?$/.test(t) ? Math.round(Number(t) * 100) / 100 || 0 : null;
}

/** Text for an hours field: decimal where that is exact with two digits, otherwise h:mm. parseHours() reads it back unchanged. */
export function formatHoursInput(minutes: number): string {
  const hundredths = (minutes / 60) * 100;
  if (Math.abs(hundredths - Math.round(hundredths)) > 1e-6) return formatMinutes(minutes);
  return String(Math.round(hundredths) / 100).replace('.', ',');
}

export type Duration = { kind: 'ok'; minutes: number } | { kind: 'ask'; options: number[] } | { kind: 'empty' } | { kind: 'bad' };

/**
 * Length of a working day: 7:30, 730, 7h30, 7,5 or 45 min.
 * "7.30" can mean 7 h 30 min or 7.30 hours (7 h 18 min), so the caller has to ask instead of guessing.
 */
export function parseDuration(text: string): Duration {
  const t = clean(text);
  if (!t) return { kind: 'empty' };
  const ok = (minutes: number): Duration => (minutes > 0 && minutes <= 1440 ? { kind: 'ok', minutes } : { kind: 'bad' });
  let m = t.match(/^(\d{1,2}):([0-5]\d)(?: ?h)?$/) ?? t.match(new RegExp(`^(\\d{1,2}) ?${UNIT} ?([0-5]?\\d) ?(?:m|min\\.?|minuten?)?$`)) ?? t.match(/^(\d{1,2})([0-5]\d)$/);
  if (m) return ok(Number(m[1]) * 60 + Number(m[2]));
  m = t.match(/^(\d{1,4}) ?(?:min\.?|minuten?)$/);
  if (m) return ok(Number(m[1]));
  m = t.match(new RegExp(`^(\\d{1,2}) ?(${UNIT})?$`));
  if (m) {
    const n = Number(m[1]);
    if (!m[2] && n > 24 && n < 60) return { kind: 'ask', options: [n] };
    return ok(n * 60);
  }
  m = t.match(new RegExp(`^(\\d{1,2})[.,](\\d{1,2}) ?(${UNIT})?$`));
  if (!m) return { kind: 'bad' };
  const decimal = Number(m[1]) * 60 + Math.round(Number(`0.${m[2]}`) * 60);
  const clock = Number(m[1]) * 60 + Number(m[2]);
  if (m[2].length === 1 || Number(m[2]) > 59 || decimal === clock) return ok(decimal);
  if (clock > 1440) return { kind: 'bad' };
  return { kind: 'ask', options: [clock, decimal] };
}

/** "7 Std 30 Min" – unambiguous wording for confirming an input. */
export function spellMinutes(minutes: number, t: Translate = de): string {
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return (minutes < 0 ? '−' : '') + ([h ? t('{n} Std', { n: h }) : '', m ? t('{n} Min', { n: m }) : ''].filter(Boolean).join(' ') || t('{n} Std', { n: 0 }));
}
