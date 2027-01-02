import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pgConnection } from '@/db/ssl';

const SUPABASE = 'postgresql://postgres.ref:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres';
const PEM = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----';

describe('database TLS', () => {
  it('without settings the connection stays as it was', () => {
    expect(pgConnection(SUPABASE, {})).toEqual({ connectionString: SUPABASE, ssl: { rejectUnauthorized: false } });
    expect(pgConnection('postgres://u@db:5432/x', {})).toEqual({ connectionString: 'postgres://u@db:5432/x', ssl: undefined });
    expect(pgConnection(SUPABASE, { DATABASE_SSL: '', DATABASE_SSL_CA: '' }).ssl).toEqual({ rejectUnauthorized: false });
  });
  it('verify checks the certificate against the system CAs or the given CA', () => {
    expect(pgConnection(SUPABASE, { DATABASE_SSL: 'verify' }).ssl).toEqual({ rejectUnauthorized: true });
    expect(pgConnection(SUPABASE, { DATABASE_SSL: 'verify', DATABASE_SSL_CA: PEM }).ssl).toEqual({ rejectUnauthorized: true, ca: PEM });
  });
  it('a CA alone switches verification on; one-line PEM and files work', () => {
    expect(pgConnection(SUPABASE, { DATABASE_SSL_CA: PEM.replace(/\n/g, '\\n') }).ssl).toEqual({ rejectUnauthorized: true, ca: PEM });
    const dir = mkdtempSync(join(tmpdir(), 'zt-ca-'));
    writeFileSync(join(dir, 'ca.crt'), PEM);
    expect(pgConnection(SUPABASE, { DATABASE_SSL_CA: join(dir, 'ca.crt') }).ssl).toEqual({ rejectUnauthorized: true, ca: PEM });
    rmSync(dir, { recursive: true });
  });
  it('require encrypts without checking, disable turns TLS off', () => {
    expect(pgConnection('postgres://u@db/x', { DATABASE_SSL: 'require' }).ssl).toEqual({ rejectUnauthorized: false });
    expect(pgConnection(SUPABASE, { DATABASE_SSL: 'disable' }).ssl).toBe(false);
  });
  it('an explicit setting wins over ssl parameters in the URL, other parameters stay', () => {
    const r = pgConnection(`${SUPABASE}?sslmode=no-verify&application_name=zt`, { DATABASE_SSL: 'verify' });
    expect(r.connectionString).toBe(`${SUPABASE}?application_name=zt`);
    expect(r.ssl).toEqual({ rejectUnauthorized: true });
  });
  it('wrong settings stop the start instead of connecting unchecked', () => {
    expect(() => pgConnection(SUPABASE, { DATABASE_SSL: 'verfy' })).toThrow(/DATABASE_SSL/);
    expect(() => pgConnection(SUPABASE, { DATABASE_SSL: 'verify', DATABASE_SSL_CA: '/gibt/es/nicht.crt' })).toThrow(/DATABASE_SSL_CA/);
    expect(() => pgConnection(SUPABASE, { DATABASE_SSL: 'require', DATABASE_SSL_CA: PEM })).toThrow(/DATABASE_SSL_CA/);
  });
});
