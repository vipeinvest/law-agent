import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type TimeEntry } from '@/domain/types';
import { monthDays, monthHref } from '@/lib/month-days';

const entry = (date: string, from: string | null, to: string | null, more: Partial<TimeEntry> = {}): TimeEntry => ({ id: `${date}${from}`, userId: 'u1', date, startAt: from && `${date}T${from}:00Z`, endAt: to && `${date}T${to}:00Z`, breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: 'p1', note: 'Rückenschmerzen', source: 'manual', status: 'open', ...more });
const days = (entries: TimeEntry[]) =>
  monthDays(evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: DEFAULT_RULES, employment: DEFAULT_EMPLOYMENT, entries, absences: [{ id: 'a', userId: 'u1', dateFrom: '2026-12-10', dateTo: '2026-12-10', type: 'vacation', portion: 0.5, note: 'privat', status: 'approved' }], balanceStartMinutes: 0, now: '2027-02-01T06:00:00Z' }), 'Europe/Vienna');
const on = (all: ReturnType<typeof days>, date: string) => all.find((d) => d.date === date)!;

describe('the days of a month for payroll', () => {
  it('shows every day with its times, breaks and the gap between two entries, hours and what it is paid as', () => {
    const all = days([entry('2026-12-01', '06:00', '11:00'), entry('2026-12-01', '12:00', '16:00', { breakMinutes: 30 }), entry('2026-12-02', null, null, { durationMinutes: 480 }), entry('2026-12-03', '20:00', null)]);
    expect(all).toHaveLength(31);
    expect(on(all, '2026-12-01')).toMatchObject({ label: 'Di, 1.12.', times: ['07:00–12:00', '13:00–17:00'], breakMinutes: 90, worked: '8:30 h', free: false });
    expect(on(all, '2026-12-02').times).toEqual(['8:00 h']);
    expect(on(all, '2026-12-03').times).toEqual(['21:00–offen']);
    expect(on(all, '2026-12-05')).toMatchObject({ label: 'Sa, 5.12.', times: [], worked: '', target: '', difference: '', kind: '', free: true });
    expect(on(all, '2026-12-08')).toMatchObject({ kind: 'Mariä Empfängnis', free: true });
    expect(on(all, '2026-12-10').kind).toBe('Urlaub (½)');
    expect(on(all, '2026-12-11')).toMatchObject({ minus: true, difference: expect.stringMatching(/^[-−]/) });
  });

  it('names travel and on-call time, and keeps notes and projects out', () => {
    const all = days([entry('2026-12-01', '06:00', '08:00', { type: 'travel' }), entry('2026-12-01', '17:00', '20:00', { type: 'oncall' })]);
    expect(on(all, '2026-12-01').times).toEqual(['Reisezeit 07:00–09:00', 'Rufbereitschaft 18:00–21:00']);
    expect(JSON.stringify(all)).not.toMatch(/Rücken|privat|p1/);
  });

  it('leads payroll to its page and everybody else to the person', () => {
    expect([monthHref('x', 2026, 3, true), monthHref('x', 2026, 3, false)]).toEqual(['/admin/export/monat/x?m=2026-03', '/admin/mitarbeiter/x?m=2026-03']);
  });
});
