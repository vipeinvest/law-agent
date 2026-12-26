import 'server-only';
import type { DbClient } from '@/db/client';
import { weekStart } from '@/domain/time';
import { env } from './env';
import { fmtDate } from './format';
import { handoverOf } from './handover-mode';
import { hello, mailPerson } from './mail-person';
import type { OrgRow, UserRow } from './org';
import { shiftVersion, type ShiftRow, type ShiftVersion } from './repo-v2';
import { ahead, knownVersion, sameVersion, settled } from './roster';
import { sameTeam } from './team';
import { teamRosterOf } from './team-roster';

interface OpenSwap {
  id: string;
  user_id: string;
  other_id: string;
  give_shift: string;
  take_shift: string;
  give: ShiftVersion;
  take: ShiftVersion;
}

/**
 * Ends what two people cannot exchange any more: a shift has changed or begun, they are no longer in one team, or the
 * company does not want it. Runs after each such change, never within its transaction, as the entries belong to people
 * who are not locked there; until then an entry that does not fit is good for nothing anyway. Whoever has been told that
 * the two are agreed hears that nothing comes of it.
 */
export const settleSwaps = (db: DbClient, org: OrgRow): Promise<void> =>
  // the change it follows holds all the same, and the nightly clean-up looks again
  settle(db, org).catch((e) => console.warn('[swaps] ending failed', org.id, e instanceof Error ? e.message : e));

async function settle(db: DbClient, org: OrgRow): Promise<void> {
  const { rows } = await db.query<OpenSwap>(`select * from zt_shift_swaps where org_id = $1 and status in ('open','agreed')`, [org.id]);
  if (!rows.length) return;
  const people = (await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) and deleted_at is null`, [org.id, rows.flatMap((w) => [w.user_id, w.other_id])])).rows;
  const shifts = (await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and id = any($2::uuid[]) and deleted_at is null and user_id is not null`, [org.id, rows.flatMap((w) => [w.give_shift, w.take_shift])])).rows;
  const off = handoverOf(org) === 'off' || teamRosterOf(org) === 'off';
  const person = (id: string) => people.find((u) => u.id === id);
  // a change that is not published yet can still be taken back, so what counts is the time people know
  const begun = (id: string) =>
    shifts.some((x) => {
      const k = x.id === id && knownVersion(x);
      return k && !ahead({ ...x, removed: false, date: k.date, start_time: k.start, end_time: k.end }, org);
    });
  const other = (id: string, was: ShiftVersion) => {
    const x = shifts.find((k) => k.id === id);
    return !x || (settled(x) && !sameVersion(was, shiftVersion(x)));
  };
  const over = rows.filter((w) => {
    const [a, b] = [person(w.user_id), person(w.other_id)];
    return off || !a || !b || !sameTeam(a, b) || begun(w.give_shift) || begun(w.take_shift) || other(w.give_shift, w.give) || other(w.take_shift, w.take);
  });
  if (!over.length) return;
  const end = async (status: 'open' | 'agreed') =>
    (await db.query<{ id: string }>(`with x as (select id from zt_shift_swaps where id = any($1::uuid[]) and status = $2 order by id for update) update zt_shift_swaps w set status = 'withdrawn', answered_at = now() from x where w.id = x.id returning w.id`, [over.map((w) => w.id), status])).rows.map((r) => r.id);
  await end('open');
  const agreed = await end('agreed');
  for (const w of over.filter((k) => agreed.includes(k.id))) {
    const [a, b] = [person(w.user_id), person(w.other_id)];
    const late = begun(w.give_shift) || begun(w.take_shift);
    for (const [u, name, own] of [[a, b?.name, w.give], [b, a?.name, w.take]] as const) {
      if (!u?.active || !u.email) continue;
      await mailPerson(org, u, 'shift_swap_answer', (t) => {
        const day = fmtDate(own.date, { weekday: true, year: false }, t);
        const swap = `${name ? `${name}, ` : ''}${day} ${own.start}–${own.end}`;
        return {
          subject: t('Kein Tausch: {day}', { day }),
          title: t('Aus dem Tausch wird nichts'),
          text: [hello(u.name, t), late ? t('der Tausch ({swap}) wurde nicht rechtzeitig freigegeben und findet nicht statt.', { swap }) : t('der Tausch ({swap}) geht nicht mehr, weil sich inzwischen etwas geändert hat.', { swap }), t('Welche Schichten du hast, siehst du hier: {link}', { link: `${env.appUrl}/app/woche?d=${weekStart(own.date)}` })].join('\n\n'),
        };
      });
    }
  }
}
