import ExcelJS from 'exceljs';
import { beforeAll, expect, it } from 'vitest';
import { readTimesheet } from '@/domain/read-timesheet';
import { buildTimesheetTemplate } from '@/lib/export/timesheet-template';

type Value = string | number;

/** Calculates the formulas of the file; it knows only the functions they use. */
class Sheets {
  private put = new Map<string, Value>();
  constructor(private wb: ExcelJS.Workbook) {}

  set(sheet: string, cell: string, value: Value) {
    this.put.set(`${sheet}!${cell}`, value);
  }
  get(sheet: string, cell: string): Value {
    const own = this.put.get(`${sheet}!${cell}`);
    if (own !== undefined) return own;
    const { formula, value } = this.wb.getWorksheet(sheet)!.getCell(cell);
    return formula ? this.calculate(formula, sheet) : value instanceof Date ? value.getTime() : ((value ?? '') as Value);
  }
  private calculate(formula: string, sheet: string): Value {
    const js = formula
      .split(/("[^"]*")/)
      .map((part) =>
        part.startsWith('"')
          ? part
          : part
              .replace(/(?:'?([A-Za-zÄÖÜäöü]+)'?!)?\$?([A-Z])\$?(\d+)(?::([A-Z])(\d+))?/g, (_, s, c, r, c2, r2) => (c2 ? `range('${s ?? sheet}','${c}',${r},'${c2}',${r2})` : `get('${s ?? sheet}','${c}${r}')`))
              .replace(/<>/g, '!==')
              .replace(/(?<![<>!=])=(?!=)/g, '===')
              .replace(/&/g, '+'),
      )
      .join('');
    const all = (list: unknown[]) => list.flat() as Value[];
    const env = {
      get: (s: string, c: string) => this.get(s, c),
      range: (s: string, c: string, r: number, c2: string, r2: number) => {
        const out: Value[] = [];
        for (let x = c.charCodeAt(0); x <= c2.charCodeAt(0); x++) for (let y = r; y <= r2; y++) out.push(this.get(s, String.fromCharCode(x) + y));
        return out;
      },
      IF: (is: boolean, yes: Value, no: Value) => (is ? yes : no),
      AND: (...a: boolean[]) => a.every(Boolean),
      OR: (...a: boolean[]) => a.some(Boolean),
      N: (v: Value) => (typeof v === 'number' ? v : 0),
      ROUND: (v: number, n: number) => Math.round(v * 10 ** n) / 10 ** n,
      COUNT: (...a: unknown[]) => all(a).filter((v) => typeof v === 'number').length,
      SUM: (...a: unknown[]) => all(a).reduce<number>((n, v) => n + (typeof v === 'number' ? v : 0), 0),
      // the second condition is always ">0"
      COUNTIFS: (a: Value[], v: Value, b: Value[]) => a.filter((x, i) => x === v && Number(b[i]) > 0).length,
    };
    return new Function(...Object.keys(env), `return (${js})`)(...Object.values(env)) as Value;
  }
}

const clock = (t: string) => (Number(t.split(':')[0]) * 60 + Number(t.split(':')[1])) / 1440;
let wb: ExcelJS.Workbook;
let sheets: Sheets;
/** Row 5 is the first of the month. */
const day = (sheet: string, d: number, from: string, to: string, pause = '') => {
  sheets.set(sheet, `C${d + 4}`, clock(from));
  if (to) sheets.set(sheet, `D${d + 4}`, clock(to));
  if (pause) sheets.set(sheet, `E${d + 4}`, clock(pause));
};
const result = (sheet: string, d: number) => ['G', 'I', 'J'].map((c) => sheets.get(sheet, `${c}${d + 4}`)).map((v) => (typeof v === 'string' ? v.trim() : v));

beforeAll(async () => {
  wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildTimesheetTemplate(2027)).buffer as ArrayBuffer);
  sheets = new Sheets(wb);
});

it('has a sheet for every month with its days and the Austrian holidays', () => {
  expect(wb.worksheets.map((w) => w.name)).toEqual(['Angaben', 'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']);
  const holidays: string[] = [];
  let days = 0;
  for (const w of wb.worksheets.slice(1))
    w.eachRow((row) => {
      if (!(row.getCell(1).value instanceof Date)) return;
      days++;
      if (row.getCell(6).value === 'Feiertag') holidays.push(`${(row.getCell(1).value as Date).toISOString().slice(0, 10)} ${row.getCell(2).value} ${row.getCell(11).value}`);
    });
  expect(days).toBe(365);
  expect(holidays).toHaveLength(13);
  expect(holidays).toContain('2027-01-06 Mi Heilige Drei Könige');
  expect(holidays).toContain('2027-03-29 Mo Ostermontag');
});

