import { expect, it, vi } from 'vitest';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, default: fs, existsSync: (path: string) => path === '/tmp/drain' || fs.existsSync(path) };
});

it('a container that is about to go says so, and ops/deploy.sh sets the same mark', async () => {
  const { GET } = await import('@/app/api/health/route');
  const r = await GET();
  expect(r.status).toBe(503);
  expect(await r.json()).toMatchObject({ ok: false, draining: true });
  const { readFileSync } = await import('node:fs');
  expect(readFileSync('ops/deploy.sh', 'utf8')).toContain('touch /tmp/drain');
});
