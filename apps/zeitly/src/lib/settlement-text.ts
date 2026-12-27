import { paidOut } from '@/domain/settlement';
import type { Employment, PeriodSummary } from '@/domain/types';
import { de, type Translate } from '@/i18n/core';
import { payable } from './export/wages';
import { fmtH } from './format';

/** What became of the overtime of a month and what was booked by hand, line by line. German is the default (files, admin pages). */
export function settlementLines(s: PeriodSummary, t: Translate = de): Array<[string, string]> {
  const x = s.settlement;
  const out: Array<[string, number, boolean?]> = [[t('Arbeit am Feiertag, wird ausbezahlt'), s.holidayPaidMinutes ?? 0], [t('Im Dienstplan über den Vertrag hinaus'), s.rosterOverMinutes ?? 0, true]];
  if (x) {
    out.push([t('Überstunden, werden ausbezahlt'), x.paid50 + x.paid100], [t('Mehrarbeit, wird ausbezahlt'), x.paidExtra]);
    out.push([t('Als Zeit am Konto'), x.kept50 + x.kept100 + x.keptExtra], [t('Zuschlag als Zeit'), x.bonus, true]);
    if (x.bonusPaid) out.push([t('Zuschlag wird ausbezahlt für'), x.kept50 + x.kept100]);
    out.push([t('Mit dem Gehalt abgegolten (All-in)'), x.covered]);
  }
  out.push([t('Guthaben ausbezahlt'), -paidOut(s, 'payout') - paidOut(s, 'payout50'), true]);
  const lines = out.filter(([, minutes]) => minutes).map(([label, minutes, sign]): [string, string] => [label, fmtH(minutes, sign)]);
  return [...lines, ...(s.bookings ?? []).filter((b) => b.kind === 'correction').map((b): [string, string] => [t('Korrektur: {reason}', { reason: b.reason }), fmtH(b.minutes, true)])];
}

/** For lists: "6:00 h ausbezahlt, 4:00 h als Zeit, + 2:00 h Zuschlag". */
export function settlementShort(s: PeriodSummary): string | null {
  const x = s.settlement;
  if (!x || !(s.overtimeMinutes + s.mehrarbeitMinutes)) return null;
  const [paid, kept] = [x.paid50 + x.paid100 + x.paidExtra, x.kept50 + x.kept100 + x.keptExtra];
  return [paid && `${fmtH(paid)} ausbezahlt`, kept && `${fmtH(kept)} als Zeit`, x.bonus && `${fmtH(x.bonus, true)} Zuschlag`, x.bonusPaid && 'Zuschlag ausbezahlt', x.covered && `${fmtH(x.covered)} mit All-in abgegolten`].filter(Boolean).join(', ');
}

/** What payroll gets to pay out of a month on top of the usual wage. */
export function paidMinutes(s: PeriodSummary, emp: Employment): number {
  const p = payable(s, emp);
  return (s.settlement ? p.mehrarbeit + p.difference + p.ot50 + p.ot100 : 0) + p.payout + (s.holidayPaidMinutes ?? 0);
}

/** What approving a month decides beyond the usual hours, for lists in which nobody has looked into the month yet. */
export function beyondUsual(s: PeriodSummary, emp: Employment): string | null {
  const p = payable(s, emp);
  const reported = p.mehrarbeit + p.difference + p.ot50 + p.ot100;
  const covered = s.overtimeMinutes + s.mehrarbeitMinutes - reported;
  // without a rule the hours are reported to payroll and stay in the account as well
  const over = settlementShort(s) ?? [reported > 0 && `${fmtH(reported)}, werden der Lohnverrechnung gemeldet und bleiben am Zeitkonto`, covered > 0 && `${fmtH(covered)} mit All-in abgegolten`].filter(Boolean).join(', ');
  const payout = paidOut(s, 'payout') + paidOut(s, 'payout50');
  return [over && `Überstunden: ${over}`, payout > 0 && `Guthaben: ${fmtH(payout)} ausbezahlt`, s.holidayPaidMinutes && `Arbeit am Feiertag: ${fmtH(s.holidayPaidMinutes)} ausbezahlt`].filter(Boolean).join(' · ') || null;
}

/** Beyond 10 hours a day or 50 a week people choose themselves between money and time (§ 10 Abs 4 AZG). */
export const ownChoice = (s: PeriodSummary): boolean => s.overtimeMinutes > 0 && (s.days.some((d) => d.workedMinutes > 600) || s.weeks.some((w) => w.workedMinutes > 3000));
