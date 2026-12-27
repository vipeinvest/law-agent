import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readTimesheet } from '@/domain/read-timesheet';
import { readXlsx } from '@/domain/read-xlsx';
import { textOfFiles } from '@/domain/timesheet-files';
import { buildZip } from '@/lib/export/zip';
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
      [{ v: 46329, f: 'dd.mm.yyyy hh:mm' }, '03.11.2026 00:00'],
      [{ v: 130, f: '00":"00' }, '1:30'],
      ['Zeile\numgebrochen & <mehr>', 'Zeile umgebrochen & <mehr>'],
      ['"Wels"', '”Wels”'],
    ];
    const [sheet] = (await readXlsx(await xlsx({ T: [cells.map(([c]) => c)] })))!;
    expect(sheet.text.split('\t')).toEqual(cells.map(([, t]) => t));
  });

  it('keeps the columns, and leaves hidden sheets out', async () => {
    const data = await xlsx({ Eins: [['a', null, 'c'], [], [null, 'b']], Zwei: [['x']] }, (wb) => (wb.getWorksheet('Zwei')!.state = 'hidden'));
    expect(await readXlsx(data)).toEqual([{ name: 'Eins', text: 'a\t\tc\n\tb', hidden: 0 }]);
  });

  it('knows files whose days count from 1904', async () => {
    const data = await xlsx({ T: [[date(46328 - 1462)]] }, (wb) => (wb.properties.date1904 = true));
    expect((await readXlsx(data))![0].text).toBe('02.11.2026');
  });

  it('marks formulas without a result and errors, and leaves out what is hidden', async () => {
    const data = await xlsx({ T: [['a', 'b', 'c'], [{ v: { formula: 'A1' }, f: 'General' }, { v: { error: '#REF!' }, f: 'General' }, 'c'], ['x', 'y', 'z']] }, (wb) => {
      wb.getWorksheet('T')!.getRow(3).hidden = true;
      wb.getWorksheet('T')!.getColumn(3).hidden = true;
    });
    expect(await readXlsx(data)).toEqual([{ name: 'T', text: 'a\tb\n#LEER\t#REF!', hidden: 1, whole: 'a\tb\tc\n#LEER\t#REF!\tc', unseen: [2] }]);
  });

  it('is done with a file made to keep it busy', async () => {
    for (const filler of ['<c ', '<rPh ', '<rPh>', '<c>']) {
      const part = (name: string, xml: string) => ({ name, content: new TextEncoder().encode(xml) });
      const made = buildZip([
        part('xl/workbook.xml', '<workbook><sheets><sheet name="T" r:id="r1"/></sheets></workbook>'),
        part('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>'),
        part('xl/worksheets/sheet1.xml', `<worksheet><sheetData><row r="1">${filler.repeat(2_000_000)}</row></sheetData></worksheet>`),
        part('xl/sharedStrings.xml', `<sst><si>${filler.repeat(2_000_000)}<t>a</t></si></sst>`),
      ]);
      const t = performance.now();
      expect(await readXlsx(made.slice().buffer)).toHaveLength(1);
      expect(performance.now() - t, filler).toBeLessThan(5000);
    }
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
    for (const key of ['KST', 'Leistung', 'Ort', 'Task', 'Benutzer']) expect(await more({ T: [...Array.from({ length: 40 }, () => ['Hinweis']), [...H, key], row] }), key).toBe(true);
    expect(await more({ T: [[...H, 'Projekt', 'Tag', 'Überstunden'], [...day(46328), null, 'Mo', 1]] })).toBe(false);
    expect(await more({ T: [['Name', 'Datum', 'Von', 'Bis', 'Stunden'], ['Anna', date(46328), at(7), at(12), 5], ['Paul', date(46328), null, null, 8]] })).toBe(true);
    // the template: a column for remarks in each of its months
    expect(await more({ Angaben: [['Name', 'Lena']], T: [[...H, 'Bemerkung'], row] })).toBe(false);
    expect(await more({ T: [H, [...day(46328), 'Projekt Nord']] })).toBe(false);
  });

  it('says which columns do not come along from several files', async () => {
    const data = await xlsx({ T: [[...H, 'Projekt'], [...day(46328), 'Nord']] });
    expect(await textOfFiles([file('Lena Berger.xlsx', data), file('Paul Klein.xlsx', data)], TODAY)).toMatchObject({ more: false, lost: ['Projekt'] });
    const numbered = await xlsx({ T: [['Personalnr', ...H], [17, ...day(46328)]] });
    expect(await textOfFiles([file('a.xlsx', numbered), file('b.xlsx', numbered)], TODAY)).toMatchObject({ lost: [] });
  });

  it('keeps files apart whose names differ by a number', async () => {
    const [a, b] = [await xlsx({ T: [H, day(46328)] }), await xlsx({ T: [H, day(46329)] })];
    const people = async (...n: string[]) => [...new Set((await shifts(file(n[0], a), file(n[1], b))).map((s) => s.split(' 2026')[0]))];
    for (const n of [['Mitarbeiter 1.xlsx', 'Mitarbeiter 2.xlsx'], ['MA01.xlsx', 'MA02.xlsx'], ['Personal-Nr 17.xlsx', 'Personal-Nr 18.xlsx'], ['4711.xlsx', '4712.xlsx'], ['Scan 001.xlsx', 'Scan 002.xlsx'], ['Mappe1.xlsx', 'Mappe1 (1).xlsx'], ['Stundenliste.xlsx', 'Stundenliste (1).xlsx']]) expect(await people(...n), n[0]).toHaveLength(2);
    for (const n of [['Berger 10-2026.xlsx', 'Berger 11-2026.xlsx'], ['Berger KW45.xlsx', 'Berger KW 46.xlsx'], ['Lena Berger 1.xlsx', 'Lena Berger 2.xlsx'], ['Berger_2026_10.xlsx', 'Berger_2026_11.xlsx']]) expect(await people(...n), n[0]).toHaveLength(1);
  });

  it('counts a file once, the worked times without the planned ones, and the name in the sheet before its tab', async () => {
    const lena = await xlsx({ T: [H, day(46328)] });
    const twice = await textOfFiles([file('Lena Berger.xlsx', lena), file('Lena Berger (1).xlsx', lena)], TODAY);
    expect(readTimesheet(twice.text, TODAY).shifts).toHaveLength(1);
    expect(twice.failed).toMatchObject([{ name: 'Lena Berger (1).xlsx', why: 'dieselbe Datei noch einmal' }]);
    // the same times of two people are no copy
    expect(await shifts(file('Lena Berger.xlsx', lena), file('Paul Klein.xlsx', lena))).toHaveLength(2);
    const plan = await textOfFiles([file('Lena Berger.xlsx', await xlsx({ Soll: [H, day(46328)], Ist: [H, day(46328, 8, 17)] }))], TODAY);
    expect(readTimesheet(plan.text, TODAY).shifts).toMatchObject([{ start: '08:00' }]);
    expect(plan.failed).toMatchObject([{ name: 'Lena Berger.xlsx, Soll' }]);
    expect(await shifts(file('Team.xlsx', await xlsx({ Anna: [['Name:', 'Paul Klein'], H, day(46328)], 'Lena 11': [H, day(46329)] })))).toEqual(['Paul Klein 2026-11-02 07:00-16:00 30', 'Lena 2026-11-03 07:00-16:00 30']);
  });

  it('takes the month from the name of the sheet in every way people write it', async () => {
    const rows = [['Tag', 'Von', 'Bis'], [2, at(7), at(12)]];
    for (const [a, b] of [['Okt', 'Nov'], ['10', '11'], ['2026-10', '2026-11'], ['10_2026', '11_2026'], ['10 Oktober', '11 November'], ['Lena Berger Okt', 'Lena Berger Nov']])
      expect((await shifts(file('Lena Berger 2026.xlsx', await xlsx({ [a]: rows, [b]: rows })))), a).toEqual(['Lena Berger 2026-10-02 07:00-12:00 null', 'Lena Berger 2026-11-02 07:00-12:00 null']);
  });

  it('knows a sheet by the short name of its month, and sends nothing but hours to the columns', async () => {
    const rows = [['Tag', 'Von', 'Bis'], [2, at(7), at(12)]];
    expect(await shifts(file('Zeiten.xlsx', await xlsx({ 'Jan 26': rows, 'Feb 26': rows })))).toEqual([' 2026-01-02 07:00-12:00 null', ' 2026-02-02 07:00-12:00 null']);
    expect(await shifts(file('Zeiten.xlsx', await xlsx({ Okt: rows, Nov: rows })))).toEqual([' 2026-10-02 07:00-12:00 null', ' 2026-11-02 07:00-12:00 null']);
    const hours = await xlsx({ T: [['Name', 'Datum', 'Stunden'], ['Anna', date(46328), 8.5]] });
    expect((await textOfFiles([file('a.xlsx', hours)], TODAY)).more).toBe(true);
  });

  it('does not read past cells without a result', async () => {
    const none = (f: string) => ({ v: { formula: 'x' }, f });
    const { text } = await textOfFiles([file('Lena Berger.xlsx', await xlsx({ T: [H, day(46328), [none('dd.mm.yyyy'), at(7), at(16), at(0.5)], [date(46330), at(7), none('hh:mm'), at(0.5)], [date(46331), at(7), at(16), none('hh:mm')]] }))], TODAY);
    const got = readTimesheet(text, TODAY);
    expect(got.shifts).toHaveLength(1);
    expect(got.unread).toHaveLength(3);
    expect(got.unread[2].why).toBe('Formel ohne Ergebnis: Datei in Excel öffnen und speichern');
    // a name nobody has worked out is not the one above it
    const who = await textOfFiles([file('Zeiten.xlsx', await xlsx({ T: [['Name', ...H], ['Anna', ...day(46328)], [none('General'), ...day(46329)]] }))], TODAY);
    expect(readTimesheet(who.text, TODAY)).toMatchObject({ shifts: [{ person: 'Anna', date: '2026-11-02' }], unread: [{ why: 'Formel ohne Ergebnis: Datei in Excel öffnen und speichern' }] });
    expect(await textOfFiles([file('Zeiten.xlsx', await xlsx({ T: [H, [none('dd.mm.yyyy'), at(7), none('hh:mm'), at(0.5)]] }))], TODAY)).toMatchObject({ more: false });
  });

  const sheet = async (rows: Cell[][], set?: (wb: ExcelJS.Workbook) => void) => file('Zeiten.xlsx', await xlsx({ T: rows }, set));
  const got = async (...files: Array<{ name: string; data: ArrayBuffer }>) => {
    const r = await textOfFiles(files, TODAY);
    return { ...r, ...readTimesheet(r.text, TODAY) };
  };
  const names = (r: { shifts: Array<{ person: string }> }) => [...new Set(r.shifts.map((s) => s.person))];

  it('does not send a list with several titles, or with days alone, to the columns', async () => {
    const head = [...H, 'Projekt'];
    const two = await got(await sheet([['Vera Mehl'], head, [...day(46328), 'Nord'], ['Paul Klein'], head, [...day(46330), 'Nord']]));
    expect(two).toMatchObject({ more: false, lost: ['Projekt'] });
    expect(names(two)).toEqual(['Vera Mehl', 'Paul Klein']);
    expect(await got(await sheet([['November 2026'], ['Tag', 'Von', 'Bis', 'Projekt'], [2, at(7), at(12), 'Nord']]))).toMatchObject({ more: false, lost: ['Projekt'], shifts: [{ date: '2026-11-02' }] });
    const hours = ['Datum', 'Stunden'];
    expect((await got(await sheet([['Vera Mehl'], hours, [date(46328), 8], ['Paul Klein'], hours, [date(46329), 8]]))).more).toBe(false);
    expect((await got(await sheet([['Vera Mehl'], hours, [date(46328), 8], ['Paul Klein'], [date(46329), 8]]))).more).toBe(false);
    for (const h of ['Km', 'Kilometer', 'Diäten', 'Taggeld', 'Zulage', 'Schicht', 'Schichtart', 'Dienst', 'Dienstart', 'Geprüft', 'Kontrolle', 'Bestätigt', 'Freigabe', 'Signatur', 'Paraphe', 'Monat', 'Kalenderwoche', 'ZA', 'Ausgleich', 'Abwesenheit', 'Fahrzeit', 'Regelzeit', 'Dezimal', 'Betrag', 'Lohn', '€', '50%', 'Ü', 'X'])
      expect((await got(await sheet([[...H, h], [...day(46328), 'x1']]))).more, h).toBe(false);
  });

  it('keeps a hidden column that says who, when or how long the break was, and names the others', async () => {
    const hide = (...n: number[]) => (wb: ExcelJS.Workbook) => n.forEach((i) => (wb.worksheets[0].getColumn(i).hidden = true));
    const who = await got(await sheet([['Name', ...H], ['Anna', ...day(46328)], ['Paul', ...day(46328, 16, 20)]], hide(1)));
    expect(names(who)).toEqual(['Anna', 'Paul']);
    expect(who.failed).toEqual([]);
    expect(await got(await sheet([H, day(46328)], hide(4)))).toMatchObject({ shifts: [{ breakMinutes: 30 }] });
    expect(await got(await sheet([['Datum', 'Von', 'Bis', 'Pause von', 'Pause bis'], [date(46328), at(7), at(16), at(12), at(12.5)]], hide(4, 5)))).toMatchObject({ shifts: [{ breakMinutes: 30 }] });
    expect(await got(await sheet([H, day(46328)], hide(1)))).toMatchObject({ shifts: [{ date: '2026-11-02' }] });
    const other = await got(await sheet([[...H, 'Projekt', 'Netto'], [...day(46328), 'Nord', 8]], hide(5, 6)));
    expect(other).toMatchObject({ more: false, failed: [{ why: 'ausgeblendete Spalten: Projekt, Netto' }] });
    // two breaks, one of them hidden: what one sees counts
    expect(await got(await sheet([[...H, 'Pause alt'], [...day(46328), at(1)]], hide(5)))).toMatchObject({ shifts: [{ breakMinutes: 30 }], failed: [{ why: 'ausgeblendete Spalte: Pause alt' }] });
  });

  it('does not take the midnight of a date for the beginning', async () => {
    const f = 'yyyy-mm-dd h:mm:ss';
    for (const front of [[], ['Anna']]) expect(await got(await sheet([46328, 46329].map((d) => [...front, date(d, f), at(7), at(16), at(0.5)])))).toMatchObject({ shifts: [{ start: '07:00', end: '16:00', breakMinutes: 30 }, { start: '07:00' }] });
    expect(await got(await sheet([['', date(46328, f), date(46329, f), date(46330, f)], ['Anna', '7:00-16:00', '7:00-15:00', '7:00-12:00']]))).toMatchObject({ shifts: [{ person: 'Anna', date: '2026-11-02', start: '07:00' }, { date: '2026-11-03' }, { date: '2026-11-04' }] });
    // somebody who does begin at midnight
    expect(await got(await sheet([[date(46328, f), { v: 46328.25, f }]]))).toMatchObject({ shifts: [{ start: '00:00', end: '06:00' }] });
    expect(await got(await sheet([[date(46328, f), at(6), at(0.5)]]))).toMatchObject({ shifts: [{ start: '00:00', end: '06:00', breakMinutes: 30 }] });
  });

  it('sees that a formula has no result also when its value is there and empty', async () => {
    const data = async (cell: string) => {
      const files = {
        'xl/workbook.xml': '<workbook><sheets><sheet name="T" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/s.xml"/></Relationships>',
        'xl/worksheets/s.xml': `<worksheet><sheetData><row><c>${cell}</c><c t="str"><f>A1</f><v></v></c><c><v>5</v></c></row></sheetData></worksheet>`,
      };
      return new Uint8Array(buildZip(Object.entries(files).map(([name, xml]) => ({ name, content: new TextEncoder().encode(xml) })))).slice().buffer;
    };
    for (const cell of ['<f>A3+1</f><v></v>', '<f>A3+1</f><v/>', '<f>A3+1</f><v />', '<f>A3+1</f>']) expect((await readXlsx(await data(cell)))?.[0].text, cell).toBe('#LEER\t\t5');
  });

  it('believes the name above the table before the user who typed it', async () => {
    const title = [['Name: Lena Berger'], ['Datum', 'Von', 'Bis', 'Benutzer']];
    expect(names(await got(await sheet([...title, [date(46328), at(7), at(12), 'admin'], [date(46329), at(7), at(12), 'lena']])))).toEqual(['Lena Berger']);
    expect(names(await got(await sheet([['Lena Berger'], ['Datum', 'Von', 'Bis', 'Personalnr'], [date(46328), at(7), at(12), 17], [date(46329), at(7), at(12), 17]])))).toEqual(['Lena Berger']);
    // the name of the boss above the numbers of several people
    expect(names(await got(await sheet([['Lena Berger'], ['Datum', 'Von', 'Bis', 'Personalnr'], [date(46328), at(7), at(12), 17], [date(46328), at(7), at(12), 18]])))).toEqual(['17', '18']);
  });

  it('takes bare numbers of sheets for months only where nothing speaks against it', async () => {
    const rows = (d: number): Cell[][] => [['Tag', 'Von', 'Bis'], [d, at(7), at(12)]];
    const weeks = await xlsx({ 1: rows(2), 2: rows(9), 3: rows(16) });
    expect((await got(file('Stunden November 2026.xlsx', weeks))).shifts.map((s) => s.date)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16']);
    const open = await textOfFiles([file('Zeiten.xlsx', weeks)], TODAY);
    expect(open.text + open.failed.map((f) => f.why)).not.toMatch(/Jänner|Februar/);
    expect((await got(file('Zeiten 2026.xlsx', await xlsx({ 9: rows(2), 10: rows(2) })))).shifts.map((s) => s.date)).toEqual(['2026-09-02', '2026-10-02']);
    expect((await got(file('Lena Berger 2026.xlsx', await xlsx({ Jan: rows(7), Feb: rows(2), Mär: rows(2) })))).shifts).toMatchObject([{ person: 'Lena Berger', date: '2026-01-07' }, { date: '2026-02-02' }, { date: '2026-03-02' }]);
    expect(names(await got(file('Zeiten.xlsx', await xlsx({ 'August Huber': [H, day(46328)], 'Paul Klein': [H, day(46328)] }))))).toEqual(['August Huber', 'Paul Klein']);
  });

  it('counts files of one person for different days as one', async () => {
    const [a, b] = [await xlsx({ T: [H, day(46328)] }), await xlsx({ T: [H, day(46329)] })];
    for (const [x, y] of [['Krasniqi_2026-11-30', 'Krasniqi_2026-12-31'], ['Krasniqi 10', 'Krasniqi 11'], ['Krasniqi 10-26', 'Krasniqi 11-26'], ['Krasniqi KW 45-46', 'Krasniqi KW 47-48'], ['Krasniqi 45. Woche', 'Krasniqi 46. Woche'], ['Krasniqi 1-15 Nov', 'Krasniqi 16-30 Nov'], ['Krasniqi Teil 1', 'Krasniqi Teil 2'], ['Krasniqi Q3', 'Krasniqi Q4'], ['01_Krasniqi', '02_Krasniqi'], ['Krasniqi', 'Krasniqi (1)']])
      expect(names(await got(file(`${x}.xlsx`, a), file(`${y}.xlsx`, b))), x).toEqual(['Krasniqi']);
    // the same days: two people
    expect(names(await got(file('Krasniqi 1.xlsx', a), file('Krasniqi 2.xlsx', await xlsx({ T: [H, day(46328, 8, 17)] }))))).toHaveLength(2);
  });

  it('believes a name in the sheet before its tab, unless all sheets have the same', async () => {
    const own = (name: string, d: number) => [[name], H, day(d)];
    expect(names(await got(file('T.xlsx', await xlsx({ Anna: own('Lena Berger', 46328) }))))).toEqual(['Lena Berger']);
    expect(names(await got(file('T.xlsx', await xlsx({ Anna: own('Lena Berger', 46328), Paul: own('Lena Berger', 46328) }))))).toEqual(['Anna', 'Paul']);
    expect(names(await got(file('T.xlsx', await xlsx({ Anna: own('Anna Berger', 46328), Paul: own('Paul Klein', 46328) }))))).toEqual(['Anna Berger', 'Paul Klein']);
  });

  it('knows the comparison of planned and worked times for worked ones', async () => {
    for (const tab of ['Soll-Ist', 'Soll-Ist-Vergleich', 'Soll_Ist Nov']) expect((await got(file('Lena Berger.xlsx', await xlsx({ [tab]: [H, day(46328)] })))).shifts, tab).toHaveLength(1);
    // beside a sheet of its own for the worked times it would count them twice
    const both = await got(file('Lena Berger.xlsx', await xlsx({ Soll: [H, day(46328)], Ist: [H, day(46328, 8, 17)], 'Soll-Ist': [H, day(46328, 8, 17)] })));
    expect(both).toMatchObject({ shifts: [{ start: '08:00' }], failed: [{ why: 'der Plan, nicht die gearbeiteten Zeiten' }, { why: 'der Vergleich mit dem Plan' }] });
    expect((await got(file('Lena Berger.xlsx', await xlsx({ Soll: [H, day(46328)], 'Soll-Ist': [H, day(46328, 8, 17)] })))).shifts).toMatchObject([{ start: '08:00' }]);
  });

  it('names what it cannot read', async () => {
    const text = new TextEncoder().encode('Name;Datum;Von;Bis\nMäx;2.11.2026;7:00;12:00').buffer as ArrayBuffer;
    const { text: got, failed } = await textOfFiles([file('alt.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]).buffer), file('preise.xlsx', await xlsx({ T: [['Schraube', 3]] })), file('liste.csv', text)], TODAY);
    expect(failed.map((f) => f.name)).toEqual(['alt.xls', 'preise.xlsx']);
    expect(readTimesheet(got, TODAY).shifts).toMatchObject([{ person: 'Mäx', date: '2026-11-02' }]);
  });
});
