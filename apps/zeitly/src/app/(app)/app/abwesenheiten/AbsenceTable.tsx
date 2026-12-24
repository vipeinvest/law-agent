import { Badge } from '@/components/ui';
import { ABSENCE_LABELS, fmtDate, fmtRange } from '@/lib/format';
import { AbsenceRowActions, AskRemoval } from './AbsenceForm';

/** Requests can be withdrawn; `removal` says for each approved absence whether it can be taken out, has to be asked for, or was asked for already. */
export function AbsenceTable({ rows, removal }: { rows: Array<{ id: string; date_from: string; date_to: string; type: string; half_day: boolean; status: string; note: string | null }>; removal: Record<string, 'direct' | 'ask' | 'asked'> }) {
  if (rows.length === 0) return <p className="text-sm text-muted">Keine Einträge.</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
          <div>
            <div className="font-medium">
              {ABSENCE_LABELS[r.type]}
              {r.half_day ? ' (halber Tag)' : ''}
            </div>
            <div className="text-xs text-muted">
              {r.date_from === r.date_to ? fmtDate(r.date_from, { weekday: true }) : `${fmtDate(r.date_from, { weekday: true })} – ${fmtDate(r.date_to, { weekday: true })}`}
              {r.note && ` · ${r.note}`}
            </div>
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <Badge tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}>{r.status === 'approved' ? 'Genehmigt' : r.status === 'rejected' ? 'Abgelehnt' : 'Beantragt'}</Badge>
            {removal[r.id] === 'asked' && <Badge tone="amber">Storno beantragt</Badge>}
            {removal[r.id] === 'ask' && <AskRemoval id={r.id} title={`${ABSENCE_LABELS[r.type]} ${fmtRange(r.date_from, r.date_to)}`} />}
            {(r.status === 'requested' || removal[r.id] === 'direct') && <AbsenceRowActions id={r.id} requested={r.status === 'requested'} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
