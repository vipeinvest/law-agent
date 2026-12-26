import { fmtDateTime } from './format';
import type { VacationReminder } from './vacation-reminders';

/** "Hinweis am 3.9.2026, 08:12, gelesen am 4.9.2026, 07:50" */
export function reminderState(r: VacationReminder, timeZone: string): string {
  if (r.written) return `Schriftlich aufgefordert, vermerkt am ${fmtDateTime(r.at, timeZone)}`;
  const mail = { none: '', sent: ', E-Mail gesendet', sending: ', E-Mail ist unterwegs', failed: ', E-Mail ging nicht hinaus' }[r.mail];
  return `Hinweis am ${fmtDateTime(r.at, timeZone)}, ${r.readAt ? `gelesen am ${fmtDateTime(r.readAt, timeZone)}` : 'noch nicht gelesen'}${mail}`;
}
