import 'server-only';
import { Readable } from 'node:stream';
import { crc32, createDeflateRaw, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  /** Folders with "/"; letters outside ASCII are fine. */
  name: string;
  content: Uint8Array;
}
/** Content that is only made while the ZIP is sent. */
export interface ZipPart {
  name: string;
  content: Uint8Array | AsyncIterable<string>;
}

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

/** Time and date as a ZIP has them. */
const dosTime = (at: Date): [number, number] => [(at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1), ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()];

/** The part that the header before a file and the one in the directory have in common: names in UTF-8, deflate. */
function fields(name: Buffer, [time, date]: [number, number], f: { crc: number; packed: number; size: number; later?: boolean; extra?: number }): Buffer {
  const b = Buffer.alloc(26);
  b.writeUInt16LE(f.extra ? 45 : 20, 0);
  b.writeUInt16LE(f.later ? 0x0808 : 0x0800, 2); // 8 = sizes follow after the content
  b.writeUInt16LE(8, 4);
  b.writeUInt16LE(time, 6);
  b.writeUInt16LE(date, 8);
  b.writeUInt32LE(f.crc, 10);
  b.writeUInt32LE(f.packed, 14);
  b.writeUInt32LE(f.size, 18);
  b.writeUInt16LE(name.length, 22);
  b.writeUInt16LE(f.extra ?? 0, 24);
  return b;
}

/** The entry of a file in the directory at the end; beyond 4 GB its position stands in a field of its own (ZIP64). */
function directoryEntry(name: Buffer, at: [number, number], f: { crc: number; packed: number; size: number; later?: boolean; offset: number }): Buffer {
  const far = f.offset >= MAX32;
  const extra = Buffer.alloc(far ? 12 : 0);
  if (far) {
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(8, 2);
    extra.writeBigUInt64LE(BigInt(f.offset), 4);
  }
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(far ? MAX32 : f.offset, 10);
  return Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 45, 0]), fields(name, at, { ...f, extra: extra.length }), tail, name, extra]);
}

/** What stands at the very end; with many files or beyond 4 GB also in the long form (ZIP64). */
function ending(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.set([0x50, 0x4b, 5, 6]);
  end.writeUInt16LE(Math.min(count, MAX16), 8);
  end.writeUInt16LE(Math.min(count, MAX16), 10);
  end.writeUInt32LE(Math.min(size, MAX32), 12);
  end.writeUInt32LE(Math.min(offset, MAX32), 16);
  if (count < MAX16 && size < MAX32 && offset < MAX32) return end;
  const long = Buffer.alloc(56);
  long.set([0x50, 0x4b, 6, 6]);
  long.writeBigUInt64LE(44n, 4);
  long.writeUInt16LE(45, 12);
  long.writeUInt16LE(45, 14);
  long.writeBigUInt64LE(BigInt(count), 24);
  long.writeBigUInt64LE(BigInt(count), 32);
  long.writeBigUInt64LE(BigInt(size), 40);
  long.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.set([0x50, 0x4b, 6, 7]);
  locator.writeBigUInt64LE(BigInt(offset + size), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([long, locator, end]);
}

/** A plain ZIP file, as every system opens it, made in one go. */
export function buildZip(entries: ZipEntry[], at = new Date()): Uint8Array {
  const time = dosTime(at);
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const packed = deflateRawSync(e.content);
    const f = { crc: crc32(e.content), packed: packed.length, size: e.content.length };
    const head = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), fields(name, time, f), name]);
    files.push(head, packed);
    directory.push(directoryEntry(name, time, { ...f, offset }));
    offset += head.length + packed.length;
  }
  const size = directory.reduce((n, b) => n + b.length, 0);
  return new Uint8Array(Buffer.concat([...files, ...directory, ending(entries.length, size, offset)]));
}

/** The same piece by piece, for contents that do not fit into memory together. A single file has to stay below 4 GB. */
export async function* zipStream(parts: AsyncIterable<ZipPart>, at = new Date()): AsyncGenerator<Uint8Array> {
  const time = dosTime(at);
  const directory: Buffer[] = [];
  let offset = 0;
  for await (const p of parts) {
    const name = Buffer.from(p.name, 'utf8');
    const f = { crc: 0, packed: 0, size: 0, later: true };
    const start = offset;
    const head = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), fields(name, time, f), name]);
    offset += head.length;
    yield head;
    const content = p.content;
    const source = Readable.from(
      (async function* () {
        for await (const c of content instanceof Uint8Array ? [content] : content) {
          const chunk = typeof c === 'string' ? Buffer.from(c, 'utf8') : c;
          f.crc = crc32(chunk, f.crc);
          f.size += chunk.length;
          yield chunk;
        }
      })(),
      { highWaterMark: 1 }, // otherwise 16 pieces are made ahead, of several MB each
    );
    const deflate = createDeflateRaw();
    source.on('error', (e) => deflate.destroy(e));
    source.pipe(deflate);
    try {
      for await (const c of deflate as AsyncIterable<Buffer>) {
        f.packed += c.length;
        yield c;
      }
    } finally {
      source.destroy();
      deflate.destroy();
    }
    if (f.size >= MAX32 || f.packed >= MAX32) throw new Error(`${p.name} is too large for a ZIP`);
    const after = Buffer.alloc(16);
    after.set([0x50, 0x4b, 7, 8]);
    after.writeUInt32LE(f.crc, 4);
    after.writeUInt32LE(f.packed, 8);
    after.writeUInt32LE(f.size, 12);
    offset += f.packed + after.length;
    yield after;
    directory.push(directoryEntry(name, time, { ...f, offset: start }));
  }
  const all = Buffer.concat(directory);
  yield all;
  yield ending(directory.length, all.length, offset);
}
