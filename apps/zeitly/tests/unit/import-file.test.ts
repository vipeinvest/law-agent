import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { decodeText, parseCsv, parseDate, parseEndTime, parseHireDate, parseMinutes, parseTime, parseWorkbook } from '@/lib/import-file';

const bytes = (s: string, enc: BufferEncoding) => {
  const b = Buffer.from(s, enc);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

describe('import files', () => {
  it('umlauts arrive whichever way Excel saved the CSV', () => {
    for (const enc of ['utf8', 'latin1'] as const) expect(decodeText(bytes('Brandstätter;Grüße', enc))).toBe('Brandstätter;Grüße');
    expect(decodeText(bytes('\ufeffBrandstätter', 'utf8'))).toBe('Brandstätter');
    expect(decodeText(bytes('\ufeffBrandstätter', 'utf16le'))).toBe('Brandstätter');
    expect(decodeText(new Uint8Array([0x80, 0x20, 0x96]).buffer)).toBe('€ –');
  });
  it('quoted fields keep separators, quotes and line breaks', () => {
    expect(parseCsv('Name;Notiz\r\n"Kern; Tobias";"sagte ""ja""\nund ging"\r\n\r\n;;\r\nMayer; x ')).toEqual([['Name', 'Notiz'], ['Kern; Tobias', 'sagte "ja"\nund ging'], ['Mayer', 'x']]);
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1,5\t2')).toEqual([['a', 'b'], ['1,5', '2']]);
    expect(parseCsv('')).toEqual([]);
    // the separator is what stands between the fields of most lines
    expect(parseCsv('Datum,Von,Notiz\n1.9.2026,08:00,"Lager; Kassa"\n2.9.2026,08:00,Bar; Service')[2]).toEqual(['2.9.2026', '08:00', 'Bar; Service']);
    expect(parseCsv('Café Rose; Wien\nName,Std\nAnna,20\nPaul,30')[1]).toEqual(['Name', 'Std']);
    expect(parseCsv('Café Rose, Hauptstr. 1, 1010 Wien\nTel. 01 234\nName;Std\nAnna;20,5')[3]).toEqual(['Anna', '20,5']);
    // a ";" in the last notes does not split a table with tabs
    expect(parseCsv('Name\tStd\tNotiz\nAnna\t20\t\nPaul\t30\t\nMia\t10\tMo; Mi\nJo\t10\tDi; Do')[3]).toEqual(['Mia', '10', 'Mo; Mi']);
    expect(parseCsv('Anna Huber 38,5 Std\nPaul Klein 20 Std')).toEqual([['Anna Huber 38,5 Std'], ['Paul Klein 20 Std']]);
  });
  it('a file keeps all its rows', async () => {
    const [sheet] = await parseWorkbook(bytes(`Datum;Dauer\n${'01.09.2026;8\n'.repeat(2500)}`, 'utf8'), 'x.CSV');
    expect(sheet.headers).toEqual(['Datum', 'Dauer']);
    expect(sheet.rows).toHaveLength(2500);
  });
  it('times of a sheet: the end of a night shift, hours beyond a day, and files that count from 1904', async () => {
    for (const date1904 of [false, true]) {
      const wb = new ExcelJS.Workbook();
      wb.properties.date1904 = date1904;
      const ws = wb.addWorksheet('Zeiten');
      ws.addRows([['Beginn', 'Ende', 'Woche'], [22 / 24, { formula: 'A2+8/24', result: 30 / 24 }, 38.5 / 24]]);
      ws.getCell('A2').numFmt = ws.getCell('B2').numFmt = 'hh:mm';
      ws.getCell('C2').numFmt = '[h]:mm';
      const [sheet] = await parseWorkbook((await wb.xlsx.writeBuffer()) as ArrayBuffer, 'x.xlsx');
      expect(sheet.rows[0].slice(0, 3), String(date1904)).toEqual(['22:00', '06:00', '38:30']);
    }
  });
  it('a cell with date and time gives both, also at midnight', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Zeiten');
    ws.addRows([['Beginn', 'Ende', 'Eintritt'], [46328 + 16 / 24, 46329, 46328]]);
    for (const c of ['A2', 'B2']) ws.getCell(c).numFmt = 'dd.mm.yyyy hh:mm';
    ws.getCell('C2').numFmt = 'dd.mm.yyyy';
    const [sheet] = await parseWorkbook((await wb.xlsx.writeBuffer()) as ArrayBuffer, 'x.xlsx');
    expect(sheet.headers).toEqual(['Beginn', 'Ende', 'Eintritt']);
    expect(sheet.rows[0]).toEqual(['2026-11-02 16:00', '2026-11-03 00:00', '2026-11-02']);
    expect(sheet.rows[0].slice(0, 2).map(parseTime)).toEqual(['16:00', '00:00']);
    expect(sheet.rows[0].map((c) => [parseDate(c), parseHireDate(c)])).toEqual([['2026-11-02', '2026-11-02'], ['2026-11-03', '2026-11-03'], ['2026-11-02', '2026-11-02']]);
    expect(parseTime('02.11.2026 07:30')).toBe('07:30');
  });
  it('seconds are cut off, also just before midnight', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Zeiten');
    const at = (h: number, m: number, s: number) => (h * 3600 + m * 60 + s) / 86400;
    ws.addRows([['A', 'B', 'C'], [at(23, 59, 40), at(8, 30, 40), at(8, 30, 0)]]);
    for (const c of ['A2', 'B2', 'C2']) ws.getCell(c).numFmt = 'hh:mm';
    expect((await parseWorkbook((await wb.xlsx.writeBuffer()) as ArrayBuffer, 'x.xlsx'))[0].rows[0].slice(0, 3)).toEqual(['23:59', '08:30', '08:30']);
  });
  it('an end that counts on over midnight belongs to a start', () => {
    expect([parseEndTime('26:00', '18:00'), parseEndTime('28:00', '08:00'), parseEndTime('26:00', null), parseEndTime('17:00', '08:00'), parseEndTime('24:30', '16:00')]).toEqual(['02:00', null, null, '17:00', '00:30']);
  });
  it('dates have to be in the calendar', () => {
    expect(['1.9.2026', '01.09.26', '2026-09-01', '01/09/2026', '2026-09-01T00:00:00Z', '01.09.2026 (Di)'].map(parseDate)).toEqual(Array(6).fill('2026-09-01'));
    expect(['31.02.2026', '2026-13-01', '29.02.2026', '1.9.', '01.09.202', '2026-09-011', '1.1.1900', ''].map(parseDate)).toEqual(Array(8).fill(null));
    expect(parseDate('29.02.2028')).toBe('2028-02-29');
    expect(['1.9.98', '01.09.1998', '1.9.20', '1.1.1949'].map(parseHireDate)).toEqual(['1998-09-01', '1998-09-01', '2020-09-01', null]);
  });
  it('times and durations', () => {
    expect(['8:30', '08.30', '08:30:00', '0,354166667'].map(parseTime)).toEqual(Array(4).fill('08:30'));
    expect([parseTime('24:00'), parseTime('25:00'), parseTime('8:75'), parseTime('24:01'), parseTime('0.9999999')]).toEqual(['00:00', null, null, null, '00:00']);
    expect(['7:30', '7,5', '450'].map(parseMinutes)).toEqual([450, 450, 450]);
    expect([parseMinutes('-1'), parseMinutes('x'), parseMinutes('')]).toEqual([null, null, null]);
  });
});
