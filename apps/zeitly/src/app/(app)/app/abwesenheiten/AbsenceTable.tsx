import { Badge } from '@/components/ui';
import { ABSENCE_LABELS, fmtDate } from '@/lib/format';
import { AbsenceRowActions } from './AbsenceForm';

/** Requests can be withdrawn; `canRemove` also offers to take out what was approved. */
export function AbsenceTable({ rows, canRemove }: { rows: Array<{ id: string; date_from: string; date_to: string; type: string; half_day: boolean; status: string; note: string | null }>; canRemove?: boolean }) {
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
            {(r.status === 'requested' || (canRemove && r.status === 'approved')) && <AbsenceRowActions id={r.id} requested={r.status === 'requested'} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
