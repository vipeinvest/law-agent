import 'server-only';
import type { DbClient } from '@/db/client';
import { currentPlace } from '@/domain/places';
import { lacking } from '@/domain/qualifications';
import { addDays, toISODate, weekStart } from '@/domain/time';
import type { EntryLocation } from '@/domain/types';
import { ApiError } from './api';
import { usesRoster } from './availability';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { env } from './env';
import { colleagues } from './handover';
import { handoverOf } from './handover-mode';
import { de, type T, type Translate } from '@/i18n/core';
import { ABSENCE_LABELS, fmtDate } from './format';
import { inTx, lockedMonths, lockUsers } from './locks';
import { mailTo } from './mail';
import { hello, mailPerson } from './mail-person';
import type { OrgRow, UserRow } from './org';
import { orgPlaces } from './places';
import { heldBy, listQualifications } from './qualifications';
import { getUser, isLockedStatus, listOrgAbsences, listPeriodsBetween, projectNames, visibleUsers } from './repo';
import { shiftVersion, type ShiftRow, type ShiftVersion } from './repo-v2';
import { exchange, isEmployed, judge, judgeSwap, sameTimes, shiftTexts, stillOffered, surroundings, tellPlan, type Change } from './replacement';
import { offOn } from './work-ahead';
import { ahead, settled, shiftTimes } from './roster';
import { settleSwaps } from './swap-end';
import { assertCanManage, leadsOf, sameTeam } from './team';
import { showsTeamRoster } from './team-roster';

/**
 * Two colleagues exchange shifts. One picks a shift of the other in the plan of the team and asks; when the other agrees,
 * whoever plans decides, or it holds at once where the company leaves that to the team and nothing speaks against it.
 */

interface SwapRow {
  id: string;
  user_id: string;
  other_id: string;
  give_shift: string;
  take_shift: string;
  give: ShiftVersion;
  take: ShiftVersion;
  status: 'open' | 'agreed' | 'done' | 'declined' | 'refused' | 'withdrawn';
}

/** Whether people of this company can exchange shifts: they may give theirs away and see those of the others. */
export const canSwap = async (db: DbClient, org: OrgRow, user: UserRow): Promise<boolean> => handoverOf(org) !== 'off' && (await usesRoster(db, org.id)) && (await showsTeamRoster(db, org, user));

/** How many days before and after the own shift the other one may be. */
const AROUND = 14;
/** How many can be asked at once for one shift. */
const MOST = 5;

const GONE = 'Dieser Tausch geht nicht mehr: Eine der Schichten hat sich geändert oder ist schon vergeben.';

