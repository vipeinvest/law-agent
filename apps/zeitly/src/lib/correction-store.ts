import 'server-only';
import type { DbClient } from '@/db/client';
import type { AbsencePayload } from './absences';
import type { EntryPayload } from './entries';
import { ABSENCE_LABELS, fmtDate, fmtRange, LOCATION_LABELS, TYPE_LABELS } from './format';
import type { CorrectionView } from '@/components/CorrectionList';
import { breakKey, type BreakTimes } from '@/domain/breaks';
import { formatMinutes, toISODate } from '@/domain/time';
import type { ProjectRow } from './repo';

/** A booking as somebody enters it: what a request holds, and what the booking was when it was asked for. */
export type EntryShape = Required<Pick<EntryPayload, 'date' | 'breakMinutes' | 'type' | 'location'>> & { breaks?: BreakTimes[] | null; start: string | null; end: string | null; durationMinutes: number | null; projectId: string | null; note: string | null };
export type AbsenceShape = Omit<AbsencePayload, 'note'> & { note: string | null };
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
    | { action: 'absence_create'; before: null; change: AbsenceShape }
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
const pause = (e: EntryShape) => breakKey(e.breaks) || (e.breakMinutes ? `${e.breakMinutes} min` : '');
const absence = (a: AbsenceShape) => `${ABSENCE_LABELS[a.type]} ${fmtRange(a.dateFrom, a.dateTo)}${a.halfDay ? ' (halber Tag)' : ''}`;

/** What is asked for, in one line. Notes are only mentioned: the text goes into mails and the time record. */
export function correctionText(c: Pick<CorrectionRow, 'action' | 'before' | 'change'>, projects: Projects = []): string {
  const project = (id: string | null) => (id ? (projects.find((p) => p.id === id)?.code ?? 'anderes Projekt') : 'ohne Projekt');
  const x = c as CorrectionRow;
  switch (x.action) {
    case 'entry_create': {
      const e = x.change;
      return `Neue Buchung ${fmtDate(e.date)}: ${[times(e), pause(e) && `Pause ${pause(e)}`, e.type === 'work' ? '' : TYPE_LABELS[e.type], LOCATION_LABELS[e.location], e.projectId ? project(e.projectId) : ''].filter(Boolean).join(', ')}`;
    }
    case 'entry_update': {
      const [a, b] = [x.before, x.change];
      const parts = [
        a.date !== b.date && `am ${fmtDate(b.date)}`,
        times(a) !== times(b) && `${times(b)} statt ${times(a)}`,
        pause(a) !== pause(b) && `Pause ${pause(b) || 'keine'} statt ${pause(a) || 'keine'}`,
        a.type !== b.type && `${TYPE_LABELS[b.type]} statt ${TYPE_LABELS[a.type]}`,
        a.location !== b.location && `${LOCATION_LABELS[b.location]} statt ${LOCATION_LABELS[a.location]}`,
        a.projectId !== b.projectId && `${project(b.projectId)} statt ${project(a.projectId)}`,
        a.note !== b.note && 'andere Notiz',
      ].filter(Boolean);
      return `Buchung ${fmtDate(a.date)}${times(a) === times(b) ? ` (${times(a)})` : ''}: ${parts.join(', ')}`;
    }
    case 'entry_delete':
      return `Buchung ${fmtDate(x.before.date)} (${times(x.before)}) löschen`;
    case 'absence_create':
      return `${absence(x.change)} eintragen`;
    case 'absence_delete':
      return `${absence(x.before)} entfernen`;
  }
}

/** The text of a note the change brings, for whoever decides: it is part of the time record afterwards. */
export function correctionNote(c: Pick<CorrectionRow, 'before' | 'change'>): string | null {
  const [a, b] = [c.before?.note ?? null, c.change?.note ?? null];
  if (!c.change || a === b) return null;
  return b ? `Notiz: „${b}“${a ? ` statt „${a}“` : ''}` : `Notiz „${a}“ entfällt`;
}

/** The request as the pages show it, to the person who looks at it. */
export function correctionView(c: CorrectionRow, viewerId: string, timeZone: string, projects: Projects = []): CorrectionView {
  return {
    id: c.id,
    days: rangesOf(c),
    targetId: c.target_id,
    text: correctionText(c, projects),
    reason: c.reason,
    status: c.status,
    answer: c.decision_note,
    asked: `${c.requested_by === viewerId ? '' : `von ${c.requester_name ?? 'unbekannt'} `}am ${fmtDate(toISODate(c.created_at, timeZone))}`,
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
