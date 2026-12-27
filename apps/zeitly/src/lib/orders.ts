import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { oneLine, type OrderInput } from '@/domain/order';
import { toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { env, orderOpen } from './env';
import { fmtDate } from './format';
import { escapeHtml, layout, sendMail } from './mail';
import type { OrgRow, UserRow } from './org';
import { countEvent, tooMany } from './rate-limit';
import { trialOf } from './trial';

/** From the order on there is at least this much time until the operator has confirmed it. */
export const ORDER_DAYS = 14;

export interface Order {
  company: string;
  address: string;
  uid: string | null;
  billingEmail: string;
  orderedBy: string;
  price: string;
  /** Version of the terms. */
  terms: string;
  people: number;
  orderedAt: string;
  confirmedAt: string | null;
}
interface Row {
  company: string;
  address: string;
  uid_number: string | null;
  billing_email: string;
  ordered_by: string;
  price_text: string;
  terms_version: string;
  people: number;
  created_at: string;
  confirmed_at: string | null;
}
/** Of the terms as they are now. */
export const termsVersion = () => env.signupTermsVersion || 'demo';
export async function orderOf(db: DbClient, orgId: string): Promise<Order | null> {
  const { rows } = await db.query<Row>(`select * from zt_orders where org_id = $1`, [orgId]);
  const r = rows[0];
  return r ? { company: r.company, address: r.address, uid: r.uid_number, billingEmail: r.billing_email, orderedBy: r.ordered_by, price: r.price_text, terms: r.terms_version, people: r.people, orderedAt: r.created_at, confirmedAt: r.confirmed_at } : null;
}
/** Without those who only fetch the payroll, usually the tax adviser. */
export async function peopleOf(db: DbClient, orgId: string): Promise<number> {
  return (await db.query<{ n: number }>(`select count(*)::int as n from zt_users where org_id = $1 and role <> 'payroll' and active and deleted_at is null`, [orgId])).rows[0].n;
}
export async function ownersOf(db: DbClient, orgId: string): Promise<UserRow[]> {
  return (await db.query<UserRow>(`select * from zt_users where org_id = $1 and role = 'owner' and active and deleted_at is null order by created_at, id`, [orgId])).rows;
}

export const dayOf = (at: string, org: Pick<OrgRow, 'time_zone'>) => fmtDate(toISODate(at, org.time_zone));
/** The two forms of a plain mail from the operator, answered to the operator. */
export const operatorMail = (title: string, text: string, replyTo: string = env.operatorEmail) => ({ text, html: layout(title, `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, undefined, undefined, replyTo), replyTo });
/** For the log. */
const details = ({ company, address, uid, billingEmail, price, terms }: Order) => ({ company, address, uid, billingEmail, price, termsVersion: terms });
/** Everything the operator needs to confirm it. */
const forOperator = (org: OrgRow, o: Order) =>
  `Firma: ${o.company}\nAnschrift: ${o.address}\nUID-Nummer: ${o.uid ?? 'keine angegeben'}\nRechnung an: ${o.billingEmail}\nBestellt von: ${o.orderedBy}\nPersonen: ${o.people}\nPreis: ${o.price}\nTest bis: ${org.trial_ends_at ? dayOf(org.trial_ends_at, org) : '-'}\n\nUmstellen (RUNBOOK, Abschnitt 9): {"action":"activate","slug":"${org.slug}"}`;

/** The owner orders, or corrects the order as long as it is not confirmed. Work goes on meanwhile. */
export async function placeOrder(db: Db, s: Session, actor: AuditActor, b: OrderInput): Promise<{ order: Order; trialEndsAt: string; told: boolean }> {
  if (!orderOpen()) throw new ApiError(404, `Bestellen geht hier noch nicht. Bitte schreib an ${env.operatorEmail}.`);
  const wait = await countEvent(db, `order:${s.org.id}`, { max: 10, windowMinutes: 24 * 60 });
  if (wait) throw tooMany('Zu viele Änderungen an der Bestellung.', wait);
  const { org, order, first, version } = await db.tx(async (c) => {
    const { rows: orgs } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for update`, [s.org.id]);
    if (orgs[0].closes_at) throw new ApiError(409, 'Für deine Firma ist die Löschung vorgemerkt. Nimm sie zuerst in den Einstellungen zurück.');
    if (!trialOf(orgs[0])) throw new ApiError(409, 'Deine Firma ist schon umgestellt. Eine Bestellung ist nicht mehr nötig.');
    const earlier = await orderOf(c, s.org.id);
    const first = !earlier;
    // what was agreed on stays when a mistake is put right
    const [price, terms] = earlier ? [earlier.price, earlier.terms] : [env.priceText, termsVersion()];
    if (b.price !== price) throw new ApiError(409, 'Der Preis hat sich inzwischen geändert. Bitte die Seite neu laden.');
    if (b.terms !== terms) throw new ApiError(409, 'Die Nutzungsbedingungen haben sich inzwischen geändert. Bitte die Seite neu laden.');
    const { rows: saved } = await c.query<{ v: string }>(
      `insert into zt_orders (org_id, company, address, uid_number, billing_email, ordered_by, price_text, terms_version, people) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (org_id) do update set company = excluded.company, address = excluded.address, uid_number = excluded.uid_number, billing_email = excluded.billing_email, ordered_by = excluded.ordered_by, price_text = excluded.price_text, terms_version = excluded.terms_version, people = excluded.people, operator_told_at = null, updated_at = now() returning updated_at::text as v`,
      [s.org.id, b.company, b.address, b.uid, b.billingEmail, `${oneLine(s.user.name)}, ${s.user.email}`, price, terms, await peopleOf(c, s.org.id)],
    );
    // the same details stand on the records of working time; what was entered there by somebody stays
    const { rows } = await c.query<OrgRow>(
      `update zt_orgs set legal_name = case when coalesce(legal_name, '') in ('', coalesce($7::text, '')) then $2 else legal_name end,
              address = case when coalesce(address, '') in ('', coalesce($8::text, '')) then $3 else address end,
              uid_number = case when coalesce(uid_number, '') in ('', coalesce($9::text, '')) then $4 else uid_number end,
              trial_ends_at = case when $5::boolean then greatest(trial_ends_at, now() + ($6 || ' days')::interval) else trial_ends_at end, updated_at = now() where id = $1 returning *`,
      [s.org.id, b.company, b.address, b.uid, first, String(ORDER_DAYS), earlier?.company ?? null, earlier?.address ?? null, earlier?.uid ?? null],
    );
    await audit(c, actor, s.org.id, 'org.order', 'org', s.org.id, earlier && details(earlier), { ...details((await orderOf(c, s.org.id))!), again: !first });
    return { org: rows[0], order: (await orderOf(c, s.org.id))!, first, version: saved[0].v };
  });
  const ok = await tellOperator(org, order, first ? 'Bestellung' : 'Bestellung geändert', s.user.email);
  if (ok) await db.query(`update zt_orders set operator_told_at = now() where org_id = $1 and updated_at::text = $2`, [org.id, version]);
  const until = trialOf(org)!.over
    ? `Solange sie nicht bestätigt ist, sind neue Einträge gesperrt, denn die Testphase ist seit ${dayOf(org.trial_ends_at!, org)} zu Ende. Dauert es dir zu lange, antworte einfach auf diese E-Mail.`
    : `Bis dahin arbeitet ihr einfach weiter, auf jeden Fall bis ${dayOf(org.trial_ends_at!, org)}.`;
  const text = `Hallo ${s.user.name},\n\n${first ? 'danke für deine Bestellung' : 'deine geänderten Angaben sind da'}. Wir prüfen sie und bestätigen sie dir per E-Mail. ${until}\n\nFirma: ${order.company}\nAnschrift: ${order.address}\nUID-Nummer: ${order.uid ?? 'keine angegeben'}\nRechnung an: ${order.billingEmail}\nPreis: ${order.price}\n\nStimmt etwas nicht? Ändern kannst du es hier:\n${env.appUrl}/admin/bestellen`;
  // to the mailbox that was confirmed at the login, not to one entered since
  await sendMail({ to: s.confirmedEmail ?? s.user.email, subject: 'Fairhours: deine Bestellung', ...operatorMail('Deine Bestellung', text), template: 'order_received', orgId: org.id });
  return { order, trialEndsAt: org.trial_ends_at!, told: ok };
}

