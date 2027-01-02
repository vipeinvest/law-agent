import 'server-only';
import ExcelJS from 'exceljs';
import { kmOf, routeOf, sumOf, tripAmount, VEHICLES, type Trip, type TripRules } from '@/domain/trips';
import { fmtDate } from '../format';
import { style } from './payroll-xlsx';

export interface TripLog {
  name: string;
  personnelNo: string | null;
  trips: Trip[];
}

/** The logbook: what the tax office wants to see for a mileage allowance, one line for each trip. */
export async function buildTripsXlsx(people: TripLog[], rules: TripRules): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  const ws = wb.addWorksheet('Fahrtenbuch');
  ws.columns = [
    { header: 'Person', key: 'name' },
    { header: 'Datum', key: 'date' },
    { header: 'Fahrzeug', key: 'vehicle' },
    { header: 'Von – nach', key: 'route' },
    { header: 'Zweck', key: 'purpose' },
    { header: 'Kilometerstand Beginn', key: 'odometer' },
    { header: 'Kilometerstand Ende (berechnet)', key: 'end' },
    { header: 'Kilometer', key: 'km' },
    { header: 'Mitfahrende', key: 'passengers' },
    { header: 'Kilometergeld €', key: 'euro' },
    { header: 'Stand', key: 'state' },
  ];
  for (const p of people)
    for (const t of p.trips)
      ws.addRow({ name: p.name, date: fmtDate(t.date), vehicle: VEHICLES[t.vehicle], route: routeOf(t), purpose: t.purpose, odometer: t.odometer, end: t.odometer === null ? null : Math.round(t.odometer + t.km), km: t.km, passengers: t.passengers || null, euro: t.refused ? null : (t.amount ?? tripAmount(t, rules)), state: t.refused ? `nicht übernommen: ${t.refused}` : t.paid ? 'abgerechnet' : 'offen' });
  ws.getColumn('km').numFmt = '0.0';
  ws.getColumn('euro').numFmt = '#,##0.00';
  style(ws);
  const sums = wb.addWorksheet('Summen');
  sums.columns = [
    { header: 'Personalnummer', key: 'pn' },
    { header: 'Person', key: 'name' },
    { header: 'Fahrten', key: 'n' },
    { header: 'Kilometer', key: 'km' },
    { header: 'Kilometergeld €', key: 'euro' },
  ];
  for (const p of people) {
    const trips = p.trips.filter((t) => !t.refused);
    sums.addRow({ pn: p.personnelNo ?? '', name: p.name, n: trips.length, km: kmOf(trips), euro: sumOf(trips, rules) });
  }
  sums.getColumn('km').numFmt = '0.0';
  sums.getColumn('euro').numFmt = '#,##0.00';
  style(sums);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
