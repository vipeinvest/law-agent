import 'server-only';
import ExcelJS from 'exceljs';
import { journeyDays, minutesOf, worthOf, type Journey, type JourneyRules } from '@/domain/journeys';
import { fmtDate } from '../format';
import { style } from './payroll-xlsx';

export interface JourneyLog {
  name: string;
  personnelNo: string | null;
  journeys: Journey[];
}

/** The journeys as payroll and the tax office want to see them: when, where to, what for, and what is due for it. */
export async function buildJourneysXlsx(people: JourneyLog[], rules: JourneyRules, tz: string): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  const ws = wb.addWorksheet('Dienstreisen');
  ws.columns = [
    { header: 'Person', key: 'name' },
    { header: 'Beginn', key: 'from' },
    { header: 'Uhrzeit', key: 'fromTime' },
    { header: 'Ende', key: 'to' },
    { header: 'Uhrzeit', key: 'toTime' },
    { header: 'Dauer h', key: 'hours' },
    { header: 'Ziel', key: 'destination' },
    { header: 'Land', key: 'country' },
    { header: 'Zweck', key: 'purpose' },
    { header: 'Zwölftel', key: 'twelfths' },
    { header: 'Bezahlte Essen', key: 'meals' },
    { header: 'Taggeld €', key: 'day' },
    { header: 'Nächte pauschal', key: 'nights' },
    { header: 'Nächtigungsgeld €', key: 'night' },
    { header: 'Stand', key: 'state' },
  ];
  const sums = wb.addWorksheet('Summen');
  sums.columns = [
    { header: 'Personalnummer', key: 'pn' },
    { header: 'Person', key: 'name' },
    { header: 'Dienstreisen', key: 'n' },
    { header: 'Taggeld €', key: 'day' },
    { header: 'Nächtigungsgeld €', key: 'night' },
  ];
  for (const p of people) {
    const sum = { n: 0, day: 0, night: 0 };
    for (const j of p.journeys) {
      const worth = j.refused ? null : worthOf(j, rules, tz);
      if (!j.refused) sum.n++;
      sum.day += Math.round((worth?.day ?? 0) * 100);
      sum.night += Math.round((worth?.night ?? 0) * 100);
      ws.addRow({
        name: p.name,
        from: fmtDate(j.fromDate),
        fromTime: j.fromTime,
        to: fmtDate(j.toDate),
        toTime: j.toTime,
        hours: Math.round((minutesOf(j, tz) / 60) * 100) / 100,
        destination: j.destination,
        country: j.country ?? 'Inland',
        purpose: j.purpose,
        // what was paid may have followed other rates than those of today
        twelfths: j.country || j.paid ? null : journeyDays(j, rules, tz).reduce((n, d) => n + d.twelfths, 0),
        meals: Object.values(j.meals).reduce((n, m) => n + m, 0) || null,
        day: worth?.day ?? null,
        nights: j.nights || null,
        night: worth?.night ?? null,
        state: j.refused ? `nicht übernommen: ${j.refused}` : j.paid ? 'abgerechnet' : j.nothingDue ? 'nichts zu zahlen' : worth ? 'offen' : 'offen, Satz für das Ausland fehlt',
      });
    }
    sums.addRow({ pn: p.personnelNo ?? '', name: p.name, n: sum.n, day: sum.day / 100, night: sum.night / 100 });
  }
  for (const [sheet, keys] of [[ws, ['day', 'night']], [sums, ['day', 'night']]] as const) for (const k of keys) sheet.getColumn(k).numFmt = '#,##0.00';
  ws.getColumn('hours').numFmt = '0.00';
  style(ws);
  style(sums);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
