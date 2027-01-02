import 'server-only';
import type { Db } from '@/db/client';
import { fmtDate } from './format';
import { env } from './env';
import { layout, sendMail } from './mail';
import { countEvent } from './rate-limit';

const DAYS = 2;

/** What is wrong with the nightly backup, or null. A database without companies, or a new one, needs none yet. */
export async function backupWarning(db: Db): Promise<string | null> {
  if (db.kind !== 'pg' || env.demo) return null;
  const { rows } = await db.query<{ ok_at: string | null; late: boolean }>(`select j.ok_at, coalesce(j.ok_at, (select min(created_at) from zt_orgs)) < now() - ($1 || ' days')::interval as late from (select max(ok_at) as ok_at from zt_jobs where name = 'backup') j where exists (select 1 from zt_orgs)`, [String(DAYS)]);
  if (!rows[0]?.late) return null;
  return rows[0].ok_at ? `The last backup is from ${rows[0].ok_at.slice(0, 10)} (see /backups/backup.log)` : 'There has never been a backup (see /backups/backup.log)';
}

/** With the reminders of the morning, once a week as long as it lasts. */
export async function tellOfBackup(db: Db): Promise<boolean> {
  const { rows } = (await backupWarning(db)) ? await db.query<{ ok_at: string | null }>(`select max(ok_at) as ok_at from zt_jobs where name = 'backup'`) : { rows: [] };
  if (!rows[0] || (await countEvent(db, 'backup:told', { max: 1, windowMinutes: 7 * 24 * 60 - 60 }))) return false;
  const title = 'Fairhours: Es gibt keine aktuelle Sicherung';
  const text = `${rows[0].ok_at ? `Die letzte Sicherung der Datenbank ist vom ${fmtDate(rows[0].ok_at.slice(0, 10))}.` : 'Von der Datenbank gibt es noch keine Sicherung.'}\n\nWarum, steht am Server in /backups/backup.log:\ndocker compose exec cron tail -20 /backups/backup.log\n\nSofort sichern:\ndocker compose exec cron sh /ops/backup.sh`;
  const { ok } = await sendMail({ to: env.operatorEmail, subject: title, text, html: layout(title, `<p>${text.replace(/\n/g, '<br>')}</p>`), template: 'backup_notice', orgId: null });
  if (!ok) await db.query(`delete from zt_rate_limits where key = 'backup:told'`);
  return ok;
}