const rowsOf = async (db: DbClient, orgId: string, ids: string[]) =>
  ids.length ? (await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and id = any($2::uuid[]) and user_id is not null and deleted_at is null and not removed`, [orgId, ids])).rows : [];
/** Both shifts as they are now, when the question about them still stands. */
function standing(org: OrgRow, w: SwapRow, rows: ShiftRow[]): { give: ShiftRow; take: ShiftRow } | null {
  const [give, take] = [w.give_shift, w.take_shift].map((id) => rows.find((x) => x.id === id));
  const good = (x: ShiftRow | undefined, offered: ShiftVersion): x is ShiftRow => !!x && settled(x) && ahead(x, org) && stillOffered({ offered }, x);
  return good(give, w.give) && good(take, w.take) ? { give, take } : null;
}

export interface SwapShift {
  date: string;
  start: string;
  end: string;
  location: EntryLocation;
  project: string | null;
}
/** `projects`: their names, by id. */
const shiftOf = (org: OrgRow, v: ShiftVersion, projects: Map<string, string>): SwapShift => ({ date: v.date, start: v.start, end: v.end, location: currentPlace(orgPlaces(org), v.location) ?? v.location, project: projects.get(v.projectId ?? '') ?? null });

export interface SwapOption extends SwapShift {
  id: string;
  name: string;
}

/** The own shift, if it can be exchanged. */
async function ownShift(db: DbClient, s: Session, id: string): Promise<ShiftRow> {
  const sh = (await rowsOf(db, s.org.id, [id])).find((x) => x.user_id === s.user.id);
  if (!sh) throw new ApiError(404, 'Diese Schicht wurde inzwischen geändert. Bitte lade die Seite neu.');
  if (!ahead(sh, s.org)) throw new ApiError(409, 'Die Schicht hat schon begonnen. Bitte melde dich direkt bei deiner Führungskraft.');
  if (!settled(sh)) throw new ApiError(409, 'Diese Schicht wurde inzwischen geändert. Bitte lade die Seite neu.');
  if ((await lockedMonths(db, s, s.user.id, sh.date, sh.date)).length) throw new ApiError(409, 'Der Monat ist schon abgeschlossen.');
  if (offOn(await listOrgAbsences(db, s.org.id, sh.date, sh.date, 'approved'), s.user.id, sh.date)) throw new ApiError(409, 'An diesem Tag bist du schon als abwesend eingetragen.');
  return sh;
}
/** The same hours at the same place and customer: there is nothing to exchange. */
const alike = (a: ShiftRow, b: ShiftRow) => a.date === b.date && a.start_time === b.start_time && a.end_time === b.end_time && a.break_minutes === b.break_minutes && a.location === b.location && a.project_id === b.project_id;
const near = (own: ShiftRow, x: ShiftRow) => x.date >= addDays(own.date, -AROUND) && x.date <= addDays(own.date, AROUND);
async function assertSwaps(db: DbClient, s: Session): Promise<void> {
  if (!(await canSwap(db, s.org, s.user))) throw new ApiError(403, 'Schichten tauschen ist in deinem Betrieb nicht eingeschaltet. Bitte sprich mit deiner Führungskraft.');
}

/**
 * Shifts of colleagues that could be taken for this one. Who cannot is simply not in it, without a word about it; the
 * rest times of the person who asks are looked at once they have chosen.
 */
export async function swapOptions(db: DbClient, s: Session, id: string): Promise<SwapOption[]> {
  await assertSwaps(db, s);
  const own = await ownShift(db, s, id);
  const today = toISODate(new Date(), s.org.time_zone);
  const [from, to] = [[today, addDays(own.date, -AROUND)].sort()[1], addDays(own.date, AROUND)];
  const team = await colleagues(db, s.org, s.user, own.date);
  if (!team.length) return [];
  const { rows } = await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and user_id = any($2::uuid[]) and date between $3 and $4 and deleted_at is null order by date, start_time`, [s.org.id, [s.user.id, ...team.map((u) => u.id)], from, to]);
  const absences = await listOrgAbsences(db, s.org.id, from, to, 'approved');
  const at = await surroundings(db, s.org, team, own, true);
  const [names, held] = [await listQualifications(db, s.org.id), await heldBy(db, s.org.id, [s.user.id])];
  const times = (x: ShiftRow) => shiftTimes(x, s.org.time_zone);
  const mine = rows.filter((x) => x.user_id === s.user.id && x.id !== own.id && !x.removed).map(times);
  const closed = await lockedMonths(db, s, s.user.id, from, to);
  const alone = new Map<string, boolean>();
  /** Whether this colleague can take the own shift without theirs. */
  const takes = (u: UserRow, x: ShiftRow): boolean => {
    const known = at.shifts.some((k) => k.id === x.id);
    if (known) return judge(s.org, u, own, { ...at, shifts: at.shifts.filter((k) => k.id !== x.id) }).fit !== 'no';
    if (!alone.has(u.id)) alone.set(u.id, judge(s.org, u, own, at).fit !== 'no');
    return alone.get(u.id)!;
  };
  const projects = await projectNames(db, s.org.id, rows.map((x) => x.project_id));
  return rows.flatMap((x) => {
    const u = team.find((k) => k.id === x.user_id);
    if (!u || alike(own, x) || closed.some((p) => x.date.startsWith(`${p.year}-${String(p.month).padStart(2, '0')}`)) || !settled(x) || !ahead(x, s.org) || !isEmployed(s.org, u, x.date) || !isEmployed(s.org, s.user, x.date)) return [];
    if (offOn(absences, u.id, x.date) || offOn(absences, s.user.id, x.date) || lacking(names, held, s.user.id, x.needs, x.date).length) return [];
    const t = times(x);
    if (mine.some((k) => k.startAt < t.endAt && k.endAt > t.startAt)) return [];
    return takes(u, x) ? [{ id: x.id, name: u.name, ...shiftOf(s.org, shiftVersion(x), projects) }] : [];
  });
}

