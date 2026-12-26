import { inflateRawSync } from 'node:zlib';

/**
 * Real size of the contents of a ZIP file (an .xlsx is one), or null when it is over `max` or not in the plain form that
 * spreadsheet programs write. Unpacks entry by entry and stops at the limit: the sizes written in a file may be wrong.
 */
export function unpackedSize(file: ArrayBuffer, max: number): number | null {
  const buf = Buffer.from(file);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > buf.length) return null;
  const [entries, dirSize, dirStart] = [buf.readUInt16LE(end + 10), buf.readUInt32LE(end + 12), buf.readUInt32LE(end + 16)];
  if (dirStart + dirSize !== end) return null;
  let total = 0;
  let at = dirStart;
  try {
    for (let i = 0; i < entries; i++) {
      if (buf.readUInt32LE(at) !== 0x02014b50) return null;
      const [method, packed, start] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 42)];
      at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
      if (buf.readUInt32LE(start) !== 0x04034b50) return null;
      const from = start + 30 + buf.readUInt16LE(start + 26) + buf.readUInt16LE(start + 28);
      if (from + packed > buf.length || (method !== 0 && method !== 8)) return null;
      // an empty rest still needs a limit of one byte for zlib
      total += method === 0 || !packed ? packed : inflateRawSync(buf.subarray(from, from + packed), { maxOutputLength: Math.max(1, max - total) }).length;
      if (total > max) return null;
    }
  } catch {
    return null; // over the limit, cut off or damaged
  }
  return at === end ? total : null;
}
