import { addDays } from './time';
import type { ISODate } from './types';

/**
 * Hours lost to the weather on building sites (BSchEG): the company pays 60 % of the wage and gets it back from the BUAK.
 * Since 1 November 2026 everybody has 320 hours a year, counted from November to October.
 */
export const BAD_WEATHER_MINUTES = 320 * 60;
export function badWeatherYear(day: ISODate): { from: ISODate; to: ISODate } {
  const year = Number(day.slice(0, 4)) - (day.slice(5) < '11-01' ? 1 : 0);
  return { from: `${year}-11-01`, to: addDays(`${year + 1}-11-01`, -1) };
}
export const WEATHER = { rain: 'Regen', snow: 'Schnee', frost: 'Frost oder Eis', wind: 'Sturm', heat: 'Hitze' } as const;
export type Weather = keyof typeof WEATHER;
