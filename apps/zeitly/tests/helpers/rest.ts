import { addDays } from '@/domain/time';
import type { ISODate } from '@/domain/types';

/** Work that is over and a next shift that comes before eleven hours of rest are, whatever the clock says now. */
export function restAtThisHour(today: ISODate, now: string): { worked: ISODate; from: string; to: string; planned: ISODate; start: string; end: string; until: string } {
  if (now < '05:10') return { worked: addDays(today, -1), from: '15:00', to: '23:55', planned: today, start: '09:00', end: '17:00', until: '10:55' };
  if (now < '14:00') return { worked: addDays(today, -1), from: '22:00', to: '05:00', planned: today, start: '09:00', end: '17:00', until: '16:00' };
  return { worked: today, from: '07:00', to: '13:45', planned: addDays(today, 1), start: '00:15', end: '08:00', until: '00:45' };
}
