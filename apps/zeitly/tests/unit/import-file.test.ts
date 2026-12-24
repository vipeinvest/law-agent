import { describe, expect, it } from 'vitest';
import { decodeText, parseCsv, parseDate, parseHireDate, parseMinutes, parseTime, parseWorkbook } from '@/lib/import-file';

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
  });
  it('a file keeps all its rows', async () => {
    const [sheet] = await parseWorkbook(bytes(`Datum;Dauer\n${'01.09.2026;8\n'.repeat(2500)}`, 'utf8'), 'x.CSV');
    expect(sheet.headers).toEqual(['Datum', 'Dauer']);
    expect(sheet.rows).toHaveLength(2500);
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