/** The operator has switched the company to a contract: whoever ordered in the app hears about it. */
export async function confirmOrder(db: DbClient, org: OrgRow): Promise<boolean> {
  const { rows } = await db.query(`update zt_orders set confirmed_at = now() where org_id = $1 and confirmed_at is null returning org_id`, [org.id]);
  return rows.length > 0;
}
/** Whether at least one owner got it. */
export async function tellConfirmed(db: DbClient, org: OrgRow): Promise<boolean> {
  const order = (await orderOf(db, org.id))!;
  let told = false;
  for (const owner of await ownersOf(db, org.id)) {
    const text = `Hallo ${owner.name},\n\ndeine Bestellung ist bestätigt. Für ${org.name} gibt es ab jetzt kein Enddatum mehr, alle Zeiten und Einstellungen aus der Testphase bleiben.\n\nPreis: ${order.price}\nRechnung an: ${order.billingEmail}\n\nFragen? Antworte einfach auf diese E-Mail.`;
    if ((await sendMail({ to: owner.email, subject: 'Fairhours: Bestellung bestätigt', ...operatorMail('Bestellung bestätigt', text), template: 'order_confirmed', orgId: org.id })).ok) told = true;
  }
  return told;
}

const SOON = 7;
/**
 * Every morning: the owner hears once that the trial ends within a week, and once that it has ended. With an order in
 * place it is the operator who hears about it, since the company is waiting for them; the owner only once work has
 * stopped. Orders the operator got no mail about are sent again.
 */
