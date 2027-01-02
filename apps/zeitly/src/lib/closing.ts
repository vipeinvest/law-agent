import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { audit, type AuditActor } from './audit';
import { ApiError } from './api';
import { env } from './env';
import { dayOf, operatorMail, ownersOf } from './orders';
import type { OrgRow } from './org';
import { sendMail, withoutLinks } from './mail';
import { countEvent, uncountEvent } from './rate-limit';

/** Closing a company: announced, taken back until the day, then everything is deleted (§ 10 of the processing agreement). */
export const CLOSE_DAYS = 30;
const LAST_DAYS = 7;
export type ClosedBy = 'owner' | 'operator' | 'trial';

/** Owners who have been there; without one the contact address of the company. Addresses nobody has confirmed get nothing. */
async function addresses(db: DbClient, org: Pick<OrgRow, 'id' | 'contact_email'>): Promise<string[]> {
  const owners = (await ownersOf(db, org.id)).filter((o) => o.last_login_at).map((o) => o.email).filter((e): e is string => !!e);
  return owners.length ? owners : org.contact_email ? [org.contact_email] : [];
}
async function toOwners(db: DbClient, org: OrgRow, subject: string, text: string): Promise<boolean> {
  let sent = false;
  for (const to of await addresses(db, org)) if ((await sendMail({ to, subject: `Fairhours: ${subject}`, ...operatorMail(subject, text), template: 'closing', orgId: org.id })).ok) sent = true;
  return sent;
}
const HOW = `Bis dahin kannst du alles herunterladen, auch nach dem Ende der Testphase. Aufzeichnungen, die du aufbewahren musst (Arbeitszeiten und Lohnunterlagen in der Regel 7 Jahre), hebst du danach selbst auf:\n${env.appUrl}/admin/einstellungen#alle-daten\n\nDas geht mit dem Zugang als Inhaber:in. Fehlt er, antworte auf diese E-Mail.`;

/** Whether the reason still holds, asked in the same statement: an order, an extension or a contract can come in between. $1 is the company. */
const STILL: Record<ClosedBy, string> = {
  owner: `trial_ends_at is not null`,
  operator: `true`,
  trial: `trial_ends_at < now() and not exists (select 1 from zt_orders r where r.org_id = $1)`,
};

