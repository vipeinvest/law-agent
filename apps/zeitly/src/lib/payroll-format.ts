import 'server-only';
import type { Db, DbClient } from '@/db/client';
import type { FileFormat } from '@/domain/payroll-file';
import { ApiError } from './api';
import { audit } from './audit';
import { isAdmin, type Session } from './auth';
import { payrollCodes } from './export/wages';
import { accountsOf, type Account } from './firms';
import type { OrgRow, UserRow } from './org';

/** Who runs the company, and whoever does its payroll: they know what their program wants. */
export const setsFormat = (user: Pick<UserRow, 'role'>) => user.role === 'payroll' || isAdmin(user);

/** The companies whose file this person can set up, the one that is open first. */
export async function formatAccounts(db: DbClient, s: Session): Promise<Account[]> {
  const all = (await accountsOf(db, s)).filter((a) => !a.isNew && setsFormat(a.user));
  return [...all.filter((a) => a.user.id === s.user.id), ...all.filter((a) => a.user.id !== s.user.id).sort((a, b) => a.org.name.localeCompare(b.org.name, 'de'))];
}

export interface FormatInput {
  /** null: no such file any more */
  format: FileFormat | null;
  codes: Record<string, string>;
  firms: Array<{ account: string; client: string }>;
}

/** One format and one set of wage type numbers for one or more companies, each with its own number at the payroll office. */
export async function saveFormat(db: Db, s: Session, ip: string | null, b: FormatInput): Promise<number> {
  const accounts = await formatAccounts(db, s);
  const chosen = b.firms.map((f) => ({ client: f.client, account: accounts.find((a) => a.user.id === f.account) }));
  if (chosen.some((c) => !c.account)) throw new ApiError(404, 'Eine der Firmen ist nicht mehr zugänglich. Bitte die Seite neu laden.');
  await db.tx(async (c) => {
    // always in the same order, so that two at the same time wait for each other
    for (const { client, account } of chosen.sort((x, y) => (x.account!.org.id < y.account!.org.id ? -1 : 1))) {
      const a = account!;
      const { rows } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for update`, [a.org.id]);
      const org = rows[0];
      const now = payrollCodes(org);
      const changed = Object.fromEntries(Object.entries(b.codes).flatMap(([k, code]) => (now[k] && now[k].code !== code ? [[k, { code, label: now[k].label }]] : [])));
      const file = b.format && { ...b.format, client };
      const custom = { ...((org.settings as { payrollCodes?: object }).payrollCodes ?? {}), ...changed };
      const patch = { ...(file && { payrollFile: file }), ...(Object.keys(changed).length && { payrollCodes: custom }) };
      await c.query(`update zt_orgs set settings = ${file ? 'settings' : `settings - 'payrollFile'`} || $2::jsonb, updated_at = now() where id = $1`, [org.id, JSON.stringify(patch)]);
      await audit(c, { id: a.user.id, email: a.user.email, ip }, org.id, 'org.payroll_file', 'org', org.id, { payrollFile: (org.settings as { payrollFile?: unknown }).payrollFile ?? null, codes: Object.fromEntries(Object.keys(changed).map((k) => [k, now[k].code])) }, { payrollFile: file, codes: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.code])) });
    }
  });
  return chosen.length;
}
