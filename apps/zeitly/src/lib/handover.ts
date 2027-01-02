import 'server-only';
import type { DbClient } from '@/db/client';
import { toISODate, weekStart } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { env } from './env';
import { handoverOf, type Handover } from './handover-mode';
import { fmtDate } from './format';
import { inTx, lockedMonths, lockUsers } from './locks';
import { mailTo } from './mail';
import { hello, mailPerson } from './mail-person';
import type { OrgRow, UserRow } from './org';
import { isLockedStatus, listOrgAbsences, listPeriodsBetween, listUsers, projectNames, recordsTime, visibleUsers } from './repo';
import { shiftVersion, type ShiftRow, type ShiftVersion } from './repo-v2';
import { ahead, getShift, knownVersion, settled } from './roster';
import { fitsByItself, isEmployed, judge, mailOffers, offersOf, offerTo, sameTimes, seenAs, shiftTexts, stillOffered, surroundings } from './replacement';
import { offOn } from './work-ahead';
import { assertCanManage, managersOf, sameTeam } from './team';

/**
 * Employees can say that they would like to give away a shift. Nothing changes by that alone: the shift stays theirs
 * until somebody else has it.
 */

interface HandoverRow {
  id: string;
  shift_id: string;
  user_id: string;
  offered: ShiftVersion;
  created_at: string;
  status: 'open' | 'withdrawn' | 'declined' | 'done';
}
const wishesOf = async (db: DbClient, orgId: string, by: 'shift_id' | 'user_id', ids: string[]) =>
  ids.length ? (await db.query<HandoverRow>(`select * from zt_shift_handovers where org_id = $1 and ${by} = any($2::uuid[]) and status in ('open','declined') order by created_at`, [orgId, ids])).rows : [];
/** The wish is about the shift at that time; at another time it can be given away again. */
const about = (w: HandoverRow, sh: ShiftRow) => sameTimes(w.offered, shiftVersion(sh));

export interface HandoverView {
  state: 'can' | 'open' | 'declined';
  /** Colleagues who were asked for the shift, and how many of them said no. */
  asked: number;
  declined: number;
  /** Colleagues are asked at once, and the first who agrees has the shift. */
  team: boolean;
}