const linesOf = (give: string, get: string, t: T) => `${t('Abgeben:')}\n${give}\n\n${t('Dafür bekommen:')}\n${get}`;
/** A shift as the other of the two reads about it; notes are for the person whose shift it is. */
const plain = (x: ShiftRow | ShiftVersion): ShiftVersion => ({ ...('user_id' in x ? shiftVersion(x) : x), note: null });
const dayOf = (x: { date: string }, t: Translate = de) => fmtDate(x.date, { weekday: true, year: false }, t);
/** Where the person sees the week of a shift. */
const weekLink = (x: { date: string }) => `${env.appUrl}/app/woche?d=${weekStart(x.date)}`;

/** Asks the colleague who has the other shift. Doing it twice changes nothing. */
export async function askSwap(db: DbClient, s: Session, actor: AuditActor, giveId: string, takeId: string): Promise<{ name: string; told: boolean }> {
  await assertSwaps(db, s);
  const found = (await rowsOf(db, s.org.id, [takeId]))[0];
  const other = found && (await colleagues(db, s.org, s.user, found.date)).find((u) => u.id === found.user_id);
  if (!other) throw new ApiError(409, GONE);
  await settleSwaps(db, s.org);
  const done = await inTx(db, async (c) => {
    await lockUsers(c, [s.user.id, other.id]);
    const give = await ownShift(c, s, giveId);
    const take = (await rowsOf(c, s.org.id, [takeId])).find((x) => x.user_id === other.id);
    if (!take || !settled(take) || !ahead(take, s.org)) throw new ApiError(409, GONE);
    if (alike(give, take) || !near(give, take)) throw new ApiError(409, 'Dieser Tausch geht nicht. Bitte wähle eine andere Schicht.');
    const before = (await c.query<SwapRow>(`select * from zt_shift_swaps where org_id = $1 and (give_shift = $2 or (give_shift = $3 and take_shift = $2))`, [s.org.id, give.id, take.id])).rows;
    const same = before.filter((w) => w.take_shift === take.id && stillOffered({ offered: w.give }, give) && stillOffered({ offered: w.take }, take));
    const turned = before.filter((w) => w.give_shift === take.id && stillOffered({ offered: w.give }, take) && stillOffered({ offered: w.take }, give));
    if (turned.some((w) => w.status === 'open')) throw new ApiError(409, 'Die Person hat dich schon um diesen Tausch gefragt. Antworte auf der Seite „Heute“.');
    if (turned.some((w) => w.status === 'agreed')) return null;
    if (same.some((w) => w.status === 'open' || w.status === 'agreed')) return null;
    if (same.some((w) => w.status === 'declined') || [...same, ...turned].some((w) => w.status === 'refused')) throw new ApiError(409, 'Dieser Tausch wurde schon abgelehnt.');
    const waiting = before.filter((w) => w.give_shift === give.id && (w.status === 'open' || w.status === 'agreed'));
    const theirShifts = await rowsOf(c, s.org.id, waiting.map((w) => w.take_shift));
    if (waiting.filter((w) => standing(s.org, w, [give, ...theirShifts])).length >= MOST) throw new ApiError(409, 'Du hast für diese Schicht schon mehrere Tauschanfragen offen. Warte die Antworten ab oder zieh eine zurück.');
    const { mine, theirs } = await looked(c, s, { give, take }, s.user, other);
    if (mine.fit === 'no') throw new ApiError(409, 'Diese Schicht passt nicht zu deinen anderen Zeiten: Du arbeitest da schon, oder Ruhezeit oder Höchstarbeitszeit wären verletzt.');
    if (theirs.fit === 'no') throw new ApiError(409, 'Dieser Tausch geht nicht. Bitte wähle eine andere Schicht.');
    await endVoid(c, s.org.id, give.id, take.id);
    const { rows } = await c.query<{ id: string }>(`insert into zt_shift_swaps (org_id, user_id, other_id, give_shift, take_shift, give, take) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [s.org.id, s.user.id, other.id, give.id, take.id, JSON.stringify(shiftVersion(give)), JSON.stringify(shiftVersion(take))]);
    await audit(c, actor, s.org.id, 'shift.swap_ask', 'shift', give.id, null, { userId: s.user.id, date: give.date, otherId: other.id, otherDate: take.date });
    return { id: rows[0].id, give, take };
  });
  if (!done) return { name: other.name, told: true };
  const shown = await shiftTexts(db, s.org.id, done.give, done.take);
  const sent = await mailPerson(s.org, other, 'shift_swap', (t) => ({
    subject: t('{name} möchte tauschen: {give} gegen {get}', { name: s.user.name, give: dayOf(done.take, t), get: dayOf(done.give, t) }),
    title: t('Schicht tauschen?'),
    text: [hello(other.name, t), t('{name} möchte mit dir eine Schicht tauschen.', { name: s.user.name }), linesOf(shown(done.take, t), shown(plain(done.give), t), t), t('Du entscheidest frei, ein Nein ist in Ordnung. Bis alles geklärt ist, bleibt jede Schicht, wo sie ist.'), t('Zusagen oder absagen: {link}', { link: `${env.appUrl}/app?tausch=${done.id}` })].join('\n\n'),
  }));
  return { name: other.name, told: sent.ok };
}

/** An entry about an earlier state of the two shifts makes room for a new one. */
const endVoid = (c: DbClient, orgId: string, give: string, take: string) => c.query(`update zt_shift_swaps set status = 'withdrawn', answered_at = now() where org_id = $1 and give_shift = $2 and take_shift = $3 and status in ('open','agreed')`, [orgId, give, take]);

/** Whether both may and can have the other's shift; call it while both are locked. */
async function looked(c: DbClient, s: Session, x: { give: ShiftRow; take: ShiftRow }, asker: UserRow, other: UserRow) {
  const mine = await judgeSwap(c, s.org, asker, x.take, x.give);
  const theirs = await judgeSwap(c, s.org, other, x.give, x.take);
  const dates = [x.give.date, x.take.date].sort();
  const absences = await listOrgAbsences(c, s.org.id, dates[0], dates[1], 'approved');
  // what somebody was not allowed to give away needs a look also when they would get something for it
  const kept = (await c.query<{ user_id: string; offered: ShiftVersion }>(`select user_id, offered from zt_shift_handovers where org_id = $1 and shift_id = any($2::uuid[]) and status = 'declined'`, [s.org.id, [x.give.id, x.take.id]])).rows;
  for (const [j, who, gives, gets] of [[mine, asker, x.give, x.take], [theirs, other, x.take, x.give]] as const) {
    const why: string[] = [];
    if (!isEmployed(s.org, who, gets.date)) why.push('ist da nicht mehr im Betrieb');
    // whoever is away gives nothing in return, their shift needs somebody else
    const off = offOn(absences, who.id, gives.date);
    if (off) why.push(`am ${dayOf(gives)} selbst abwesend (${ABSENCE_LABELS[off.type] ?? off.type})`);
    for (const k of [gives, gets]) if ((await lockedMonths(c, s, who.id, k.date, k.date)).length) why.push('der Monat ist schon abgeschlossen');
    if (why.length) Object.assign(j, { fit: 'no', byItself: false, reasons: [...new Set([...(j.fit === 'no' ? j.reasons : []), ...why])] });
    else if (j.fit !== 'no' && kept.some((w) => sameTimes(w.offered, shiftVersion(gives)))) Object.assign(j, { fit: 'ask', byItself: false, reasons: [...j.reasons, `wollte die Schicht am ${dayOf(gives)} schon abgeben, das wurde abgelehnt`] });
  }
  return { mine, theirs };
}

/** The entry and both of its shifts, locked; `x` is null when the question does not stand any more. */
async function locked(c: DbClient, s: Session, w: SwapRow) {
  await lockUsers(c, [w.user_id, w.other_id]);
  const now = (await c.query<SwapRow>(`select * from zt_shift_swaps where org_id = $1 and id = $2`, [s.org.id, w.id])).rows[0];
  if (!now) throw new ApiError(404, 'Tauschanfrage nicht gefunden.');
  return { now, x: standing(s.org, now, await rowsOf(c, s.org.id, [now.give_shift, now.take_shift])) };
}
const swapOf = async (db: DbClient, orgId: string, id: string) => (await db.query<SwapRow>(`select * from zt_shift_swaps where org_id = $1 and id = $2`, [orgId, id])).rows[0];
const setState = (c: DbClient, id: string, status: SwapRow['status'], by: string | null = null) => c.query(`update zt_shift_swaps set status = $2, decided_by = $3, answered_at = now() where id = $1`, [id, status, by]);

export type SwapState = 'open' | 'agreed' | 'done' | 'declined' | 'gone';

/** The colleague answers. With a yes it holds at once or goes to whoever plans. */
export async function answerSwap(db: DbClient, s: Session, actor: AuditActor, id: string, yes: boolean): Promise<{ state: SwapState }> {
  const found = await swapOf(db, s.org.id, id);
  if (!found || found.other_id !== s.user.id) throw new ApiError(404, 'Tauschanfrage nicht gefunden.');
  const asker = await getUser(db, s.org.id, found.user_id);
  if (!asker) throw new ApiError(404, 'Tauschanfrage nicht gefunden.');
  const still = sameTeam(asker, s.user) && (await canSwap(db, s.org, asker));
  const done = await inTx(db, async (c): Promise<{ state: SwapState; first: boolean; /** a yes that is none any more */ back?: boolean; changes?: Change[] }> => {
    const { now, x } = await locked(c, s, found);
    if (now.status === 'done' || (now.status === 'agreed' && yes)) return { state: now.status, first: false };
    // a yes can be taken back until it is decided
    if ((now.status !== 'open' && now.status !== 'agreed') || !x) return { state: now.status === 'declined' && !yes ? 'declined' : 'gone', first: false };
    const note = { userId: asker.id, date: x.give.date, otherId: s.user.id, otherDate: x.take.date };
    if (!yes) {
      await setState(c, id, 'declined');
      await audit(c, actor, s.org.id, 'shift.swap_decline', 'shift', x.give.id, null, note);
      return { state: 'declined', first: true, back: now.status === 'agreed' };
    }
    const { mine, theirs } = await looked(c, s, x, asker, s.user);
    if (!still || mine.fit === 'no' || theirs.fit === 'no') {
      await setState(c, id, 'withdrawn');
      return { state: 'gone', first: true };
    }
    if (handoverOf(s.org) === 'team' && mine.byItself && theirs.byItself) {
      await setState(c, id, 'done');
      return { state: 'done', first: true, changes: await exchange(c, s, actor, x.give, x.take, asker, s.user) };
    }
    await setState(c, id, 'agreed');
    await audit(c, actor, s.org.id, 'shift.swap_agree', 'shift', x.give.id, null, note);
    return { state: 'agreed', first: true };
  });
  if (!done.first) return { state: done.state };
  if (done.back) await tellOver(db, s, asker, s.user, found);
  for (const x of done.changes ?? []) await tellPlan(db, s, x.sh, x);
  const shown = await shiftTexts(db, s.org.id, found.give, found.take);
  const both = `${asker.name} gibt ab:\n${shown(found.give)}\n\n${s.user.name} gibt dafür ab:\n${shown(found.take)}`;
  // neither of the two decides, also when one of them stands in for whoever plans
  const leads = done.state === 'agreed' || done.state === 'done' ? await leadsOf(db, asker, [asker.id, s.user.id]) : [];
  if (done.state === 'agreed') for (const m of leads) await mailTo(s.org, m.email, `Schichttausch: ${asker.name} und ${s.user.name}, ${dayOf(found.give)} und ${dayOf(found.take)}`, 'Schichttausch freigeben?', `${asker.name} und ${s.user.name} möchten Schichten tauschen und sind sich einig.\n\n${both}\n\nBis du entscheidest, bleibt jede Schicht, wo sie ist.\n\nFreigeben oder ablehnen: ${env.appUrl}/admin`, 'shift_swap_decide');
  if (done.state === 'done') for (const m of leads) await mailTo(s.org, m.email, `Getauscht: ${asker.name} und ${s.user.name}, ${dayOf(found.give)} und ${dayOf(found.take)}`, 'Zwei Schichten sind getauscht', `${asker.name} und ${s.user.name} haben Schichten getauscht. Der Dienstplan ist angepasst, du musst nichts tun.\n\n${both}\n\nZum Dienstplan: ${env.appUrl}/admin/dienstplan?w=${weekStart(found.give.date)}`, 'shift_swap_done');
  if (asker.active && asker.email && done.state !== 'done')
    await mailPerson(s.org, asker, 'shift_swap_answer', (t) => {
      const name = s.user.name;
      const [title, what] = {
        agreed: [t('{name} tauscht mit dir', { name }), t('{name} ist einverstanden. Jetzt entscheidet noch eure Führungskraft, du bekommst dann eine E-Mail. Bis dahin bleibt jede Schicht, wo sie ist.', { name })],
        declined: [t('Der Tausch klappt nicht'), t('{name} kann leider nicht tauschen. Deine Schicht bleibt bei dir.', { name })],
        gone: [t('Der Tausch klappt nicht'), t('Der Tausch geht sich inzwischen nicht mehr aus. Deine Schicht bleibt bei dir.')],
      }[done.state as 'agreed' | 'declined' | 'gone'];
      return { subject: `${title}: ${dayOf(found.give, t)}`, title, text: [hello(asker.name, t), what, linesOf(shown(found.give, t), shown(plain(found.take), t), t), weekLink(found.give)].join('\n\n') };
    });
  return { state: done.state };
}

/** Whoever was asked to decide does not have to any more. */
async function tellOver(db: DbClient, s: Session, asker: UserRow, other: UserRow, w: SwapRow): Promise<void> {
  const shown = await shiftTexts(db, s.org.id, w.give, w.take);
  const text = `${s.user.name} möchte doch nicht tauschen. Du musst nichts tun, jede Schicht bleibt, wo sie ist:\n\n${asker.name}:\n${shown(w.give)}\n\n${other.name}:\n${shown(w.take)}`;
  for (const m of await leadsOf(db, asker, [asker.id, other.id])) await mailTo(s.org, m.email, `Kein Schichttausch: ${asker.name} und ${other.name}, ${dayOf(w.give)} und ${dayOf(w.take)}`, 'Aus dem Tausch wird nichts', text, 'shift_swap_decide');
}

/** Either of the two does not want it any more; the one who was asked can only take back a yes. */
export async function withdrawSwap(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<{ ended: boolean }> {
  const found = await swapOf(db, s.org.id, id);
  if (!found || ![found.user_id, found.other_id].includes(s.user.id)) throw new ApiError(404, 'Tauschanfrage nicht gefunden.');
  const was = await inTx(db, async (c) => {
    const { now } = await locked(c, s, found);
    if (now.status === 'done') throw new ApiError(409, 'Die Schichten sind schon getauscht. Bitte sprich mit deiner Führungskraft.');
    if (now.status !== 'agreed' && !(now.status === 'open' && now.user_id === s.user.id)) return null;
    await setState(c, id, 'withdrawn');
    await audit(c, actor, s.org.id, 'shift.swap_withdraw', 'shift', now.give_shift, null, { userId: now.user_id, date: now.give.date, otherId: now.other_id, otherDate: now.take.date });
    return now.status;
  });
  const other = was === 'agreed' ? await getUser(db, s.org.id, found.user_id === s.user.id ? found.other_id : found.user_id) : null;
  if (other) await tellOver(db, s, ...((found.user_id === s.user.id ? [s.user, other] : [other, s.user]) as [UserRow, UserRow]), found);
  if (other?.active && other.email) {
    const own = found.user_id === other.id ? found.give : found.take;
    const shown = await shiftTexts(db, s.org.id, own);
    await mailPerson(s.org, other, 'shift_swap_answer', (t) => ({
      subject: t('{name} tauscht doch nicht: {give} und {get}', { name: s.user.name, give: dayOf(found.give, t), get: dayOf(found.take, t) }),
      title: t('Aus dem Tausch wird nichts'),
      text: [hello(other.name, t), t('{name} möchte doch nicht tauschen. Deine Schicht bleibt bei dir:', { name: s.user.name }), shown(own, t), weekLink(own)].join('\n\n'),
    }));
  }
  return { ended: !!was };
}

/** Whoever plans says yes or no to what the two have agreed on. */
export async function decideSwap(db: DbClient, s: Session, actor: AuditActor, id: string, yes: boolean): Promise<{ names: string[]; notSent: string[] }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const found = await swapOf(db, s.org.id, id);
  if (!found) throw new ApiError(404, 'Tauschanfrage nicht gefunden.');
  const [asker, other] = [await assertCanManage(db, s, found.user_id), await assertCanManage(db, s, found.other_id)];
  if ([asker.id, other.id].includes(s.user.id)) throw new ApiError(409, 'Über einen Tausch mit dir selbst entscheidet jemand anderer.');
  const names = [asker.name, other.name];
  await settleSwaps(db, s.org);
  const changes = await inTx(db, async (c) => {
    const { now, x } = await locked(c, s, found);
    if (now.status !== 'agreed' || !x) throw new ApiError(409, 'Der Tausch ist nicht mehr offen. Bitte schau auf den neuen Stand.');
    if (!yes) {
      await setState(c, id, 'refused', s.user.id);
      await audit(c, actor, s.org.id, 'shift.swap_refuse', 'shift', x.give.id, null, { userId: asker.id, date: x.give.date, otherId: other.id, otherDate: x.take.date });
      return null;
    }
    const { mine, theirs } = await looked(c, s, x, asker, other);
    for (const [u, j] of [[asker, mine], [other, theirs]] as const) if (j.fit === 'no') throw new ApiError(409, `Der Tausch geht nicht mehr, ${u.name} kann die Schicht nicht übernehmen${j.reasons.length ? `: ${j.reasons.join('; ')}` : '.'}`);
    await setState(c, id, 'done', s.user.id);
    return exchange(c, s, actor, x.give, x.take, asker, other);
  });
  const notSent = new Set<string>();
  for (const x of changes ?? []) for (const n of Object.values(await tellPlan(db, s, x.sh, x)).flat()) notSent.add(n);
  const shown = await shiftTexts(db, s.org.id, found.give, found.take);
  if (!changes)
    for (const [u, own] of [[asker, found.give], [other, found.take]] as const) {
      const sent = await mailPerson(s.org, u, 'shift_swap_answer', (t) => ({
        subject: t('Kein Tausch: {day}', { day: dayOf(own, t) }),
        title: t('Der Tausch ist nicht möglich'),
        text: [hello(u.name, t), t('der Tausch zwischen {a} und {b} ist leider nicht möglich. Deine Schicht bleibt bei dir:', { a: asker.name, b: other.name }), shown(own, t), `${t('Wenn du Fragen dazu hast, melde dich bitte direkt bei {name}.', { name: s.user.name })}\n${weekLink(own)}`].join('\n\n'),
      }));
      if (!sent.ok) notSent.add(u.name);
    }
  return { names, notSent: [...notSent] };
}

export interface SwapLine {
  id: string;
  name: string;
  /** What they would get for it. */
  get: SwapShift;
  /** open: the colleague has not answered; agreed: whoever plans has not. */
  state: 'open' | 'agreed';
}

/** For each of these own shifts what is being exchanged for it; what is not in it cannot be exchanged. */
export async function swapsOn(db: DbClient, org: OrgRow, user: UserRow, shifts: ShiftRow[]): Promise<Record<string, SwapLine[]>> {
  const soon = shifts.filter((x) => ahead(x, org));
  if (!soon.length || !(await canSwap(db, org, user))) return {};
  const dates = soon.map((x) => x.date).sort();
  const closed = (await listPeriodsBetween(db, org.id, user.id, dates[0], dates.at(-1)!)).filter((p) => isLockedStatus(p.status));
  const mine = soon.filter((x) => !closed.some((p) => x.date.startsWith(`${p.year}-${String(p.month).padStart(2, '0')}`)));
  if (!mine.length) return {};
  const ids = mine.map((x) => x.id);
  const asked = (await db.query<SwapRow & { name: string }>(`select w.*, u.name from zt_shift_swaps w join zt_users u on u.id = case when w.user_id = $2 then w.other_id else w.user_id end where w.org_id = $1 and ((w.user_id = $2 and w.give_shift = any($3::uuid[]) and w.status in ('open','agreed')) or (w.other_id = $2 and w.take_shift = any($3::uuid[]) and w.status = 'agreed')) order by w.created_at`, [org.id, user.id, ids])).rows;
  const rows = await rowsOf(db, org.id, [...ids, ...asked.flatMap((w) => [w.give_shift, w.take_shift])]);
  const absences = await listOrgAbsences(db, org.id, dates[0], dates.at(-1)!, 'approved');
  const projects = await projectNames(db, org.id, asked.flatMap((w) => [w.give.projectId, w.take.projectId]));
  const out: Record<string, SwapLine[]> = {};
  for (const x of rows.filter((k) => ids.includes(k.id) && k.user_id === user.id && settled(k) && !offOn(absences, user.id, k.date)))
    out[x.id] = asked
      .filter((w) => (w.user_id === user.id ? w.give_shift : w.take_shift) === x.id && standing(org, w, rows))
      .map((w) => ({ id: w.id, name: w.name, get: shiftOf(org, w.user_id === user.id ? w.take : w.give, projects), state: w.status as 'open' | 'agreed' }));
  return out;
}

export interface SwapQuestion {
  id: string;
  name: string;
  give: SwapShift;
  get: SwapShift;
  state: SwapState;
}

/** What colleagues have asked this person; `opened` is the one from the mail and is shown even when it is settled by now. */
export async function swapQuestions(db: DbClient, s: Session, opened?: string): Promise<SwapQuestion[]> {
  const { rows } = await db.query<SwapRow & { name: string }>(`select w.*, u.name from zt_shift_swaps w join zt_users u on u.id = w.user_id where w.org_id = $1 and w.other_id = $2 and (w.status = 'open' or w.id::text = $3) order by w.take->>'date', w.created_at`, [s.org.id, s.user.id, opened ?? '']);
  const shifts = await rowsOf(db, s.org.id, rows.flatMap((w) => [w.give_shift, w.take_shift]));
  const projects = await projectNames(db, s.org.id, rows.flatMap((w) => [w.give.projectId, w.take.projectId]));
  return rows.flatMap((w) => {
    const state: SwapState = w.status === 'done' || w.status === 'declined' ? w.status : (w.status === 'open' || w.status === 'agreed') && standing(s.org, w, shifts) ? w.status : 'gone';
    return state === 'open' || w.id === opened ? [{ id: w.id, name: w.name, give: shiftOf(s.org, w.take, projects), get: shiftOf(s.org, w.give, projects), state }] : [];
  });
}

export interface SwapWish {
  id: string;
  own: boolean;
  /** Who gives what to the other, and what is good to know before they get the other's. */
  sides: Array<SwapShift & { person: string; hints: string[] }>;
}

/** What people of the own team have agreed on and wait for, for the team page. */
export async function swapWishes(db: DbClient, s: Session): Promise<SwapWish[]> {
  const people = await visibleUsers(db, s.user);
  const { rows } = await db.query<SwapRow>(`select * from zt_shift_swaps where org_id = $1 and status = 'agreed' and user_id = any($2::uuid[]) and other_id = any($2::uuid[]) order by least(give->>'date', take->>'date'), created_at`, [s.org.id, people.map((u) => u.id)]);
  const shifts = await rowsOf(db, s.org.id, rows.flatMap((w) => [w.give_shift, w.take_shift]));
  const projects = await projectNames(db, s.org.id, rows.flatMap((w) => [w.give.projectId, w.take.projectId]));
  const out = await Promise.all(
    rows.map(async (w): Promise<SwapWish | null> => {
      const x = standing(s.org, w, shifts);
      if (!x) return null;
      const [asker, other] = [w.user_id, w.other_id].map((id) => people.find((u) => u.id === id)!);
      const { mine, theirs } = await looked(db, s, x, asker, other);
      return { id: w.id, own: [asker.id, other.id].includes(s.user.id), sides: [{ person: asker.name, hints: mine.reasons, ...shiftOf(s.org, w.give, projects) }, { person: other.name, hints: theirs.reasons, ...shiftOf(s.org, w.take, projects) }] };
    }),
  );
  return out.filter((w): w is SwapWish => !!w);
}
