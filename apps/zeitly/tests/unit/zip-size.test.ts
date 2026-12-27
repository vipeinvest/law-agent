import { deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { parseWorkbook } from '@/lib/import-file';
import { unpackedSize } from '@/lib/zip-size';

/** ZIP with one entry; `size` is what the file says about itself. */
function zip(content: Buffer, size = content.length): ArrayBuffer {
  const name = Buffer.from('a.xml');
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt16LE(8, 10);
  dir.writeUInt32LE(data.length, 20);
  dir.writeUInt32LE(size, 24);
  dir.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return new Uint8Array(Buffer.concat([local, name, data, dir, name, end])).buffer;
}

describe('size of a file after unpacking', () => {
  it('counts what is really in it, whatever the file says', () => {
    const file = zip(Buffer.alloc(1_000_000), 10);
    expect(file.byteLength).toBeLessThan(5000);
    expect(unpackedSize(file, 1_000_000)).toBe(1_000_000);
    expect(unpackedSize(file, 999_999)).toBeNull();
  });
  it('other files have no size', () => {
    for (const b of [Buffer.alloc(0), Buffer.from('Datum;Dauer'), Buffer.from([0x50, 0x4b, 5, 6]), Buffer.from(zip(Buffer.from('x'))).subarray(3)]) expect(unpackedSize(new Uint8Array(b).buffer, 1000)).toBeNull();
  });
  it('spreadsheets are read as before, also long ones', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Zeiten');
    ws.addRow(['Datum', 'Dauer']);
    for (let i = 0; i < 5000; i++) ws.addRow(['01.09.2026', 8]);
    ws.getCell('CV2').value = 'in Spalte 100';
    ws.getCell('XFD2').value = 'weit draußen';
    const t = performance.now();
    const [sheet] = await parseWorkbook((await wb.xlsx.writeBuffer()) as ArrayBuffer, 'x.xlsx');
    expect(sheet.rows).toHaveLength(5000);
    expect(sheet.rows[0]).toHaveLength(100);
    expect(sheet.rows[4999]).toHaveLength(100);
    expect(performance.now() - t).toBeLessThan(10_000);
    await expect(parseWorkbook(new TextEncoder().encode('kein Excel').buffer as ArrayBuffer, 'x.xlsx')).rejects.toThrow('nicht lesen');
  });
});
