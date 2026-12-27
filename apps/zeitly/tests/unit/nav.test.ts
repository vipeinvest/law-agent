import { describe, expect, it } from 'vitest';
import { adminNav, byGroup } from '@/components/nav-items';

describe('menu of the office', () => {
  const shape = (role: string, from = 0) => byGroup(adminNav(role).slice(from)).map((g) => [g.group ?? '', ...g.items.map((i) => i.label)].join(' '));
  it('has what is needed every day first and leaves nothing out', () => {
    expect(shape('owner')).toEqual([' Team Freigaben Dienstplan Abwesenheiten Mitteilungen', 'Auswerten Export Kosten Projekte', 'Verwalten Mitarbeiter Dokumente Import Einstellungen Protokoll']);
    expect(byGroup(adminNav('owner')).flatMap((g) => g.items)).toHaveLength(adminNav('owner').length);
  });
  it('shows only the headings somebody has entries for, in the same order on a phone', () => {
    expect(shape('manager')).toEqual([' Team Freigaben Dienstplan Abwesenheiten Mitteilungen', 'Auswerten Export']);
    expect(shape('payroll')).toEqual([' Team Freigaben Dienstplan', 'Auswerten Export', 'Verwalten Dokumente']);
    expect(shape('owner', 4).map((g) => g.split(' ')[0])).toEqual(['', 'Auswerten', 'Verwalten']);
  });
});