it('calculates hours, time account and vacation, and says what does not fit', () => {
  sheets.set('Angaben', 'B3', 'Lena Berger');
  sheets.set('Angaben', 'B16', 4.5);
  day('Jänner', 4, '7:00', '16:00', '0:30');
  day('Jänner', 5, '7:00', '14:30');
  day('Jänner', 7, '7:00', '20:30', '1:00');
  day('Jänner', 8, '6:00', '15:00', '0:30');
  sheets.set('Jänner', 'F15', 'Urlaub');
  sheets.set('Jänner', 'F16', 'Zeitausgleich');
  day('Jänner', 31, '22:00', '6:00', '0:30');
  // vacation filled down over a weekend, and half an hour typed as 0,5
  for (const r of [13, 14]) sheets.set('Jänner', `F${r}`, 'Urlaub');
  day('Jänner', 20, '7:00', '16:00', '12:00');
  day('Februar', 1, '14:00', '20:00');
  day('Februar', 2, '7:00', '');
  day('Februar', 3, '7:00', '13:00');
  expect(result('Jänner', 1)).toEqual(['', 0, '']);
  expect(result('Jänner', 4)).toEqual([8.5, 0.5, '']);
  expect(result('Jänner', 5)).toEqual([7.5, -0.5, 'Pause unter 30 Minuten.']);
  expect(result('Jänner', 7)).toEqual([12.5, 4.5, 'Mehr als 12 Stunden.']);
  expect(result('Jänner', 8)).toEqual([8.5, 0.5, 'Weniger als 11 Stunden Ruhe.']);
  expect(result('Jänner', 11)).toEqual(['', 0, '']);
  expect(result('Jänner', 12)).toEqual(['', -8, '']);
  expect(result('Jänner', 13)).toEqual(['', '', '']);
  expect(result('Jänner', 20)).toEqual([-3, -11, 'Pause prüfen.']);
  sheets.set('Jänner', 'E24', 0.5 / 24);
  expect(result('Jänner', 20)).toEqual([8.5, 0.5, '']);
  for (const c of ['C24', 'D24', 'E24']) sheets.set('Jänner', c, '');
  expect(result('Jänner', 31)).toEqual([7.5, 7.5, '']);
  // eight hours after the night shift of the month before
  expect(result('Februar', 1)).toEqual([6, -2, 'Weniger als 11 Stunden Ruhe.']);
  expect(result('Februar', 2)).toEqual(['', '', 'Beginn oder Ende fehlt.']);
  expect(result('Februar', 3)).toEqual([6, -2, '']);
  expect(['I36', 'I37', 'I38'].map((c) => sheets.get('Jänner', c))).toEqual([4.5, 4.5, 9]);
  expect(['I33', 'I34', 'I35'].map((c) => sheets.get('Februar', c))).toEqual([-4, 9, 5]);
  // the account goes on to the end of the year
  expect(sheets.get('Dezember', 'I38')).toBe(5);
  expect(['B14', 'B18', 'B19'].map((c) => sheets.get('Angaben', c))).toEqual([40, 1, 24]);
});

it('a filled in month can be pasted into the timesheet check', () => {
  const text = (v: Value, c: number) => (typeof v !== 'number' ? v : c === 1 ? new Date(v).toISOString().slice(0, 10).split('-').reverse().join('.') : c < 6 ? `${Math.floor(v * 24 + 1e-9)}:${String(Math.round(v * 1440) % 60).padStart(2, '0')}` : v.toFixed(2).replace('.', ','));
  const lines = [];
  for (let r = 1; r <= 41; r++) lines.push(Array.from({ length: 11 }, (_, i) => text(sheets.get('Jänner', `${String.fromCharCode(65 + i)}${r}`), i + 1)).join('\t'));
  const read = readTimesheet(lines.join('\n'), '2027-02-10');
  expect(read.shifts).toEqual([
    { person: 'Lena Berger', date: '2027-01-04', start: '07:00', end: '16:00', breakMinutes: 30 },
    { person: 'Lena Berger', date: '2027-01-05', start: '07:00', end: '14:30', breakMinutes: 0 },
    { person: 'Lena Berger', date: '2027-01-07', start: '07:00', end: '20:30', breakMinutes: 60 },
    { person: 'Lena Berger', date: '2027-01-08', start: '06:00', end: '15:00', breakMinutes: 30 },
    { person: 'Lena Berger', date: '2027-01-31', start: '22:00', end: '06:00', breakMinutes: 30 },
  ]);
  expect(read.unread).toEqual([]);
  expect(read.mixed).toBe(false);
});
