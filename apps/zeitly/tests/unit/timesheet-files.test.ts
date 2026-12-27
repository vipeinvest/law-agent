import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readTimesheet } from '@/domain/read-timesheet';
import { readXlsx } from '@/domain/read-xlsx';
import { textOfFiles } from '@/domain/timesheet-files';
import { buildTimesheetTemplate } from '@/lib/export/timesheet-template';

const TODAY = '2027-02-10';
type Cell = string | number | boolean | null | { v: ExcelJS.CellValue; f: string };
async function xlsx(sheets: Record<string, Cell[][]>, set?: (wb: ExcelJS.Workbook) => void): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    rows.forEach((row, r) =>
      row.forEach((c, i) => {
        if (c === null) return;
        const cell = ws.getCell(r + 1, i + 1);
        cell.value = typeof c === 'object' ? c.v : c;
        if (typeof c === 'object') cell.numFmt = c.f;
      }),
    );
  }
  set?.(wb);
  const out = await wb.xlsx.writeBuffer();
  return new Uint8Array(out as ArrayBuffer).slice().buffer;
}
const date = (n: number, f = 'dd.mm.yyyy') => ({ v: n, f }); // 46328 is 2.11.2026
const at = (h: number, f = 'hh:mm') => ({ v: h / 24, f });
const file = (name: string, data: ArrayBuffer) => ({ name, data });
const shifts = async (...files: Array<{ name: string; data: ArrayBuffer }>) => {
  const { text } = await textOfFiles(files, TODAY);
  return readTimesheet(text, TODAY).shifts.map((s) => `${s.person} ${s.date} ${s.start}-${s.end} ${s.breakMinutes}`);
};

describe('the text of an Excel file', () => {
  it('shows numbers as their format does', async () => {
    const cells: Array<[Cell, string]> = [
      [date(46328), '02.11.2026'],
      [date(46328, 'd. mmmm yyyy'), '02.11.2026'],
      [date(46328, 'ddd'), 'Mo'],
      [date(46328, '[$-C07]TTTT'), 'Mo'],
      [date(46328, 'dd'), '02.11.2026'],
      [date(46328, 'mmmm yyyy'), 'November 2026'],
      [at(7.5), '07:30'],
      [at(38.5, '[h]:mm'), '38:30'],
      [at(30), '06:00'],
      [{ v: 46328 + 7 / 24, f: 'dd.mm.yyyy hh:mm' }, '02.11.2026 07:00'],
      [{ v: 46328 + 7 / 24, f: 'hh:mm' }, '07:00'],
      [at(8 - 1 / 7200), '08:00'],
      [8.5, '8,5'],
      [{ v: 8, f: '0.00 "Std"' }, '8,00'],
      [{ v: 7.3, f: '#,##0.00' }, '7,30'],
      [{ v: 0.5, f: '0%' }, '50%'],
      [{ v: { formula: 'A1+1', result: 12.25 }, f: '0.00' }, '12,25'],
      [{ v: { richText: [{ text: 'Lena ' }, { text: 'Berger' }] }, f: 'General' }, 'Lena Berger'],
      ['Zeile\numgebrochen & <mehr>', 'Zeile umgebrochen & <mehr>'],
      ['"Wels"', '”Wels”'],
    ];
    const [sheet] = (await readXlsx(await xlsx({ T: [cells.map(([c]) => c)] })))!;
    expect(sheet.text.split('\t')).toEqual(cells.map(([, t]) => t));
  });

  it('keeps the columns, and leaves hidden sheets out', async () => {
    const data = await xlsx({ Eins: [['a', null, 'c'], [], [null, 'b']], Zwei: [['x']] }, (wb) => (wb.getWorksheet('Zwei')!.state = 'hidden'));
    expect(await readXlsx(data)).toEqual([{ name: 'Eins', text: 'a\t\tc\n\tb' }]);
  });

  it('knows files whose days count from 1904', async () => {
    const data = await xlsx({ T: [[date(46328 - 1462)]] }, (wb) => (wb.properties.date1904 = true));
    expect((await readXlsx(data))![0].text).toBe('02.11.2026');
  });

  it('says no to everything else', async () => {
    const good = new Uint8Array(await xlsx({ T: [['a']] }));
    for (const bytes of [new Uint8Array(), new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), new TextEncoder().encode('Datum;Von'), good.slice(0, good.length / 2)]) expect(await readXlsx(bytes.slice().buffer)).toBeNull();
    // damaged in the middle: an answer, whatever it is, and no error
    for (let i = 0; i < good.length; i += 97) {
      const bad = good.slice();
      bad[i] ^= 0xff;
      await readXlsx(bad.buffer);
    }
  });
});

