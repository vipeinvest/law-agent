import { fileFormatSchema, type FileFormat } from '@/domain/payroll-file';

/** Columns and numbers somebody tried out on the public page and asked this browser to keep, for the first client. */
export interface TriedFormat {
  format: FileFormat;
  codes: Record<string, string>;
}
const KEY = 'zt:lohnformat';

export function keepTried(t: TriedFormat): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
    return true;
  } catch {
    return false; // private mode or full
  }
}
export function triedFormat(): TriedFormat | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const format = fileFormatSchema.safeParse(raw.format);
    if (!format.success) return null;
    const codes = Object.entries(raw.codes ?? {}).filter((c): c is [string, string] => typeof c[1] === 'string' && c[1].length <= 20);
    return { format: format.data, codes: Object.fromEntries(codes) };
  } catch {
    return null;
  }
}
export function dropTried(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing was kept
  }
}