/** Sets the day, so that `days` whole days are left. Nothing is deleted before it, and until then it can be taken back. */
export async function announceClosing(db: Db, orgId: string, actor: AuditActor, by: ClosedBy, days = CLOSE_DAYS): Promise<{ org: OrgRow; told: boolean }> {
  const org = await db.tx(async (c) => {
    const { rows } = await c.query<OrgRow>(
      `update zt_orgs set closes_at = (date_trunc('day', now() at time zone time_zone) + ($2 || ' days')::interval) at time zone time_zone, closing_by = $3, closing_announced = null, closing_told = null, updated_at = now()
        where id = $1 and deleted_at is null and closes_at is null and ${STILL[by]} returning *`, [orgId, String(days + 1), by]);
    if (!rows[0]) throw new ApiError(409, 'Die Löschung ist schon vorgemerkt, oder die Firma hat inzwischen einen Vertrag. Bitte die Seite neu laden.');
    if (by !== 'trial') await audit(c, actor, orgId, 'org.closing', 'org', orgId, null, { closesAt: rows[0].closes_at, by });
    return rows[0];
  });
  const day = dayOf(org.closes_at!, org);
  const why = by === 'owner' ? `${actor.email} hat veranlasst, dass ${org.name} gelöscht wird.` : by === 'trial' ? `die Testphase von ${org.name} ist seit ${dayOf(org.trial_ends_at!, org)} zu Ende, und es gibt keinen Vertrag. Wir bewahren die Daten deshalb nicht länger auf.` : `der Vertrag für ${org.name} endet, und wir löschen die Daten.`;
  const told = await toOwners(db, org, `${org.name} wird am ${day} gelöscht`, `Hallo,\n\n${why}\n\nAm ${day} löschen wir die Firma mit allen Personen, Zeiten und Unterlagen. Das lässt sich danach nicht rückgängig machen.\n\n${HOW}\n\n${by === 'operator' ? 'Stimmt das nicht? Dann antworte bitte gleich auf diese E-Mail.' : `Soll die Firma bleiben? Dann nimm die Löschung vorher zurück:\n${env.appUrl}/admin/einstellungen#firma-loeschen`}`).catch(() => false);
  if (by === 'trial' && !told) {
    // nobody there asked for it, so it does not begin before somebody has heard of it
    await db.query(`update zt_orgs set closes_at = null, closing_by = null where id = $1 and closing_by = 'trial' and closing_announced is null`, [orgId]);
    return { org, told };
  }
  if (told) await db.query(`update zt_orgs set closing_announced = now() where id = $1 and closes_at is not null`, [orgId]);
  if (by === 'trial') await audit(db, actor, orgId, 'org.closing', 'org', orgId, null, { closesAt: org.closes_at, by });
  if (by !== 'operator') await sendMail({ to: env.operatorEmail, subject: `Löschung vorgemerkt: ${org.name}`, ...operatorMail(`Löschung vorgemerkt: ${org.name}`, `${org.name} (${org.slug}) wird am ${day} gelöscht. Veranlasst: ${by === 'owner' ? 'von der Firma' : 'Testphase lange zu Ende'}.${told ? '' : ' Die E-Mail an die Inhaber:innen ging nicht hinaus.'}`), template: 'closing_notice', orgId: null });
  return { org, told };
}

export async function keepOpen(db: Db, orgId: string, actor: AuditActor, by: 'owner' | 'operator'): Promise<void> {
  const org = await db.tx(async (c) => {
    const { rows: before } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 and closes_at is not null for update`, [orgId]);
    if (!before[0]) throw new ApiError(409, 'Es ist keine Löschung vorgemerkt.');
    if (by === 'owner' && before[0].closing_by === 'operator') throw new ApiError(409, `Euer Vertrag endet. Soll er weitergehen, schreib bitte an ${env.operatorEmail}.`);
    await c.query(`update zt_orgs set closes_at = null, closing_by = null, closing_announced = null, closing_told = null, closing_kept_at = now(), updated_at = now() where id = $1`, [orgId]);
    await audit(c, actor, orgId, 'org.closing_undone', 'org', orgId, { closesAt: before[0].closes_at }, null);
    return before[0];
  });
  await toOwners(db, org, `${org.name} wird nicht gelöscht`, `Hallo,\n\ndie Löschung von ${org.name} ist zurückgenommen. Alles bleibt, wie es ist.`);
}

/** Every morning: a reminder in the last week, and where the operator wants it (TRIAL_CLOSE_DAYS) trials that ended long ago are announced. */
export async function tellOfClosing(db: Db): Promise<{ announced: number; reminded: number; failed: number }> {
  await tellOfOverdue(db);
  const result = { announced: 0, reminded: 0, failed: 0 };
  // the app went down between setting the day and the mail: begins anew, with all its days
  await db.query(`update zt_orgs set closes_at = null, closing_by = null where closing_by = 'trial' and closing_announced is null and updated_at < now() - interval '1 hour'`);
  if (env.trialCloseDays) {
    const { rows } = await db.query<{ id: string }>(
      `select o.id from zt_orgs o where o.deleted_at is null and o.closes_at is null and greatest(o.trial_ends_at, o.closing_kept_at) < now() - ($1 || ' days')::interval and o.trial_ends_at < now()
          and not exists (select 1 from zt_orders r where r.org_id = o.id) order by o.trial_ends_at, o.id`, [String(env.trialCloseDays)]);
    for (const { id } of rows) {
      try {
        const { told } = await announceClosing(db, id, { id: null, email: 'system', ip: null }, 'trial');
        result[told ? 'announced' : 'failed']++; // tomorrow again
      } catch (e) {
        result.failed++;
        console.warn('[closing] not announced', id, e instanceof Error ? e.message : e);
      }
    }
  }
  const { rows: soon } = await db.query<OrgRow>(
    `update zt_orgs set closing_told = closes_at where deleted_at is null and closes_at between now() and now() + ($1 || ' days')::interval and closing_told is distinct from closes_at returning *`, [String(LAST_DAYS)]);
  for (const org of soon) {
    const day = dayOf(org.closes_at!, org);
    const ok = await toOwners(db, org, `${org.name} wird am ${day} gelöscht`, `Hallo,\n\neine letzte Erinnerung: Am ${day} löschen wir ${org.name} mit allen Personen, Zeiten und Unterlagen. Das lässt sich danach nicht rückgängig machen.\n\n${HOW}`).catch(() => false);
    result[ok ? 'reminded' : 'failed']++;
    if (!ok) await db.query(`update zt_orgs set closing_told = null where id = $1 and closing_told = closes_at`, [org.id]);
  }
  return result;
}

/** Every night: what is due goes for good, and the owners get it in writing. */
export async function deleteClosed(db: Db): Promise<number> {
  const { rows: due } = await db.query<{ id: string }>(`select id from zt_orgs where closes_at <= now() order by closes_at, id`);
  let deleted = 0;
  for (const { id } of due) {
    try {
      if (await deleteCompany(db, id)) deleted++;
    } catch (e) {
      console.error('[closing] company not deleted', id, e instanceof Error ? e.message : e);
    }
  }
  await confirmDeleted(db);
  // written by something that was under way while its company went
  for (const t of ['zt_audit_log', 'zt_mail_log']) await db.query(`delete from ${t} l where org_id is not null and not exists (select 1 from zt_orgs o where o.id = l.org_id)`);
  return deleted;
}

async function deleteCompany(db: Db, id: string): Promise<boolean> {
  return db.tx(async (c) => {
    if (db.kind === 'pg') await c.query(`set local statement_timeout = '15min'`); // years of bookings of a large company
    // taken back, put off or under contract in the meantime
    const { rows } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 and closes_at <= now() and case closing_by when 'owner' then ${STILL.owner} when 'trial' then closing_announced is not null and ${STILL.trial} else true end for update`, [id]);
    if (!rows[0]) return false;
    const to = await addresses(c, rows[0]);
    await c.query(
      `insert into zt_closed_orgs (org_id, slug, name, closing_by, was_trial, people, entries, tell)
       select id, slug, name, coalesce(closing_by, 'operator'), trial_ends_at is not null, (select count(*) from zt_users where org_id = $1), (select count(*) from zt_time_entries where org_id = $1), $2 from zt_orgs where id = $1`,
      [id, to.length ? to : [env.operatorEmail]], // nobody left to write to: the operator passes it on
    );
    // these have no foreign key; everything else hangs on the people and on the company
    await c.query(`delete from zt_audit_log where org_id = $1`, [id]);
    await c.query(`delete from zt_mail_log where org_id = $1`, [id]);
    await c.query(`delete from zt_rate_limits where key like '%' || $1`, [id]);
    await c.query(`delete from zt_users where org_id = $1`, [id]);
    await c.query(`delete from zt_orgs where id = $1`, [id]);
    return true;
  });
}

