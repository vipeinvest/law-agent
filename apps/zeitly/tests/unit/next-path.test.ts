import { expect, it } from 'vitest';
import { clockTime, isoDate } from '@/domain/fields';
import { nextPath } from '@/lib/next-path';

it('opens only paths of the app after signing in', () => {
  expect(nextPath('/app/monat?y=2026#x')).toBe('/app/monat?y=2026#x');
  for (const bad of [null, '', 'app', 'https://x.at', '//x.at', '/\\x.at', '/\t/x.at', '/\n/x.at', '\\/x.at', 'javascript:alert(1)', ' /app', '/.//x.at', '/%2e//x.at', '/app/..//x.at', '/app/%2e%2e//x.at']) expect(nextPath(bad), JSON.stringify(bad)).toBeNull();
});

it('accepts only days and times that exist', () => {
  for (const ok of ['2026-02-28', '2024-02-29', '1998-09-01']) expect(isoDate.safeParse(ok).success, ok).toBe(true);
  for (const bad of ['2026-02-29', '2026-13-01', '9999-01-01', '0001-01-01', '2026-1-1', '2026-00-10']) expect(isoDate.safeParse(bad).success, bad).toBe(false);
  for (const ok of ['00:00', '23:59']) expect(clockTime.safeParse(ok).success, ok).toBe(true);
  for (const bad of ['24:00', '99:99', '12:60', '1:00']) expect(clockTime.safeParse(bad).success, bad).toBe(false);
});
