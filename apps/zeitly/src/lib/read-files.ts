import { quoted } from '@/domain/person-keys';

export interface FilesRead {
  text: string;
  /** What to tell about files that could not be read. */
  error: string | null;
  /** One table with projects or notes: the import assigns its columns. */
  more: boolean;
  /** Headings of columns that do not come along. */
  lost: string[];
}
/** The chosen Excel and CSV files as one pasted list, read in the browser. null: the code for it could not be loaded. */
export async function readFiles(files: File[], today: string): Promise<FilesRead | null> {
  const code = await import('@/domain/timesheet-files').catch(() => null);
  if (!code) return null;
  const big = files.filter((f) => f.size > 20 * 1024 * 1024);
  const data = await Promise.all(files.filter((f) => !big.includes(f)).map(async (f) => ({ name: f.name, data: await f.arrayBuffer().catch(() => new ArrayBuffer(0)) })));
  const { text, failed, more, lost } = await code.textOfFiles(data, today);
  const all = [...failed, ...big.map((f) => ({ name: f.name, why: 'größer als 20 MB' }))];
  const reasons = [...new Set(all.map((f) => f.why))].map((why) => `${quoted(all.filter((f) => f.why === why).map((f) => f.name), 4)}, ${why}.`);
  return { text, error: reasons.length ? `Nicht gelesen: ${reasons.join(' ')}` : null, more, lost };
}