/** For each of these own shifts whether it can be given away or how it stands; what is not in it cannot be. */
export async function handovers(db: DbClient, org: OrgRow, user: UserRow, shifts: ShiftRow[]): Promise<Record<string, HandoverView>> {
  if (handoverOf(org) === 'off') return {};
  const mine = shifts.filter((x) => ahead(x, org));
  if (!mine.length) return {};
  const dates = mine.map((x) => x.date).sort();
  const ids = mine.map((x) => x.id);
  const [absences, closed, wishes, offers, current] = [
    (await listOrgAbsences(db, org.id, dates[0], dates.at(-1)!, 'approved')).filter((a) => a.user_id === user.id),
    (await listPeriodsBetween(db, org.id, user.id, dates[0], dates.at(-1)!)).filter((p) => isLockedStatus(p.status)),
    await wishesOf(db, org.id, 'user_id', [user.id]),
    await offersOf(db, org.id, ids),
    // a shift that is being moved to somebody else is not theirs to decide about any more
    (await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and id = any($2::uuid[]) and user_id = $3 and deleted_at is null and not removed`, [org.id, ids, user.id])).rows,
  ];
  const out: Record<string, HandoverView> = {};
  for (const x of mine) {
    const now = current.find((k) => k.id === x.id);
    if (!now || offOn(absences, user.id, x.date) || closed.some((p) => x.date.startsWith(`${p.year}-${String(p.month).padStart(2, '0')}`))) continue;
    const last = wishes.filter((w) => w.shift_id === x.id && about(w, x)).at(-1);
    if (!last && !settled(x)) continue;
    const those = last?.status === 'open' ? offers.filter((o) => o.shift_id === x.id && stillOffered(o, now)) : [];
    const people = new Set(those.map((o) => o.user_id));
    out[x.id] = { state: last ? (last.status as 'open' | 'declined') : 'can', asked: people.size, declined: [...people].filter((id) => !those.some((o) => o.user_id === id && o.status === 'open')).length, team: handoverOf(org) === 'team' };
  }
  return out;
}

const GONE = 'Diese Schicht wurde inzwischen geändert. Bitte lade die Seite neu.';

/** The own shift as it is now that its person is locked. */
async function ownShift(c: DbClient, s: Session, id: string): Promise<ShiftRow> {
  const sh = await getShift(c, s.org.id, id);
  if (!sh || sh.user_id !== s.user.id) throw new ApiError(404, GONE);
  return sh;
}

/** How many are asked at once; whoever plans can ask more. */
const MOST = 15;
/** Same department, same manager, or both without one: who can be asked without anybody having a look first. */
export async function colleagues(db: DbClient, org: OrgRow, u: UserRow, date: string): Promise<UserRow[]> {
  return (await listUsers(db, org.id)).filter((x) => x.id !== u.id && x.email && recordsTime(x) && sameTeam(u, x) && isEmployed(org, x, date));
}

/** Those of them nothing speaks against, the most suitable first. */
async function suitable(c: DbClient, org: OrgRow, team: UserRow[], sh: ShiftRow): Promise<UserRow[]> {
  const at = await surroundings(c, org, team, sh, true);
  const free = (j: ReturnType<typeof judge>) => j.contractMinutes - j.weekMinutes;
  return team
    .map((u) => ({ u, j: judge(org, u, sh, at) }))
    .filter(({ u, j }) => fitsByItself(org, u, sh, at, j))
    .sort((a, b) => Number(b.j.wants) - Number(a.j.wants) || Number(b.j.knowsPlace) - Number(a.j.knowsPlace) || free(b.j) - free(a.j))
    .slice(0, MOST)
    .map(({ u }) => u);
}

export interface HandoverResult {
  /** Colleagues who were asked. */
  asked: number;
  /** False: no mail reached anybody who plans. */
  told: boolean;
}

/** The person would like to give the shift away. Doing it twice changes nothing. */
export async function offerShift(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<HandoverResult> {
  const mode = handoverOf(s.org);
  if (mode === 'off') throw new ApiError(403, 'Schichten abgeben ist in deinem Betrieb nicht eingeschaltet. Bitte sprich mit deiner Führungskraft.');
  const done = await inTx(db, async (c) => {
    await lockUsers(c, [s.user.id]);
    const sh = await ownShift(c, s, id);
    if (!sh.removed && !ahead(sh, s.org) && !sh.adopted_entry_id) throw new ApiError(409, 'Die Schicht hat schon begonnen. Bitte melde dich direkt bei deiner Führungskraft.');
    if (!ahead(sh, s.org) || !settled(sh)) throw new ApiError(409, GONE);
    if ((await lockedMonths(c, s, s.user.id, sh.date, sh.date)).length) throw new ApiError(409, 'Der Monat ist schon abgeschlossen.');
    if (offOn(await listOrgAbsences(c, s.org.id, sh.date, sh.date, 'approved'), s.user.id, sh.date)) throw new ApiError(409, 'An diesem Tag bist du schon als abwesend eingetragen.');
    const before = await wishesOf(c, s.org.id, 'shift_id', [sh.id]);
    const last = before.filter((w) => w.user_id === s.user.id && about(w, sh)).at(-1);
    if (last?.status === 'declined') throw new ApiError(409, 'Deine Führungskraft hat für diese Schicht schon abgelehnt. Bitte sprich mit ihr.');
    if (last?.status === 'open') return null;
    await c.query(`update zt_shift_handovers set status = 'withdrawn', answered_at = now() where shift_id = $1 and status = 'open'`, [sh.id]);
    const wish = (await c.query<{ id: string }>(`insert into zt_shift_handovers (org_id, shift_id, user_id, offered) values ($1,$2,$3,$4) returning id`, [s.org.id, sh.id, s.user.id, JSON.stringify(shiftVersion(sh))])).rows[0].id;
    // a no to this shift stays a no, however often it is given away
    const no = mode === 'team' ? (await offersOf(c, s.org.id, [sh.id])).filter((o) => o.status === 'declined' && sameTimes(o.offered, shiftVersion(sh))).map((o) => o.user_id) : [];
    const team = mode === 'team' ? (await colleagues(c, s.org, s.user, sh.date)).filter((u) => !no.includes(u.id)) : [];
    const asked = team.length ? await offerTo(c, s, sh, await suitable(c, s.org, team, sh), wish) : [];
    await audit(c, actor, s.org.id, 'shift.handover', 'shift', sh.id, null, { userId: s.user.id, date: sh.date, asked: asked.map((a) => a.u.id) });
    return { sh, asked };
  });
  if (!done) return { asked: 0, told: true };
  const { sh, asked } = done;
  const day = fmtDate(sh.date, { weekday: true, year: false });
  const link = `${env.appUrl}/admin/dienstplan?w=${weekStart(sh.date)}&ersatz=${sh.id}`;
  const colleague = asked.length ? `${asked.length === 1 ? 'Eine passende Person ist' : `${asked.length} passende Personen sind`} schon gefragt. Wer zuerst zusagt, bekommt die Schicht, und du bekommst eine E-Mail.\n\n` : '';
  const text = `${s.user.name} möchte diese Schicht abgeben:\n\n${(await shiftTexts(db, s.org.id, sh))(sh)}\n\n${colleague}Bis jemand anderer eingeteilt ist, bleibt die Schicht bei ${s.user.name}.\n\nJemanden einteilen oder fragen: ${link}\nAblehnen: ${env.appUrl}/admin`;
  let told = false;
  for (const m of await managersOf(db, s.user)) told = (await mailTo(s.org, m.email, `${s.user.name} möchte eine Schicht abgeben: ${day}`, 'Schicht abzugeben', text, 'shift_handover')) || told;
  await mailOffers(db, s.org, sh, asked);
  return { asked: asked.length, told };
}

/** The person keeps the shift after all, which whoever plans hears as well. */
export async function keepShift(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<{ kept: boolean }> {
  const sh = await inTx(db, async (c) => {
    await lockUsers(c, [s.user.id]);
    const sh = await ownShift(c, s, id);
    return (await endWish(c, s, actor, sh, 'withdrawn', 'shift.handover_withdraw')) ? sh : null;
  });
  if (!sh) return { kept: false };
  const text = `${s.user.name} behält diese Schicht doch:\n\n${(await shiftTexts(db, s.org.id, sh))(sh)}\n\nDu musst nichts tun. Anfragen an andere, die seit dem Wunsch hinausgegangen sind, sind beendet.\n\nZum Dienstplan: ${env.appUrl}/admin/dienstplan?w=${weekStart(sh.date)}`;
  for (const m of await managersOf(db, s.user)) await mailTo(s.org, m.email, `${s.user.name} behält die Schicht: ${fmtDate(sh.date, { weekday: true, year: false })}`, 'Die Schicht bleibt, wie sie ist', text, 'shift_handover');
  return { kept: true };
}

/** Whoever plans says that the shift has to stay with the person, who hears it by mail. */
export async function declineHandover(db: DbClient, s: Session, actor: AuditActor, id: string, seen: string): Promise<{ name: string; told: boolean }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const found = await getShift(db, s.org.id, id);
  if (!found) throw new ApiError(404, 'Schicht nicht gefunden.');
  const owner = await assertCanManage(db, s, found.user_id);
  if (owner.id === s.user.id) throw new ApiError(409, 'Deine eigene Schicht behältst du unter „Woche“.');
  const sh = await inTx(db, async (c) => {
    await lockUsers(c, [owner.id]);
    const sh = await getShift(c, s.org.id, id);
    if (!sh || seenAs(sh, true) !== seen || !(await endWish(c, s, actor, sh, 'declined', 'shift.handover_decline'))) throw new ApiError(409, 'Der Wunsch ist nicht mehr offen. Bitte schau auf den neuen Stand.');
    return sh;
  });
  const shown = await shiftTexts(db, s.org.id, sh);
  const sent = await mailPerson(s.org, owner, 'shift_handover_answer', (t) => ({
    subject: `${t('Deine Schicht bleibt bei dir')}: ${fmtDate(sh.date, { weekday: true, year: false }, t)}`,
    title: t('Deine Schicht bleibt bei dir'),
    text: [hello(owner.name, t), t('diese Schicht kannst du leider nicht abgeben, sie bleibt bei dir:'), shown(sh, t), `${t('Wenn es für dich gar nicht geht, melde dich bitte direkt bei {name}.', { name: s.user.name })}\n${env.appUrl}/app/woche?d=${weekStart(sh.date)}`].join('\n\n'),
  }));
  return { name: owner.name, told: sent.ok };
}

/** Ends the open wish and the questions put since then; what whoever plans had asked before has another reason. */
async function endWish(c: DbClient, s: Session, actor: AuditActor, sh: ShiftRow, status: 'withdrawn' | 'declined', action: string): Promise<boolean> {
  const known = knownVersion(sh);
  const open = (await wishesOf(c, s.org.id, 'shift_id', [sh.id])).find((w) => w.status === 'open' && w.user_id === sh.user_id && (about(w, sh) || (known && sameTimes(w.offered, known))));
  if (!open) return false;
  await c.query(`update zt_shift_handovers set status = $2, answered_at = now() where id = $1`, [open.id, status]);
  // who is away needs somebody else all the same
  const away = offOn(await listOrgAbsences(c, s.org.id, sh.date, sh.date, 'approved'), sh.user_id, sh.date);
  await c.query(`update zt_shift_offers o set status = 'withdrawn', answered_at = now() from zt_shift_handovers w where w.id = $3 and o.org_id = $1 and o.shift_id = $2 and o.status = 'open' and (o.handover_id = w.id or (not $4::boolean and o.created_at >= w.created_at))`, [s.org.id, sh.id, open.id, !!away]);
  await audit(c, actor, s.org.id, action, 'shift', sh.id, null, { userId: sh.user_id, date: sh.date });
  return true;
}

/** After the setting has changed: what the company does not want any more ends at once. */
export async function applyHandoverMode(db: DbClient, orgId: string, mode: Handover): Promise<void> {
  if (mode === 'team') return;
  await db.query(`update zt_shift_offers set status = 'withdrawn', answered_at = now() where org_id = $1 and status = 'open' and handover_id is not null`, [orgId]);
  if (mode !== 'off') return;
  await db.query(`update zt_shift_handovers set status = 'withdrawn', answered_at = now() where org_id = $1 and status = 'open'`, [orgId]);
}

export interface HandoverWish {
  id: string;
  /** The shift as it is shown. */
  seen: string;
  date: string;
  start: string;
  end: string;
  location: string;
  project: string | null;
  person: string;
  own: boolean;
  asked: number;
  declined: number;
}

/** Shifts people of the own team would like to give away, for the team page. */
export async function handoverWishes(db: DbClient, s: Session): Promise<HandoverWish[]> {
  const people = await visibleUsers(db, s.user);
  const open = (await wishesOf(db, s.org.id, 'user_id', people.map((u) => u.id))).filter((w) => w.status === 'open' && w.offered.date >= toISODate(new Date(Date.now() - 86_400_000), s.org.time_zone));
  if (!open.length) return [];
  const { rows: shifts } = await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and id = any($2::uuid[]) and deleted_at is null and user_id is not null`, [s.org.id, open.map((w) => w.shift_id)]);
  const mine = shifts.filter((x) => ahead(x, s.org) && knownVersion(x) && open.some((w) => w.shift_id === x.id && w.user_id === x.user_id && about(w, x))).sort((a, b) => (a.date + a.start_time < b.date + b.start_time ? -1 : 1));
  const projects = await projectNames(db, s.org.id, mine.map((x) => x.project_id));
  const out: HandoverWish[] = [];
  for (const u of people) {
    const theirs = mine.filter((x) => x.user_id === u.id);
    if (!theirs.length) continue;
    const views = await handovers(db, s.org, u, theirs);
    for (const x of theirs) if (views[x.id]) out.push({ id: x.id, seen: seenAs(x, true), date: x.date, start: x.start_time, end: x.end_time, location: x.location, project: projects.get(x.project_id ?? '') ?? null, person: u.name, own: u.id === s.user.id, asked: views[x.id].asked, declined: views[x.id].declined });
  }
  return out.sort((a, b) => (a.date + a.start < b.date + b.start ? -1 : 1));
}
