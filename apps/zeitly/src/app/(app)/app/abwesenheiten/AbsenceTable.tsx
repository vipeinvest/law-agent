'use client';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui';
import { useT } from '@/i18n/client';
import { isoWeekday } from '@/domain/time';
import { ABSENCE_LABELS, fmtDate, fmtDays, fmtRange, partOfDay, WEEKDAYS_SHORT } from '@/lib/format';
import { AbsenceRowActions, AskRemoval } from './AbsenceForm';

interface Row { id: string; series?: string | null; date_from: string; date_to: string; type: string; half_day: boolean; minutes?: number | null; status: string; note: string | null; decision_note?: string | null }
/** From so many days on, a day off every week is one line that opens. */
const MANY = 3;

/** Requests can be withdrawn, or `decisions` has what somebody else can do about them; `removal` says for each approved absence whether it can be taken out, has to be asked for, or was asked for already. */
export function AbsenceTable({ rows, removal, decisions, forTeam }: { /** Shown to whoever leads the person: a day off every week can be ended at once. */ forTeam?: boolean; rows: Row[]; removal: Record<string, 'direct' | 'ask' | 'asked'>; decisions?: Record<string, ReactNode> }) {
  const t = useT();
  if (rows.length === 0) return <p className="text-sm text-muted">{t('Keine Einträge.')}</p>;
  const line = (r: Row) => (
    <li key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
      <div>
        <div className="font-medium">
          {t(ABSENCE_LABELS[r.type])}
          {partOfDay(r, t)}
        </div>
        <div className="text-xs text-muted">
          {r.date_from === r.date_to ? fmtDate(r.date_from, { weekday: true }, t) : `${fmtDate(r.date_from, { weekday: true }, t)} – ${fmtDate(r.date_to, { weekday: true }, t)}`}
          {r.note && ` · ${r.note}`}
        </div>
        {r.status === 'rejected' && r.decision_note && <div className="text-xs text-red-700 break-words">{t('Grund: {reason}', { reason: r.decision_note })}</div>}
      </div>
      <div className="flex items-center gap-2 ml-auto">
        <Badge tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}>{r.status === 'approved' ? t('Genehmigt') : r.status === 'rejected' ? t('Abgelehnt') : t('Beantragt')}</Badge>
        {removal[r.id] === 'asked' && <Badge tone="amber">{t('Storno beantragt')}</Badge>}
        {removal[r.id] === 'ask' && <AskRemoval id={r.id} title={`${t(ABSENCE_LABELS[r.type])} ${fmtRange(r.date_from, r.date_to)}`} />}
        {decisions?.[r.id]}
        {((r.status === 'requested' && !decisions?.[r.id]) || removal[r.id] === 'direct') && <AbsenceRowActions id={r.id} requested={r.status === 'requested'} series={!!forTeam && !!r.series} />}
      </div>
    </li>
  );
  const together = new Map<string, Row[]>();
  for (const r of rows) if (r.series) together.set(r.series, [...(together.get(r.series) ?? []), r]);
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => {
        const all = (r.series && together.get(r.series)) || [];
        if (all.length < MANY) return line(r);
        if (all[0] !== r) return null;
        const dates = all.map((x) => x.date_from).sort();
        const weekdays = [...new Set(dates.map(isoWeekday))].sort().map((d) => t(WEEKDAYS_SHORT[d - 1]));
        return (
          <li key={r.series}>
            <details data-testid="absence-series">
              <summary className="py-2 text-sm cursor-pointer">
                <span className="font-medium">{t(ABSENCE_LABELS[r.type])}, {t('jede Woche {days}', { days: weekdays.join(', ') })}</span>
                <span className="block text-xs text-muted">
                  {fmtRange(dates[0], dates[dates.length - 1])} · {fmtDays(all.length, t)}
                  {r.note && ` · ${r.note}`}
                </span>
              </summary>
              <ul className="divide-y divide-line border-l-2 border-line pl-3">{all.map(line)}</ul>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
