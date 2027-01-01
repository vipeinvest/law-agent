import 'server-only';
import type { DbClient } from '@/db/client';
import type { AbsenceType } from '@/domain/types';
import type { AbsencePayload } from './absences';
import type { EntryPayload } from './entries';
import { ABSENCE_LABELS, isHealth, mailAbsence, fmtDate, fmtRange, partOfDay, placeText, TYPE_LABELS } from './format';
import type { CorrectionView } from '@/components/CorrectionList';
import { breakKey, type BreakTimes } from '@/domain/breaks';
import { formatMinutes, toISODate } from '@/domain/time';
import { de, type Translate } from '@/i18n/core';
import type { ProjectRow } from './repo';

/** A booking as somebody enters it: what a request holds, and what the booking was when it was asked for. */
export type EntryShape = Required<Pick<EntryPayload, 'date' | 'breakMinutes' | 'type' | 'location'>> & { breaks?: BreakTimes[] | null; start: string | null; end: string | null; durationMinutes: number | null; projectId: string | null; note: string | null };
/** What somebody may ask for; an entry that is to go can be of any kind. */
export type AbsenceChange = Omit<AbsencePayload, 'note'> & { note: string | null };
export type AbsenceShape = Omit<AbsenceChange, 'type'> & { type: AbsenceType };
type Projects = Array<Pick<ProjectRow, 'id' | 'code'>>;

interface Common {
  id: string;
  user_id: string;
  requested_by: string | null;
  target_id: string | null;
  date_from: string;
  date_to: string;
  reason: string;
  status: 'open' | 'applied' | 'rejected' | 'withdrawn';
  decided_at: string | null;
  decision_note: string | null;
  after_close: boolean;
  created_at: string;
  user_name: string;
  requester_name: string | null;
  decider_name: string | null;
}
export type CorrectionRow = Common &
  (
    | { action: 'entry_create'; before: null; change: EntryShape }
    | { action: 'entry_update'; before: EntryShape; change: EntryShape }
    | { action: 'entry_delete'; before: EntryShape; change: null }
    | { action: 'absence_create'; before: null; change: AbsenceChange }
    | { action: 'absence_delete'; before: AbsenceShape; change: null }
  );

const SELECT = `select c.id, c.user_id, c.requested_by, c.action, c.target_id, c.before, c.change, c.date_from, c.date_to, c.reason, c.status, c.decided_at, c.decision_note, c.after_close, c.created_at,
       u.name as user_name, r.name as requester_name, d.name as decider_name
  from zt_corrections c join zt_users u on u.id = c.user_id left join zt_users r on r.id = c.requested_by left join zt_users d on d.id = c.decided_by`;

type Range = { from: string; to: string };
const rangeOf = (x: EntryShape | AbsenceShape): Range => ('date' in x ? { from: x.date, to: x.date } : { from: x.dateFrom, to: x.dateTo });
/** The days a request is about. A booking moved to another day touches those two, not the days between them. */
export const rangesOf = (c: Pick<CorrectionRow, 'before' | 'change'>): Range[] => [c.before, c.change].filter((x) => x !== null).map(rangeOf);
export const touches = (c: Pick<CorrectionRow, 'before' | 'change'>, from: string, to: string): boolean => rangesOf(c).some((r) => r.from <= to && r.to >= from);

/** Requests of these people, newest first; only those that touch the days when given. */
export async function listCorrections(db: DbClient, orgId: string, userIds: string[], opts: { from?: string; to?: string; status?: CorrectionRow['status'] } = {}): Promise<CorrectionRow[]> {
  const { rows } = await db.query<CorrectionRow>(
    `${SELECT} where c.org_id = $1 and c.user_id = any($2::uuid[]) and c.date_from <= $3 and c.date_to >= $4 and ($5::text is null or c.status = $5) order by c.created_at desc`,
    [orgId, userIds, opts.to ?? '9999-12-31', opts.from ?? '0001-01-01', opts.status ?? null],
  );
  return rows.filter((c) => touches(c, opts.from ?? '0001-01-01', opts.to ?? '9999-12-31'));
}

export async function getCorrection(db: DbClient, orgId: string, id: string): Promise<CorrectionRow | null> {
  const { rows } = await db.query<CorrectionRow>(`${SELECT} where c.org_id = $1 and c.id = $2`, [orgId, id]);
  return rows[0] ?? null;
}

const times = (e: EntryShape) => (e.start ? `${e.start} – ${e.end ?? '…'}` : `${formatMinutes(e.durationMinutes ?? 0)} h`);
/** "12:00–12:30" where the times are known, otherwise "30 min". */
const pause = (e: EntryShape, t: Translate) => breakKey(e.breaks) || (e.breakMinutes ? t('{n} min', { n: e.breakMinutes }) : '');
const absence = (a: AbsenceShape, t: Translate, mail: boolean) => `${mail ? mailAbsence(a.type, t) : t(ABSENCE_LABELS[a.type])} ${fmtRange(a.dateFrom, a.dateTo)}${partOfDay(a, t)}`;