describe('timesheets in files', () => {
  const H = ['Datum', 'Beginn', 'Ende', 'Pause'];
  const day = (n: number, from = 7, to = 16) => [date(n), at(from), at(to), at(0.5)];

  it('takes the template as it is filled in', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTimesheetTemplate(2027)).buffer as ArrayBuffer);
    // as Excel stores it: formulas with their results
    wb.getWorksheet('Angaben')!.getCell('B3').value = 'Lena Berger';
    for (const [sheet, row] of [['Jänner', 8], ['Februar', 5]] as const) {
      const ws = wb.getWorksheet(sheet)!;
      ws.getCell('A2').value = { formula: 'x', result: 'Name: Lena Berger' };
      ws.getCell(`C${row}`).value = 7 / 24;
      ws.getCell(`D${row}`).value = 16 / 24;
      ws.getCell(`E${row}`).value = 0.5 / 24;
      ws.getCell(`G${row}`).value = { formula: 'x', result: 8.5 };
    }
    const data = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer).slice().buffer;
    expect(await shifts(file('stundenliste-2027.xlsx', data))).toEqual(['Lena Berger 2027-01-04 07:00-16:00 30', 'Lena Berger 2027-02-01 07:00-16:00 30']);
    const { text } = await textOfFiles([file('stundenliste-2027.xlsx', data)], TODAY);
    expect(readTimesheet(text, TODAY)).toMatchObject({ unread: [], maybe: [], mixed: false });
  });

  it('takes the name from the file where the sheet has none', async () => {
    const lena = file('Stundenliste_Lena_Berger_2026.xlsx', await xlsx({ Tabelle1: [H, day(46328)] }));
    const paul = file('PaulKlein.xlsx', await xlsx({ Tabelle1: [H, day(46328, 8, 17)] }));
    const zoe = file('Krasniqi Stunden Nov.xlsx', await xlsx({ Tabelle1: [H, day(46328, 9, 18)] }));
    expect(await shifts(lena, paul, zoe)).toEqual(['Lena Berger 2026-11-02 07:00-16:00 30', 'Paul Klein 2026-11-02 08:00-17:00 30', 'Krasniqi 2026-11-02 09:00-18:00 30']);
    expect(await shifts(file('Stunden November.xlsx', lena.data))).toEqual([' 2026-11-02 07:00-16:00 30']);
  });

  it('takes the name or the month from the name of the sheet', async () => {
    expect(await shifts(file('Team.xlsx', await xlsx({ 'Lena Berger': [H, day(46328)], 'Paul Klein': [H, day(46328, 8, 17)] })))).toEqual(['Lena Berger 2026-11-02 07:00-16:00 30', 'Paul Klein 2026-11-02 08:00-17:00 30']);
    const month = [['Tag', 'Von', 'Bis'], [2, at(7), at(12)]];
    expect(await shifts(file('Lena Berger 2026.xlsx', await xlsx({ Oktober: month, November: month })))).toEqual(['Lena Berger 2026-10-02 07:00-12:00 null', 'Lena Berger 2026-11-02 07:00-12:00 null']);
  });

  it('does not count days to the month of the file before', async () => {
    const month = async (n: number) => await xlsx({ Tabelle1: [['Tag', 'Von', 'Bis'], [n, at(7), at(12)]] });
    const got = ['Berger Oktober 2026.xlsx', 'Berger_2026-11.xlsx', 'Berger 12.2026.xlsx', 'KleinSept2026.xlsx'];
    expect(await shifts(...(await Promise.all(got.map(async (n, i) => file(n, await month(i + 2))))))).toEqual(['Berger 2026-10-02 07:00-12:00 null', 'Berger 2026-11-03 07:00-12:00 null', 'Berger 2026-12-04 07:00-12:00 null', 'Klein 2026-09-05 07:00-12:00 null']);
    const { text, failed } = await textOfFiles([file(got[0], await month(2)), file('Klein.xlsx', await month(3))], TODAY);
    expect(failed).toMatchObject([{ name: 'Klein.xlsx', why: expect.stringContaining('nur der Tag') }]);
    expect(readTimesheet(text, TODAY).shifts).toHaveLength(1);
    // the only one: the page asks for the month
    expect(readTimesheet((await textOfFiles([file('Klein.xlsx', await month(3))], TODAY)).text, TODAY).needsMonth).toBe(true);
  });

  it('finds the columns below many lines without any', async () => {
    const head = Array.from({ length: 12 }, (_, i) => [`Hinweis ${'abcdefghijkl'[i]}`]);
    expect(await shifts(file('Lena Berger.xlsx', await xlsx({ T: [...head, H, day(46328)] })))).toEqual([expect.stringMatching(/2026-11-02 07:00-16:00 30$/)]);
  });

  it('reads Excel and CSV files together, and times that have the format of a date', async () => {
    const csv = new TextEncoder().encode('Datum;Von;Bis\n2.11.2026;7:00;12:00').buffer as ArrayBuffer;
    const mixed = await xlsx({ T: [H, [date(46328), { v: 8 / 24, f: 'dd.mm.yyyy' }, { v: 16 / 24, f: 'dd.mm.yyyy' }, 30]] });
    for (const order of [['Paul Klein.csv', 'Lena Berger.xlsx'], ['Lena Berger.xlsx', 'Paul Klein.csv']])
      expect((await shifts(...order.map((n) => file(n, n.endsWith('csv') ? csv : mixed)))).sort()).toEqual(['Lena Berger 2026-11-02 08:00-16:00 30', 'Paul Klein 2026-11-02 07:00-12:00 null']);
  });

  it('says when one table holds more than times', async () => {
    const more = async (sheets: Record<string, Cell[][]>) => (await textOfFiles([file('x.xlsx', await xlsx(sheets))], TODAY)).more;
    const row = [...day(46328), 'x'];
    expect(await more({ T: [['Zeiten der Firma'], [], [...H, 'Projekt'], row] })).toBe(true);
    expect(await more({ T: [[...H, 'Bemerkung'], row] })).toBe(true);
    for (const key of ['Personalnr.', 'Pers.-Nr', 'Personalnummer', 'Mitarbeiter-Nr', 'E-Mail']) expect(await more({ T: [[...H, key], row] }), key).toBe(true);
    // the template: a column for remarks in each of its months
    expect(await more({ Angaben: [['Name', 'Lena']], T: [[...H, 'Bemerkung'], row] })).toBe(false);
    expect(await more({ T: [H, [...day(46328), 'Projekt Nord']] })).toBe(false);
  });

  it('names what it cannot read', async () => {
    const text = new TextEncoder().encode('Name;Datum;Von;Bis\nMäx;2.11.2026;7:00;12:00').buffer as ArrayBuffer;
    const { text: got, failed } = await textOfFiles([file('alt.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]).buffer), file('preise.xlsx', await xlsx({ T: [['Schraube', 3]] })), file('liste.csv', text)], TODAY);
    expect(failed.map((f) => f.name)).toEqual(['alt.xls', 'preise.xlsx']);
    expect(readTimesheet(got, TODAY).shifts).toMatchObject([{ person: 'Mäx', date: '2026-11-02' }]);
  });
});
