import { describe, expect, it } from 'vitest';
import { buildYouthPdf } from '@/lib/export/youth-pdf';
import type { OrgRow } from '@/lib/org';
import type { YouthEntry } from '@/lib/youth-register';

const org = { name: 'Probe', legal_name: 'Probe GmbH', address: 'Ring 1', time_zone: 'Europe/Vienna', theme: null } as unknown as OrgRow;
const long = (what: string) => `${what} ${'Langestraßenname Nebenhaus '.repeat(7)}`.slice(0, 199).trim();
const entry = (n: number, more: Partial<YouthEntry> = {}): YouthEntry => ({ id: String(n), name: `Person ${n}.`, birthDate: '2010-05-10', startDate: '2026-09-01', upcoming: false, former: false, offSince: null, residence: long('Wohnt'), job: 'Lehre', guardians: long('Eltern'), guardiansResidence: long('Dort'), vacation: [], missing: [], suggested: {}, ...more });
const pages = async (entries: YouthEntry[]): Promise<string[]> => {
  const { extractText } = await import('unpdf');
  return (await extractText(await buildYouthPdf(org, entries, null, 'Berta'), { mergePages: false })).text;
};

describe('the list of young people on paper', () => {
  it('keeps a person on one page, and a heading with the first person under it', async () => {
    for (let n = 1; n <= 14; n++) {
      const text = await pages([...Array.from({ length: n }, (_, i) => entry(i + 1)), entry(99, { former: true, offSince: '2027-01-01' })]);
      for (const p of text) {
        expect(p).not.toContain('Fortsetzung');
        expect((p.match(/Deren Wohnort/g) ?? []).length, `${n} people`).toBe((p.match(/Person \d+\./g) ?? []).length);
        if (p.includes('Frühere Eintragungen')) expect(p).toContain('Person 99.');
      }
    }
  });

  it('names the person again where much vacation runs on to the next page, and does not cut a long name', async () => {
    const vacation = Array.from({ length: 300 }, () => ({ from: '2027-02-01', to: '2027-02-02', half: false }));
    const name = `${'Anna-Maria '.repeat(10)}Schluss`;
    const text = await pages([entry(1, { vacation, name })]);
    expect(text.length).toBeGreaterThan(1);
    expect(text[0]).toContain('Schluss');
    for (const p of text.slice(1)) expect(p).toContain('Fortsetzung');
  });
});
