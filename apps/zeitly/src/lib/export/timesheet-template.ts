import 'server-only';
import ExcelJS from 'exceljs';
import { statutoryHolidaysAT } from '@/domain/holidays';
import { addDays, isoWeekday, monthRange } from '@/domain/time';
import { MONTHS } from '../format';

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const INFO = 'Angaben';
/** Days start below the title, the name and the headings; then come the sums. */
const FIRST = 5;
const PALE = 'FFE9EFEE';
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const serial = (iso: string) => Math.round(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8))) / 86_400_000) + 25_569;

/**
 * A timesheet for one person and a whole year: a sheet for every month with the Austrian holidays, hours, time account
 * and hints on breaks and rest. Hours are decimals, because spreadsheets cannot show a negative time.
 */
export async function buildTimesheetTemplate(year: number): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  wb.calcProperties.fullCalcOnLoad = true;
  const info = wb.addWorksheet(INFO, { pageSetup: { paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1 } });
  info.columns = [{ width: 34 }, { width: 26 }, { width: 60 }];
  info.addRows([
    [`Stundenliste ${year}`],
    [],
    ['Name', ''],
    ['Betrieb', ''],
    [],
    ['Sollstunden am Tag', '', 'Trag ein, was vereinbart ist. 7,7 sind 7 Stunden und 42 Minuten, also 38,5 Stunden in der Woche.'],
    ...['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'].map((d, i) => [d, i < 5 ? 8 : 0]),
    ['In der Woche', { formula: 'SUM(B7:B13)' }],
    [],
    [`Zeitkonto am 1. Jänner ${year}`, 0, 'Plusstunden aus dem Vorjahr, Minusstunden mit Minus davor.'],
    [`Urlaubstage ${year}`, 25, 'Samt Resturlaub aus dem Vorjahr. 25 Tage sind fünf Wochen bei fünf Arbeitstagen.'],
    ['Davon genommen', { formula: MONTHS.map((m) => `COUNTIFS('${m}'!F${FIRST}:F${FIRST + 30},"Urlaub",'${m}'!H${FIRST}:H${FIRST + 30},">0")`).join('+') }],
    ['Noch offen', { formula: 'B17-B18' }],
    [],
    ['So geht es'],
    ['Jeder Monat hat ein eigenes Blatt. Trag Beginn, Ende und Pause als Uhrzeit ein, zum Beispiel 7:00, 16:00 und 0:30.'],
    ['Bei Urlaub, Krankenstand, Feiertag und Zeitausgleich wählst du die Art aus. Die Feiertage stehen schon drin.'],
    ['Tage ohne Eintrag ändern das Zeitkonto nicht.'],
    ['Die Hinweise kennen die allgemeinen Regeln für Erwachsene: höchstens 12 Stunden am Tag, 30 Minuten Pause bei mehr als 6 Stunden und 11 Stunden Ruhe bis zum nächsten Dienst. Kollektivverträge haben teils eigene. Eine Rechtsberatung ersetzt das nicht.'],
  ]);
  info.getCell('A1').font = { name: 'Calibri', bold: true, size: 18 };
  for (const row of [6, 14, 19, 21]) info.getRow(row).font = { name: 'Calibri', bold: true };
  for (const cell of ['B3', 'B4', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12', 'B13', 'B16', 'B17']) Object.assign(info.getCell(cell), { fill: fill('FFFFF7DA'), border: { bottom: { style: 'thin', color: { argb: 'FFB8A35A' } } }, alignment: { horizontal: 'left' } });
  for (let r = 7; r <= 19; r++) info.getCell(`B${r}`).alignment = { horizontal: 'left' };
  for (let r = 7; r <= 16; r++) info.getCell(`B${r}`).numFmt = '0.00';
  for (let r = 22; r <= 25; r++) info.mergeCells(`A${r}:C${r}`);
  for (const cell of ['C6', 'C16', 'C17', 'A22', 'A23', 'A24', 'A25']) info.getCell(cell).alignment = { wrapText: true, vertical: 'top' };
  info.getRow(6).height = 32;
  info.getRow(25).height = 48;

  const holidays = new Map(statutoryHolidaysAT(year).map((h) => [h.date, h.name]));
  MONTHS.forEach((name, m) => {
    const { from, to } = monthRange(year, m + 1);
    const ws = wb.addWorksheet(name, {
      views: [{ state: 'frozen', ySplit: FIRST - 1 }],
      pageSetup: { paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1, orientation: 'landscape', horizontalCentered: true, margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    });
    ws.columns = [12, 5, 9, 9, 9, 14, 10, 8, 12, 46, 24].map((width) => ({ width }));
    ws.getCell('A1').value = `Arbeitszeit ${name} ${year}`;
    ws.getCell('A1').font = { name: 'Calibri', bold: true, size: 16 };
    // "Name: …" is also what the timesheet check looks for when the sheet is pasted there
    ws.getCell('A2').value = { formula: `IF(${INFO}!B3="","Den Namen bitte auf dem Blatt ${INFO} eintragen","Name: "&${INFO}!B3)` };
    ws.getCell('J2').value = { formula: `IF(${INFO}!B4="","","Betrieb: "&${INFO}!B4)` };
    ws.getRow(FIRST - 1).values = ['Datum', 'Tag', 'Beginn', 'Ende', 'Pause', 'Art', 'Stunden', 'Soll', 'Plus/Minus', 'Hinweis', 'Bemerkung'];
    ws.getRow(FIRST - 1).font = { name: 'Calibri', bold: true };
    ws.getRow(FIRST - 1).eachCell((c, i) => Object.assign(c, { alignment: { horizontal: i < 10 ? 'center' : 'left' }, fill: fill(PALE), border: { bottom: { style: 'medium' } } }));

    let r = FIRST;
    for (let d = from; d <= to; d = addDays(d, 1), r++) {
      const wd = isoWeekday(d);
      const holiday = holidays.get(d);
      const row = ws.getRow(r);
      const times = `COUNT(C${r}:D${r})=2`;
      // the day before, for the rest in between; on the first of a month it is on another sheet
      const before = r > FIRST ? (c: string) => `${c}${r - 1}` : m ? (c: string) => `'${MONTHS[m - 1]}'!${c}${FIRST + Number(monthRange(year, m).to.slice(8)) - 1}` : null;
      const rest = before ? `IF(AND(${times},COUNT(${before('C')},${before('D')})=2),IF(ROUND(1440*(1+C${r}-${before('D')}-IF(${before('D')}<=${before('C')},1,0)),0)<660,"Weniger als 11 Stunden Ruhe. ",""),"")` : '""';
      row.values = [
        serial(d),
        DAYS[wd - 1],
        null,
        null,
        null,
        holiday ? 'Feiertag' : null,
        { formula: `IF(${times},ROUND(24*(D${r}-C${r}+IF(D${r}<=C${r},1,0)-N(E${r})),2),"")` },
        { formula: `${INFO}!$B$${6 + wd}` },
        { formula: `IF(OR(F${r}="Urlaub",F${r}="Krank",F${r}="Feiertag"),N(G${r}),IF(OR(G${r}<>"",F${r}="Zeitausgleich"),N(G${r})-H${r},""))` },
        { formula: `IF(COUNT(C${r}:D${r})=1,"Beginn oder Ende fehlt. ","")&IF(AND(${times},OR(24*N(E${r})>4,N(G${r})<=0)),"Pause prüfen. ","")&IF(N(G${r})>12,"Mehr als 12 Stunden. ","")&IF(AND(N(G${r})>6,ROUND(1440*N(E${r}),0)<30),"Pause unter 30 Minuten. ","")&${rest}` },
        holiday ?? null,
      ];
      row.getCell(1).numFmt = 'dd.mm.yyyy';
      for (const c of [3, 4, 5]) {
        row.getCell(c).numFmt = 'h:mm';
        // "0,5" typed for half an hour would be twelve hours
        row.getCell(c).dataValidation = c < 5 ? { type: 'decimal', operator: 'between', formulae: [0, 1], allowBlank: true, showErrorMessage: true, errorTitle: 'Uhrzeit', error: 'Bitte als Uhrzeit eintragen, zum Beispiel 7:00.' } : { type: 'decimal', operator: 'between', formulae: [0, 1 / 6], allowBlank: true, showErrorMessage: true, errorTitle: 'Pause', error: 'Bitte als Dauer bis 4:00 eintragen, zum Beispiel 0:30 für eine halbe Stunde.' };
      }
      row.getCell(6).dataValidation = { type: 'list', formulae: ['"Urlaub,Krank,Feiertag,Zeitausgleich"'], allowBlank: true, showErrorMessage: true, errorTitle: 'Art', error: 'Bitte aus der Liste wählen oder leer lassen.' };
      for (const c of [7, 8]) row.getCell(c).numFmt = '0.00';
      row.getCell(9).numFmt = '+0.00;-0.00;0.00';
      row.getCell(10).font = { name: 'Calibri', color: { argb: 'FFA61B1B' } };
      for (let c = 1; c <= 11; c++) {
        if (c < 10) row.getCell(c).alignment = { horizontal: 'center' };
        row.getCell(c).border = { bottom: { style: 'hair', color: { argb: 'FFB9C6C4' } } };
        if (wd > 5 || holiday) row.getCell(c).fill = fill('FFF1F4F3');
      }
    }
    const end = r - 1;
    const account = m ? `'${MONTHS[m - 1]}'!I${FIRST + Number(monthRange(year, m).to.slice(8)) + 2}` : `${INFO}!B16`;
    ws.getRow(r).values = ['Summe', null, null, null, null, null, { formula: `SUM(G${FIRST}:G${end})` }, null, { formula: `SUM(I${FIRST}:I${end})` }];
    ws.getRow(r + 1).values = ['Zeitkonto am Monatsanfang', null, null, null, null, null, null, null, { formula: account }];
    ws.getRow(r + 2).values = ['Zeitkonto am Monatsende', null, null, null, null, null, null, null, { formula: `I${r}+I${r + 1}` }];
    for (const n of [r, r + 1, r + 2]) {
      ws.getRow(n).font = { name: 'Calibri', bold: n !== r + 1 };
      ws.getCell(`G${n}`).numFmt = '0.00';
      for (const c of ['G', 'I']) ws.getCell(`${c}${n}`).alignment = { horizontal: 'center' };
      ws.getCell(`I${n}`).numFmt = '+0.00;-0.00;0.00';
    }
    ws.getRow(r).eachCell({ includeEmpty: true }, (c) => (c.border = { top: { style: 'medium' } }));
    ws.getCell(`A${r + 5}`).value = 'Datum, Unterschrift Dienstnehmer:in';
    ws.getCell(`J${r + 5}`).value = 'Datum, Unterschrift Dienstgeber:in';
    for (const c of ['A', 'B', 'C', 'D', 'E', 'J']) ws.getCell(`${c}${r + 5}`).border = { top: { style: 'thin' } };
  });
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

const made = new Map<number, Promise<Uint8Array>>();
/** The file of a year is the same for everybody. */
export function timesheetTemplate(year: number): Promise<Uint8Array> {
  const file = made.get(year) ?? buildTimesheetTemplate(year);
  made.set(year, file);
  file.catch(() => made.delete(year));
  return file;
}
/** The current year and the next one. */
export const templateYears = (today: string): [number, number] => [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1];
