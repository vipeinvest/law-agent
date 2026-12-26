'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Pencil } from 'lucide-react';
import { EntryForm } from '@/components/EntryForm';
import { FillDays } from '@/components/FillDays';
import { PlanAdopt } from '@/components/PlanAdopt';
import { Card } from '@/components/ui';
import { useT } from '@/i18n/client';
import type { LastTime } from '@/lib/fill-days';
import { fmtDate } from '@/lib/format';
import type { EntryLocation } from '@/domain/types';

/** The days of the month that still need something, each with the way to settle it. */
export function OpenDays({ runs, planned, range, projects, recordMode, place, last, half }: { runs: string[][]; /** days that can be taken over as planned */ planned: number; range: { from: string; to: string }; projects: Array<{ id: string; code: string; name: string }>; recordMode: 'full' | 'duration_only'; /** most likely place of work */ place: EntryLocation; last: Record<string, LastTime>; half: string[] }) {
  const t = useT();
  const [date, setDate] = useState<string | null>(null);
  const days = runs.flat();
  const count = days.length;
  const day = (d: string) => fmtDate(d, { weekday: true, year: false }, t);
  return (
    <Card title={t('Noch offen ({n})', { n: count })} className="mb-4" action={planned > 0 ? <PlanAdopt from={range.from} to={range.to} label={t('{n} wie geplant', { n: planned })} small /> : undefined}>
      <p className="text-sm text-muted">{count === 1 ? t('An diesem Tag fehlen Zeiten oder eine Abwesenheit. Tippe auf den Tag, um Zeiten einzutragen.') : t('An diesen Tagen fehlen Zeiten oder eine Abwesenheit. Tippe auf den Tag, um Zeiten einzutragen.')}</p>
      <ul className="mt-2 divide-y divide-line" data-testid="open-days">
        {runs.map((run) => (
          <li key={run[0]} className="py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {run.map((d) => (
                <button key={d} className="btn-secondary btn-sm tabular-nums" onClick={() => setDate(d)}>
                  <Pencil className="w-3.5 h-3.5" /> {day(d)}
                </button>
              ))}
            </div>
            <Link className="btn-ghost btn-sm" href={`/app/abwesenheiten?von=${run[0]}&bis=${run[run.length - 1]}`}>
              {t('War abwesend')}
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-2">
        <FillDays days={days} half={half} last={last} projects={projects} recordMode={recordMode} place={place} />
      </div>
      {date && <EntryForm initial={{ date, start: '', end: '', breakMinutes: 0, durationMinutes: null, type: 'work', location: place, projectId: null, note: '' }} projects={projects} recordMode={recordMode} onClose={() => setDate(null)} />}
    </Card>
  );
}