/** The confirmation in writing. A mail that did not go out is tried again the next nights, for two weeks. */
async function confirmDeleted(db: DbClient): Promise<void> {
  type Closed = { org_id: string; slug: string; name: string; was_trial: boolean; tell: string[]; deleted_at: string };
  const free = `cardinality(tell) > 0 and (told_at is null or told_at < now() - interval '1 hour')`; // an hour: the app went down while they were sent
  const { rows: late } = await db.query<Closed>(`update zt_closed_orgs c set tell = '{}', told_at = null from zt_closed_orgs o where o.org_id = c.org_id and cardinality(c.tell) > 0 and c.deleted_at < now() - interval '14 days' returning c.org_id, c.slug, c.name, o.tell, c.deleted_at`);
  for (const x of late) await sendMail({ to: env.operatorEmail, subject: `Bestätigung nicht zugestellt: ${x.name}`, ...operatorMail(`Bestätigung nicht zugestellt: ${x.name}`, `${x.name} (${x.slug}) ist am ${dayOf(x.deleted_at, { time_zone: 'Europe/Vienna' })} gelöscht worden. Die schriftliche Bestätigung ging zwei Wochen lang nicht hinaus an: ${x.tell.join(', ')}. Bitte auf anderem Weg bestätigen; in Fairhours sind die Adressen jetzt gelöscht.`), template: 'closing_notice', orgId: null });
  const { rows: open } = await db.query<{ org_id: string }>(`select org_id from zt_closed_orgs where ${free} order by deleted_at, org_id`);
  for (const { org_id } of open) {
    // taken before the mail goes out, so that two runs send one
    const x = (await db.query<Closed>(`update zt_closed_orgs set told_at = now() where org_id = $1 and ${free} returning *`, [org_id])).rows[0];
    if (!x) continue;
    const name = x.was_trial ? withoutLinks(x.name) : x.name;
    const text = `Hallo,\n\nwir bestätigen: ${name} ist am ${dayOf(x.deleted_at, { time_zone: 'Europe/Vienna' })} mit allen Personen, Zeiten und Unterlagen aus Fairhours gelöscht worden. In den verschlüsselten Sicherungen verschwinden die Daten innerhalb von 30 Tagen. Als Nachweis behalten wir den Namen der Firma, die Zahl der Personen und Buchungen, den Tag der Löschung und ein Jahr lang, dass diese E-Mail an dich ging.\n\nDanke, dass ihr Fairhours ausprobiert oder verwendet habt.`;
    for (const to of x.tell) {
      const { ok } = await sendMail({ to, subject: `Fairhours: ${name} ist gelöscht`, ...operatorMail(`${name} ist gelöscht`, text), template: 'closed', orgId: null }).catch(() => ({ ok: false }));
      if (ok) await db.query(`update zt_closed_orgs set tell = array_remove(tell, $2) where org_id = $1`, [org_id, to]);
    }
    await db.query(`update zt_closed_orgs set told_at = null where org_id = $1 and cardinality(tell) > 0`, [org_id]);
  }
}