/** What is asked for, in one line. Notes are only mentioned: the text goes into mails and the time record. A mail does not say that somebody is sick. */
export function correctionText(c: Pick<CorrectionRow, 'action' | 'before' | 'change'>, projects: Projects = [], t: Translate = de, mail = false): string {
  const project = (id: string | null) => (id ? (projects.find((p) => p.id === id)?.code ?? t('anderes Projekt')) : t('ohne Projekt'));
  const instead = (now: string, before: string) => t('{now} statt {before}', { now, before });
  const x = c as CorrectionRow;
  switch (x.action) {
    case 'entry_create': {
      const e = x.change;
      return `${t('Neue Buchung {date}', { date: fmtDate(e.date) })}: ${[times(e), pause(e, t) && t('Pause {time}', { time: pause(e, t) }), e.type === 'work' ? '' : t(TYPE_LABELS[e.type]), placeText(e.location, t), e.projectId ? project(e.projectId) : ''].filter(Boolean).join(', ')}`;
    }
    case 'entry_update': {
      const [a, b] = [x.before, x.change];
      const parts = [
        a.date !== b.date && t('am {date}', { date: fmtDate(b.date) }),
        times(a) !== times(b) && instead(times(b), times(a)),
        pause(a, t) !== pause(b, t) && t('Pause {time}', { time: instead(pause(b, t) || t('keine'), pause(a, t) || t('keine')) }),
        a.type !== b.type && instead(t(TYPE_LABELS[b.type]), t(TYPE_LABELS[a.type])),
        a.location !== b.location && instead(placeText(b.location, t), placeText(a.location, t)),
        a.projectId !== b.projectId && instead(project(b.projectId), project(a.projectId)),
        a.note !== b.note && t('andere Notiz'),
      ].filter(Boolean);
      return `${t('Buchung {date}', { date: fmtDate(a.date) })}${times(a) === times(b) ? ` (${times(a)})` : ''}: ${parts.join(', ')}`;
    }
    case 'entry_delete':
      return t('Buchung {date} ({time}) löschen', { date: fmtDate(x.before.date), time: times(x.before) });
    case 'absence_create':
      return t('{absence} eintragen', { absence: absence(x.change, t, mail) });
    case 'absence_delete':
      return t('{absence} entfernen', { absence: absence(x.before, t, mail) });
  }
}

/** The text of a note the change brings, for whoever decides: it is part of the time record afterwards. */
export function correctionNote(c: Pick<CorrectionRow, 'before' | 'change'>): string | null {
  const [a, b] = [c.before?.note ?? null, c.change?.note ?? null];
  if (!c.change || a === b) return null;
  return b ? `Notiz: „${b}“${a ? ` statt „${a}“` : ''}` : `Notiz „${a}“ entfällt`;
}

/** The same for a mail. */
export const correctionMail = (c: CorrectionRow, t: Translate = de): string => correctionText(c, [], t, true);
/** Whether the reason somebody gives may say something about health, so that it stays in the app. */
export const isPrivate = (c: CorrectionRow): boolean => [c.before, c.change].some((x) => !!x && 'type' in x && isHealth(x.type));

/** The request as the pages show it, to the person who looks at it. */
export function correctionView(c: CorrectionRow, viewerId: string, timeZone: string, projects: Projects = [], t: Translate = de): CorrectionView {
  return {
    id: c.id,
    days: rangesOf(c),
    targetId: c.target_id,
    text: correctionText(c, projects, t),
    reason: c.reason,
    status: c.status,
    answer: c.decision_note,
    asked: c.requested_by === viewerId ? t('am {date}', { date: fmtDate(toISODate(c.created_at, timeZone)) }) : t('von {name} am {date}', { name: c.requester_name ?? t('unbekannt'), date: fmtDate(toISODate(c.created_at, timeZone)) }),
    mine: c.requested_by === viewerId || c.user_id === viewerId,
  };
}

/** A change made on request, as it is stored with the approval and printed in the time record. */
export interface AppliedCorrection {
  what: string;
  requestedBy: string | null;
  requestedAt: string;
}

export async function appliedCorrections(db: DbClient, orgId: string, userId: string, from: string, to: string, projects: Projects): Promise<AppliedCorrection[]> {
  const rows = await listCorrections(db, orgId, [userId], { from, to, status: 'applied' });
  return rows.filter((c) => c.after_close).reverse().map((c) => ({ what: correctionText(c, projects), requestedBy: c.requester_name, requestedAt: c.created_at }));
}
