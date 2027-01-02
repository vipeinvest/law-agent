import { describe, expect, it } from 'vitest';
import { DEFAULT_FORMAT, encodeFile, fileFormatSchema, fileLines, importFile, storedFormat, TEMPLATES, type FileFormat, type FileRow, type StoredFormat } from '@/domain/payroll-file';

const row = (r: Partial<FileRow>): FileRow => ({ key: 'normal', pn: '17', name: 'Maria Muster', month: '2026-02', code: '100', label: 'Normalstunden', qty: 160, unit: 'Stunden', ...r });
const format = (f: Partial<StoredFormat> = {}): StoredFormat => ({ ...DEFAULT_FORMAT, client: '', ...f });
const bonus = row({ key: undefined, code: '500', label: 'Prämie', qty: 150.5, unit: 'Euro' });

describe('the file for the payroll program', () => {
  it('has the columns, signs and first line the office wants', () => {
    expect(fileLines(format(), [row({ qty: 6.5 }), bonus])).toEqual(['Personalnummer;Lohnart;Menge;Monat', '17;100;6,50;02.2026', '17;500;150,50;02.2026']);
    const f = format({ columns: TEMPLATES['Menge und Betrag getrennt'], client: '4711', separator: ',', decimal: '.', header: false });
    expect(fileLines(f, [row({ qty: 6.5 }), bonus, row({ key: undefined, code: '510', qty: -30, unit: 'Euro' })])).toEqual(['4711,17,100,6.50,,02.2026', '4711,17,500,,150.50,02.2026', '4711,17,510,,-30.00,02.2026']);
  });

  it('writes the month in every way, also the last day of February', () => {
    const f = format({ columns: (['pn', 'code', 'qty', 'ym', 'my', 'compact', 'month', 'year', 'first', 'last', 'unit', 'label', 'name'] as const).map((key) => ({ key })).concat({ key: 'text', text: 'X' } as never), header: false });
    expect(fileLines(f, [row({})])).toEqual(['17;100;160,00;2026-02;02.2026;202602;2;2026;01.02.2026;28.02.2026;Stunden;Normalstunden;Maria Muster;X']);
  });

  it('leaves out what the office does not want, never a pay item', () => {
    expect(fileLines(format({ without: ['normal'], header: false }), [row({}), bonus])).toEqual(['17;500;150,50;02.2026']);
  });

  it('keeps a comma, a quote or a formula inside its column', () => {
    const f = format({ columns: [{ key: 'pn' }, { key: 'code' }, { key: 'name' }, { key: 'qty' }], separator: ',', header: false });
    expect(fileLines(f, [row({ name: 'Huber, "Max"' }), row({ name: '=1+1' })])).toEqual(['17,100,"Huber, ""Max""","160,00"', `17,100,'=1+1,"160,00"`]);
  });

  it('is written in the old Windows code, and no letter becomes a question mark that has a plain form', () => {
    const text = 'Jürgen Kovač, Đorđe Şahin, Ağır Žižek, Łukasz – €';
    expect(new TextDecoder('windows-1252').decode(encodeFile(text, 'windows-1252'))).toBe('Jürgen Kovac, Dorde Sahin, Agir Žižek, Lukasz – €');
    expect(new TextDecoder().decode(encodeFile(text, 'utf-8'))).toBe(text);
    expect(Buffer.from(importFile(format({ charset: 'utf-8' }), [row({})])).toString('latin1')).toMatch(/^Personalnummer;.*\r\n.*\r\n$/); // no mark before the first column
  });

  it('needs number, wage type and quantity, and never drops amounts without a word', () => {
    const ok = (...keys: string[]) => fileFormatSchema.safeParse({ ...DEFAULT_FORMAT, columns: keys.map((key) => ({ key })) }).success;
    expect([ok('pn', 'code', 'qty'), ok('pn', 'code', 'units', 'amount'), ok('pn', 'code', 'units'), ok('pn', 'code', 'amount'), ok('pn', 'qty'), ok('code', 'qty'), ok('pn', 'code', 'qty', 'nix')]).toEqual([true, true, false, false, false, false, false]);
    for (const columns of Object.values(TEMPLATES)) expect(fileFormatSchema.safeParse({ ...DEFAULT_FORMAT, columns } satisfies FileFormat).success).toBe(true);
    expect([storedFormat({}), storedFormat({ payrollFile: { columns: [] } }), storedFormat({ payrollFile: { ...DEFAULT_FORMAT, client: '12' } })?.client]).toEqual([null, null, '12']);
  });
});
