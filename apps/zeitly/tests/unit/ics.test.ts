import { expect, it } from 'vitest';
import { calendarFile } from '@/domain/ics';

const NOW = '2026-12-01T10:00:00.000Z';
it('writes times in UTC, escapes text and folds long lines without cutting a character', () => {
  const title = `Dienst: Müller, Söhne; Co \\ ${'ß'.repeat(60)}`;
  const file = calendarFile('Plan', [{ uid: 'a@x', startAt: '2026-12-02T07:00:00Z', endAt: '2026-12-02T15:30:00Z', title, place: 'Halle\n2' }], NOW);
  const lines = file.split('\r\n');
  expect(file).not.toMatch(/[^\r]\n/);
  for (const l of lines) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
  expect(lines).toEqual(expect.arrayContaining(['UID:a@x', 'DTSTAMP:20261201T100000Z', 'DTSTART:20261202T070000Z', 'DTEND:20261202T153000Z', 'LOCATION:Halle\\n2']));
  expect(file.replace(/\r\n /g, '')).toContain(`SUMMARY:Dienst: Müller\\, Söhne\\; Co \\\\ ${'ß'.repeat(60)}\r\n`);
  expect(file.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n')).toBe(true);
});
