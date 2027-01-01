import type { T } from '@/i18n/core';
import { fmtDays, fmtH } from './format';

export interface Saved {
  absence?: { status: string; type?: string; minutes?: number | null };
  days: number;
  /** Vacation left afterwards; null for other absences. */
  left: number | null;
  /** Minutes left in the time account after all time off, only for time off in lieu. */
  time?: number | null;
  unfilled?: number;
  /** For whoever entered it for somebody else: the first shift that needs a stand-in, and how many there are. */
  replace?: { count: number; monday: string; shift: string };
  told?: boolean;
  /** Of the same day off every week: days that were free or taken already. */
  skipped?: number;
}
/** What has happened, and what the person may still have to do. */
export function savedText(d: Saved, t: T): string {
  const approved = d.absence?.status === 'approved';
  const what = `${approved ? t('Eingetragen') : t('Antrag gesendet')}: ${d.absence?.minutes && d.days ? fmtH(d.absence.minutes) : fmtDays(d.days, t)}`;
  const parts = [d.time != null ? (d.time < 0 ? t('{what}, danach fehlen {time} am Zeitkonto.', { what, time: fmtH(-d.time) }) : t('{what}, danach bleiben {time} am Zeitkonto.', { what, time: fmtH(d.time) })) : d.left === null ? `${what}.` : d.left < 0 ? t('{what}, danach fehlen {days} Urlaub.', { what, days: fmtDays(-d.left, t) }) : t('{what}, danach bleiben {days} Urlaub.', { what, days: fmtDays(d.left, t) })];
  if (!d.days && d.absence?.type !== 'sick') parts.push(t('Diese Tage sind laut Vertrag, Dienstplan oder Feiertag ohnehin frei.'));
  if (d.told === undefined) return parts.join(' ');
  if (!approved) parts.push(d.told ? t('Deine Führungskraft wurde informiert.') : t('Deine Führungskraft sieht den Antrag in der App.'));
  else if (d.unfilled) parts.push(d.told ? t('Deine Führungskraft hat eine E-Mail mit deinen unbesetzten Schichten bekommen.') : t('Du bist in diesen Tagen eingeteilt, und deine Führungskraft konnte nicht per E-Mail informiert werden. Bitte ruf an.'));
  else parts.push(d.told ? t('Deine Führungskraft wurde informiert.') : t('Deine Führungskraft konnte nicht per E-Mail informiert werden. Bitte ruf an.'));
  return parts.join(' ');
}
