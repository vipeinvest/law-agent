import 'server-only';
import type { DbClient } from '@/db/client';
import { env } from './env';
import { LANG_NAMES, LANGS, type T } from '@/i18n/core';
import { mailPerson } from './mail-person';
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

/** How to get into the app, in three steps. */
export const loginSteps = (t: T, link: string, email: string | null) =>
  [t('So meldest du dich an:'), t('1. {link} öffnen (am Handy gern zum Startbildschirm hinzufügen)', { link }), t('2. Deine E-Mail-Adresse {email} eingeben', { email: email ?? '' }), t('3. Den 6-stelligen Code aus der E-Mail eintippen – fertig, kein Passwort nötig.')].join('\n');

/** Login invitation (shared by admin "Mitarbeiter anlegen", the staff list and the production seed). Says whether it was sent. */
export async function sendLoginInvite(db: DbClient, org: OrgRow, user: UserRow, senderName: string): Promise<boolean> {
  void db;
  const appName = (org.theme as { appName?: string })?.appName || 'Fairhours';
  const link = `${env.appUrl}/login?org=${encodeURIComponent(org.slug)}`;
  // whose language nobody has set gets the mail in German: say that the app speaks others too
  const others = user.role !== 'payroll' && !user.lang ? LANGS.filter((l) => l !== 'de').map((l) => LANG_NAMES[l]).join(', ') : '';
  const sent = await mailPerson(
    org,
    // the office reads German, and its text exists in German only
    user.role === 'payroll' ? { email: user.email } : user,
    'invite',
    (t) => ({
      subject: user.role === 'payroll' ? `Zugang zu den Lohndaten von ${org.name}` : t('Einladung: Zeiterfassung {app}', { app: appName }),
      title: t('Willkommen bei {app}', { app: appName }),
      text:
        user.role === 'payroll'
          ? `Hallo ${user.name},\n\n${org.name} gibt dir Zugang zur Zeiterfassung ${appName}. Dort holst du die Monatsdaten für die Lohnverrechnung selbst ab: Stunden, Überstunden, Abwesenheiten und Zulagen als Excel oder CSV, dazu die Arbeitszeitnachweise als PDF. Ändern kannst du dort keine Zeiten.\n\nSo meldest du dich an:\n1. ${link} öffnen\n2. Deine E-Mail-Adresse ${user.email} eingeben\n3. Den 6-stelligen Code aus der E-Mail eintippen, ein Passwort brauchst du nicht.\n\nBetreust du mehrere Firmen, die ${appName} verwenden, genügt eine Anmeldung für alle.\n\nViele Grüße\n${senderName}`
          : [t('Hallo {name},', { name: user.name }), t('{org} erfasst Arbeitszeiten ab sofort mit {app}.', { org: org.name, app: appName }), loginSteps(t, link, user.email), others && `Die App gibt es auch in: ${others}`, t('Wer deine Daten sehen darf, steht in der Datenschutzinformation in der App unter „Profil“.'), `${t('Viele Grüße')}\n${senderName}`].join('\n\n'),
      button: t('Jetzt anmelden'),
    }),
    // behind the # the address reaches neither the server's log nor another page
    { link: `${link}#${encodeURIComponent(user.email ?? '')}` },
  );
  return sent.ok;
}
