/** Excel would take such a text for a formula. */
const cellText = (v: string) => (/^([=+@\t\r]|-\D)/.test(v) ? `'${v}` : v);
const cell = (v: string) => (/[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Semicolon CSV with UTF-8 BOM, as Excel opens it here. */
export function csvRows(head: string[], rows: string[][]): string {
  return '\uFEFF' + [head, ...rows].map((r) => r.map((v) => cell(cellText(v))).join(';')).join('\r\n');
}
