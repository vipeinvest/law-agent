import type { Db } from '@/db/client';
import { planCodes } from '@/domain/plan-codes';
import { hasRole, type Session } from './auth';
import { listTemplates } from './repo-v2';

/** What the letters of the company's plans mean, in its settings: said once, known the next week. */
export const savedCodes = (settings: Record<string, unknown> | null | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries((settings?.planCodes ?? {}) as Record<string, unknown>).filter((x): x is [string, string] => typeof x[1] === 'string'));

/** The plan with times instead of letters, or the letters somebody has to explain first. */
export async function withCodes(db: Db, s: Session, lines: string[][], given: Record<string, string> = {}) {
  const templates = (await listTemplates(db, s.org.id)).map((t) => ({ name: t.name, times: [`${t.start_time}-${t.end_time}`, ...(t.second_start ? [`${t.second_start}-${t.second_end}`] : [])].join(' und ') }));
  const r = planCodes(lines, { given, saved: savedCodes(s.org.settings), templates });
  // whoever leads a team adds letters, and does not change those of the office
  const known = savedCodes(s.org.settings);
  const typed = r.ask ? [] : r.codes.filter((c) => Object.keys(given).some((g) => g.trim().toUpperCase() === c.code) && (!known[c.code] || hasRole(s.user, 'admin')));
  if (typed.length) await db.query(`update zt_orgs set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{planCodes}', coalesce(settings->'planCodes', '{}'::jsonb) || $2::jsonb) where id = $1`, [s.org.id, JSON.stringify(Object.fromEntries(typed.map((c) => [c.code, c.times])))]);
  return r;
}