export async function tellOfTrialEnd(db: DbClient): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  await tellUntold(db, result);
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where deleted_at is null and closes_at is null and trial_ends_at between now() - ($1 || ' days')::interval and now() + ($1 || ' days')::interval order by trial_ends_at, id`, [String(SOON)]);
  for (const org of orgs) {
    const over = trialOf(org)!.over;
    const told = over ? 'trial_over_told' : 'trial_soon_told';
    // read with milliseconds, stored with microseconds; taken before the mail goes out, so that two runs send one; an extended trial has a new end
    const claim = await db.query(`update zt_orgs set ${told} = trial_ends_at where id = $1 and date_trunc('milliseconds', trial_ends_at) = $2 and ${told} is distinct from trial_ends_at returning id`, [org.id, org.trial_ends_at]);
    if (!claim.rows.length) continue;
    try {
      const order = await orderOf(db, org.id);
      const ok = order ? await remindAboutOrder(db, org, order, over) : await tellOwners(db, org, over);
      if (ok) {
        result.sent++;
        continue;
      }
    } catch (e) {
      console.warn('[trial] company skipped', org.id, e instanceof Error ? e.message : e);
    }
    result.failed++;
    await db.query(`update zt_orgs set ${told} = null where id = $1`, [org.id]); // tomorrow again
  }
  return result;
}

async function tellOperator(org: OrgRow, order: Order, what: string, replyTo?: string | null): Promise<boolean> {
  const title = oneLine(`${what}: ${org.name}`);
  return (await sendMail({ to: env.operatorEmail, subject: title, ...operatorMail(title, forOperator(org, order), replyTo ?? undefined), template: 'order_notice', orgId: null })).ok;
}

/** Orders whose mail did not go out; not those being placed right now. */
async function tellUntold(db: DbClient, result: { sent: number; failed: number }): Promise<void> {
  const { rows } = await db.query<{ org_id: string }>(`update zt_orders o set operator_told_at = now() from zt_orgs g where g.id = o.org_id and g.deleted_at is null and o.confirmed_at is null and o.operator_told_at is null and o.updated_at < now() - interval '10 minutes' returning o.org_id`);
  for (const { org_id } of rows) {
    const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [org_id]);
    const ok = await tellOperator(orgs[0], (await orderOf(db, org_id))!, 'Bestellung').catch(() => false);
    result[ok ? 'sent' : 'failed']++;
    if (!ok) await db.query(`update zt_orders set operator_told_at = null where org_id = $1`, [org_id]);
  }
}

async function remindAboutOrder(db: DbClient, org: OrgRow, order: Order, over: boolean): Promise<boolean> {
  const ok = await tellOperator(org, order, over ? 'Bestellung wartet, Test abgelaufen' : 'Bestellung wartet');
  if (!ok || !over) return ok;
  for (const owner of await ownersOf(db, org.id)) {
    const text = `Hallo ${owner.name},\n\ndeine Bestellung für ${org.name} vom ${dayOf(order.orderedAt, org)} ist noch nicht bestätigt, und die Testphase ist am ${dayOf(org.trial_ends_at!, org)} zu Ende gegangen. Neue Einträge sind deshalb gerade gesperrt, Ansehen und Exportieren geht weiter.\n\nWir haben eine Erinnerung bekommen. Soll es schneller gehen, antworte einfach auf diese E-Mail.`;
    await sendMail({ to: owner.email, subject: 'Fairhours: deine Bestellung wartet noch auf uns', ...operatorMail('Deine Bestellung wartet noch auf uns', text), template: 'trial_end', orgId: org.id });
  }
  return true;
}

async function tellOwners(db: DbClient, org: OrgRow, over: boolean): Promise<boolean> {
  const { rows } = await db.query<{ days: number; people: number }>(`select count(distinct (user_id, date))::int as days, count(distinct user_id)::int as people from zt_time_entries where org_id = $1 and deleted_at is null`, [org.id]);
  const { days, people } = rows[0];
  const day = dayOf(org.trial_ends_at!, org);
  const so = days ? `\n\nBisher ${days === 1 ? 'ist 1 Arbeitstag' : `sind ${days} Arbeitstage`} von ${people === 1 ? '1 Person' : `${people} Personen`} erfasst.` : '';
  const how = orderOpen() ? `Bestellen kannst du direkt in der App, deine Daten bleiben, wie sie sind:\n${env.appUrl}/admin/bestellen\n\n${env.priceText}` : 'Wenn ihr weitermachen wollt, antworte einfach auf diese E-Mail.';
  let sent = false;
  for (const owner of await ownersOf(db, org.id)) {
    const text = over
      ? `Hallo ${owner.name},\n\ndie Testphase von ${org.name} ist am ${day} zu Ende gegangen.${so}\n\nAnsehen und Exportieren geht weiter, neue Einträge sind gesperrt. Verrechnet wird nichts.\n\n${how}\n\n${env.trialCloseDays ? 'Bevor wir etwas löschen, bekommst du mindestens 30 Tage vorher eine E-Mail.' : 'Das ist die letzte Nachricht zu diesem Test.'}`
      : `Hallo ${owner.name},\n\ndie Testphase von ${org.name} endet am ${day}.${so}\n\nDanach könnt ihr weiter ansehen und exportieren, aber nichts Neues eintragen. Ohne Bestellung wird nichts verrechnet.\n\n${how}`;
    const title = over ? 'Dein Test ist zu Ende' : `Dein Test endet am ${day}`;
    if ((await sendMail({ to: owner.email, subject: `Fairhours: ${title}`, ...operatorMail(title, text), template: 'trial_end', orgId: org.id })).ok) sent = true;
  }
  return sent;
}
