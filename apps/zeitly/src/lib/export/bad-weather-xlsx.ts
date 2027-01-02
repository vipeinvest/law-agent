import 'server-only';
import ExcelJS from 'exceljs';
import { BAD_WEATHER_MINUTES } from '@/domain/bad-weather';
import { formatMinutes } from '@/domain/time';
import type { WeatherHours } from '../bad-weather';
import { fmtDate } from '../format';
import { hoursDecimal } from './common';
import { style } from './payroll-xlsx';

/** One line for each person and day, and the sums with what is left of the year. */
export async function buildBadWeatherXlsx(people: WeatherHours[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  const ws = wb.addWorksheet('Schlechtwetter');
  ws.columns = [
    { header: 'Personalnummer', key: 'pn' },
    { header: 'Person', key: 'name' },
    { header: 'Datum', key: 'date' },
    { header: 'Ausgefallene Stunden', key: 'hours' },
    { header: 'Wetter', key: 'reason' },
    { header: 'Baustelle', key: 'project' },
    ...(people.some((p) => p.days.some((d) => d.over)) ? [{ header: 'Bitte prüfen', key: 'check' }] : []),
  ];
  for (const p of people) for (const d of p.days) ws.addRow({ pn: p.personnelNo, name: p.name, date: fmtDate(d.date), hours: hoursDecimal(d.minutes), reason: d.reason, project: d.project, check: d.over ? `${formatMinutes(d.over)} h mehr, als der Tag mit den gearbeiteten Stunden hat` : '' });
  ws.getColumn('hours').numFmt = '0.00';
  style(ws);
  const sums = wb.addWorksheet('Summen');
  sums.columns = [
    { header: 'Personalnummer', key: 'pn' },
    { header: 'Person', key: 'name' },
    { header: 'Stunden im Monat', key: 'hours' },
    { header: 'Stunden seit 1. November', key: 'year' },
    { header: 'Übrig von 320 Stunden', key: 'left' },
  ];
  for (const p of people) sums.addRow({ pn: p.personnelNo, name: p.name, hours: hoursDecimal(p.minutes), year: hoursDecimal(p.year), left: hoursDecimal(Math.max(0, BAD_WEATHER_MINUTES - p.year)) });
  for (const k of ['hours', 'year', 'left']) sums.getColumn(k).numFmt = '0.00';
  style(sums);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
