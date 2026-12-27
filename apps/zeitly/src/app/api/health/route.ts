import { existsSync } from 'node:fs';
import { NextResponse } from 'next/server';
import { getDb } from '@/db/client';
import { clientIp } from '@/lib/auth';
import { backupWarning } from '@/lib/backup-check';
import { closingWarning } from '@/lib/closing';
import { proxyWarning } from '@/lib/client-ip';
import { env, assertProdConfig, signupWarning } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** Set by ops/deploy.sh in a container that is about to go: Traefik sends it nothing more, what is under way is finished. */
const DRAIN = '/tmp/drain';

export async function GET() {
  if (existsSync(DRAIN)) return NextResponse.json({ ok: false, service: 'zeitly', draining: true }, { status: 503, headers: { 'cache-control': 'no-store' } });
  const started = Date.now();
  let db: 'ok' | 'error' = 'ok';
  let dbMs = 0;
  let backup: string | null = null;
  let closing: string | null = null;
  try {
    const d = await getDb();
    await d.query('select 1');
    dbMs = Date.now() - started;
    backup = await backupWarning(d).catch(() => null);
    closing = await closingWarning(d).catch(() => null);
  } catch (e) {
    db = 'error';
    console.error('[health] db', e);
  }
  const problems = assertProdConfig();
  clientIp(); // checks the address this request came from
  const warnings = [proxyWarning(), signupWarning(), backup, closing].filter(Boolean); // to be looked at, but no reason to take the container out of service
  const ok = db === 'ok' && problems.length === 0;
  return NextResponse.json(
    { ok, service: 'zeitly', version: env.version, sha: env.buildSha || undefined, db, dbMs, mail: env.resendApiKey ? 'resend' : 'console', demo: env.demo, problems, warnings, time: new Date().toISOString() },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  );
}
