import { describe, expect, it } from 'vitest';
import { scrubPersonal } from '@/lib/anonymise';

const who = ['Eva Muster', 'eva@firma.at', 'P-1'];

describe('scrubPersonal', () => {
  it('clears names, contact data and notes at every level, keeps figures and labels', () => {
    const input = {
      user: { id: 'u1', name: 'Eva Muster', email: 'eva@firma.at', personnel_no: 'P-1' },
      employeeName: 'E. Muster',
      employeeNote: 'x',
      days: [{ date: '2026-03-02', worked: 480, holidayName: 'Ostermontag', entries: [{ note: 'Arzt', projectId: 'p1' }] }],
      projects: [{ id: 'p1', name: 'Vertrieb' }],
      projectLabels: { p1: 'Vertrieb' },
      violations: [{ code: 'X', message: 'Ruhezeit zu kurz' }],
    };
    expect(scrubPersonal(input, who)).toEqual({
      user: { id: 'u1', name: null, email: null, personnel_no: null },
      employeeName: null,
      employeeNote: null,
      days: [{ date: '2026-03-02', worked: 480, holidayName: 'Ostermontag', entries: [{ note: null, projectId: 'p1' }] }],
      projects: [{ id: 'p1', name: 'Vertrieb' }],
      projectLabels: { p1: 'Vertrieb' },
      violations: [{ code: 'X', message: 'Ruhezeit zu kurz' }],
    });
  });
  it('clears known values of the person under any key', () => {
    expect(scrubPersonal({ label: 'Nachweis Eva Muster', other: ['P-1', 'P-10', 7, null] }, who)).toEqual({ label: null, other: [null, 'P-10', 7, null] });
  });
});
