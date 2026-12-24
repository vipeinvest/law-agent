import { readFileSync } from 'node:fs';

export interface PgConnection {
  connectionString: string;
  ssl: false | { rejectUnauthorized: boolean; ca?: string } | undefined;
}

/**
 * TLS for the Postgres connection (ops/RUNBOOK.md section 6).
 *   DATABASE_SSL     verify = encrypted, certificate and host name checked · require = encrypted only · disable = off
 *   DATABASE_SSL_CA  CA certificate, as file path or PEM text (line breaks may be written as \n); implies verify
 * Unset: Supabase hosts are encrypted without a check, everything else follows the URL. Wrong values throw,
 * so a typo never ends in an unchecked connection.
 */
export function pgConnection(url: string, vars: Record<string, string | undefined> = process.env): PgConnection {
  const caSetting = vars.DATABASE_SSL_CA?.trim() || '';
  const mode = vars.DATABASE_SSL?.trim().toLowerCase() || (caSetting ? 'verify' : '');
  if (!mode) return { connectionString: url, ssl: /supabase\.co|supabase\.com|sslmode=require/.test(url) ? { rejectUnauthorized: false } : undefined };
  if (!['verify', 'require', 'disable'].includes(mode)) throw new Error('DATABASE_SSL must be verify, require or disable');
  if (caSetting && mode !== 'verify') throw new Error('DATABASE_SSL_CA is only used with DATABASE_SSL=verify');
  const connectionString = withoutSslParams(url); // pg prefers ssl parameters in the URL over the option
  if (mode === 'disable') return { connectionString, ssl: false };
  if (mode === 'require') return { connectionString, ssl: { rejectUnauthorized: false } };
  return { connectionString, ssl: { rejectUnauthorized: true, ...(caSetting ? { ca: readCa(caSetting) } : {}) } };
}

function readCa(setting: string): string {
  let pem = setting.replace(/\\n/g, '\n');
  if (!pem.includes('-----BEGIN')) {
    try {
      pem = readFileSync(setting, 'utf8');
    } catch (e) {
      throw new Error(`DATABASE_SSL_CA cannot be read: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
    }
  }
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) throw new Error('DATABASE_SSL_CA contains no PEM certificate');
  return pem;
}

function withoutSslParams(url: string): string {
  const [base, query] = url.split(/\?(.*)/s);
  const rest = (query ?? '').split('&').filter((p) => p && !/^(ssl|sslmode|sslrootcert|sslcert|sslkey|uselibpqcompat)=/i.test(p));
  return rest.length ? `${base}?${rest.join('&')}` : base;
}