/** Companies that should be gone since yesterday, for /api/health; without names, since everybody can read it. */
export async function closingWarning(db: DbClient): Promise<string | null> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from zt_orgs where closes_at < now() - interval '1 day'`);
  return rows[0].n ? `${rows[0].n} ${rows[0].n === 1 ? 'company was' : 'companies were'} not deleted on the announced day (ops/RUNBOOK.md section 9)` : null;
}
/** The same to the operator, with the reminders of the morning, once a week as long as it lasts. */
async function tellOfOverdue(db: DbClient): Promise<void> {
  const { rows } = await db.query<OrgRow>(`select * from zt_orgs where closes_at < now() - interval '1 day' order by closes_at`);
  if (!rows.length || (await countEvent(db, 'closing:overdue', { max: 1, windowMinutes: 7 * 24 * 60 - 60 }))) return;
  const list = rows.map((o) => `${o.name} (${o.slug}), vorgemerkt für ${dayOf(o.closes_at!, o)}${o.closing_by !== 'operator' && !o.trial_ends_at ? ': hat inzwischen einen Vertrag' : ''}`).join('\n');
  const { ok } = await sendMail({ to: env.operatorEmail, subject: 'Fairhours: Löschung nicht ausgeführt', ...operatorMail('Löschung nicht ausgeführt', `Diese Firmen sollten schon gelöscht sein:\n\n${list}\n\nHat eine davon inzwischen eine Bestellung, einen Vertrag oder eine Verlängerung, dann nimm die Löschung mit "keep" zurück. Sonst steht der Grund im Log der App unter [closing] (RUNBOOK, Abschnitt 9).`), template: 'closing_notice', orgId: null });
  if (!ok) await uncountEvent(db, ['closing:overdue']);
}
