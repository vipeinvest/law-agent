import 'server-only';
import type { DbClient } from '@/db/client';
import { env } from './env';
import { escapeHtml, layout, sendMail } from './mail';
import type { OrgRow, UserRow } from './org';

/** Active people with an address who have neither been invited nor signed in. */
export const UNTOLD = `active and email is not null and deleted_at is null and invited_at is null and last_login_at is null`;

/** First invitation for everybody who has had none, or for those of them in `ids`. */
export async function inviteUntold(db: DbClient, org: OrgRow, senderName: string, ids?: string[]): Promise<{ invited: string[]; notSent: string[] }> {
  const { rows } = await db.query<{ id: string }>(`select id from zt_users where org_id = $1 and ${UNTOLD} and ($2::uuid[] is null or id = any($2::uuid[])) order by name`, [org.id, ids ?? null]);
  const invited: string[] = [];
  const notSent: string[] = [];
  for (const { id } of rows) {
    // taken before sending, so that a second click never sends twice
    const { rows: mine } = await db.query<UserRow>(`update zt_users set invited_at = now() where id = $1 and invited_at is null returning *`, [id]);
    if (!mine[0]) continue;
    if (await sendLoginInvite(db, org, mine[0], senderName)) invited.push(id);
    else {
      notSent.push(mine[0].name);
      await db.query(`update zt_users set invited_at = null where id = $1`, [id]);
    }
  }
  return { invited, notSent };
}

/** Login invitation (shared by admin "Mitarbeiter anlegen", the staff list and the production seed). Says whether it was sent. */
export async function sendLoginInvite(db: DbClient, org: OrgRow, user: UserRow, senderName: string): Promise<boolean> {
  void db;
  const appName = (org.theme as { appName?: string })?.appName || 'Fairhours';
  const link = `${env.appUrl}/login?org=${encodeURIComponent(org.slug)}`;
  const text = user.role === 'payroll' ? `Hallo ${user.name},\n\n${org.name} gibt dir Zugang zur Zeiterfassung ${appName}. Dort holst du die Monatsdaten für die Lohnverrechnung selbst ab: Stunden, Überstunden, Abwesenheiten und Zulagen als Excel oder CSV, dazu die Arbeitszeitnachweise als PDF. Ändern kannst du dort keine Zeiten.\n\nSo meldest du dich an:\n1. ${link} öffnen\n2. Deine E-Mail-Adresse ${user.email} eingeben\n3. Den 6-stelligen Code aus der E-Mail eintippen, ein Passwort brauchst du nicht.\n\nBetreust du mehrere Firmen, die ${appName} verwenden, genügt eine Anmeldung für alle.\n\nViele Grüße\n${senderName}` : `Hallo ${user.name},\n\n${org.name} erfasst Arbeitszeiten ab sofort mit ${appName}.\n\nSo meldest du dich an:\n1. ${link} öffnen (am Handy gern zum Startbildschirm hinzufügen)\n2. Deine E-Mail-Adresse ${user.email} eingeben\n3. Den 6-stelligen Code aus der E-Mail eintippen – fertig, kein Passwort nötig.\n\nDeine Daten bleiben nur für dich und deine Führungskraft sichtbar. Informationen zum Datenschutz findest du in der App unter Profil.\n\nViele Grüße\n${senderName}`;
  const sent = await sendMail({
    to: user.email,
    subject: user.role === 'payroll' ? `Zugang zu den Lohndaten von ${org.name}` : `Einladung: Zeiterfassung ${appName}`,
    text,
    html: layout(`Willkommen bei ${appName}`, `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p><p><a href="${link}" style="display:inline-block;padding:10px 16px;background:${(org.theme as { primary?: string })?.primary || '#1f5f5b'};color:#fff;border-radius:8px;text-decoration:none">Jetzt anmelden</a></p>`, { name: appName, color: (org.theme as { primary?: string })?.primary }),
    template: 'invite',
    orgId: org.id,
  });
  return sent.ok;
}
