'use client';
import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import clsx from 'clsx';
import type { CorrectionView } from './CorrectionList';
import { EntryForm, type EntryFormValue } from './EntryForm';
import { Badge, SeverityBadge } from './ui';
import { PlanAdopt } from './PlanAdopt';
import { HandOver } from './HandOver';
import { SwapShift } from './SwapShift';
import type { HandoverView } from '@/lib/handover';
import type { SwapLine } from '@/lib/swaps';
import { absenceLabel, fmtBreaks, fmtDate, fmtH, fmtTime, noteText, placeText, TYPE_LABELS, WEEKDAYS_SHORT } from '@/lib/format';
import { breakTimes } from '@/domain/breaks';
import { formatMinutes, toLocalTime } from '@/domain/time';
import { balanceOf } from '@/domain/workday';
import { useT } from '@/i18n/client';
import { usePlaces } from '@/components/places';
import { suggestedPlace } from '@/domain/places';
import type { Break, EntryLocation, EntryType } from '@/domain/types';

export interface DayView {
  date: string;
  weekday: number;
  isHoliday: boolean;
  holidayName?: string;
  isWorkDay: boolean;
  targetMinutes: number;
  workedMinutes: number;
  breakMinutes: number;
  creditMinutes: number;
  timeCompMinutes: number;
  /** Work on a public holiday that is paid and so not in the account. */
  holidayPaidMinutes?: number;
  absenceType?: string;
  absencePortion?: number;
  beforeAccount?: true;
  absences?: Array<{ type: string; portion: number }>;
  entries: Array<{ id: string; startAt: string | null; endAt: string | null; breakMinutes: number; breaks?: Break[] | null; durationMinutes: number | null; type: EntryType; location: EntryLocation; projectId: string | null; note: string | null; source: string }>;
  violations: Array<{ code: string; severity: 'error' | 'warn' | 'info'; message: string }>;
}

export interface PlanDayView {
  shiftId?: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  /** its name */
  project?: string | null;
  note: string | null;
  adopted: boolean;
  adoptable: boolean;
  absent: boolean;
}

export function DayList({ days, projects, recordMode, timeZone, locked, lockedMonths, today, userId, compact, plan, handovers, swaps, corrections, ask, plain }: { days: DayView[]; projects: Array<{ id: string; code: string; name: string; color: string | null }>; recordMode: 'full' | 'duration_only'; timeZone: string; locked?: boolean; /** 'YYYY-MM' of closed months, for lists that span two months */ lockedMonths?: string[]; today: string; userId?: string; compact?: boolean; plan?: Record<string, PlanDayView[]>; /** own shifts that can be given away */ handovers?: Record<string, HandoverView>; /** own shifts that can be exchanged, with what is asked for each */ swaps?: Record<string, SwapLine[]>; /** Requests waiting for a decision */ corrections?: CorrectionView[]; /** Offer to ask for a change on closed days */ ask?: boolean; /** hours only, without a target */ plain?: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState<EntryFormValue | null>(null);
  const places = usePlaces();
  const workedAt = days.flatMap((d) => d.entries).filter((e) => e.type === 'work').map((e) => e.location).reverse();
  const toTime = (iso: string) => toLocalTime(iso, timeZone);

  return (
    <div className="space-y-2">
      {days.map((d) => {
        const diff = balanceOf(d);
        const isToday = d.date === today;
        const isFuture = d.date > today;
        const shifts = plan?.[d.date] ?? [];
        const firstAdoptable = shifts.find((p) => p.adoptable); // its button takes over every shift that is over
        const dayLocked = locked || !!lockedMonths?.includes(d.date.slice(0, 7));
        const editable = !dayLocked || ask;
        const asked = corrections?.filter((c) => c.days.some((r) => r.from <= d.date && r.to >= d.date)) ?? [];
        return (
          <section key={d.date} className={clsx('card scroll-mt-20 target:ring-2 target:ring-amber-400', compact ? 'p-3' : 'p-4', isToday && 'ring-2 ring-brand/30', !d.isWorkDay && !d.entries.length && 'opacity-75')} id={d.date}>
            <header className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className={clsx('w-10 h-10 rounded-xl flex flex-col items-center justify-center text-xs font-bold shrink-0', isToday ? 'bg-brand text-brand-fg' : 'bg-brand-soft text-brand')}>
                  <span>{t(WEEKDAYS_SHORT[d.weekday - 1])}</span>
                  <span className="text-[13px] leading-none">{Number(d.date.slice(8, 10))}</span>
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold flex flex-wrap items-center gap-x-2">
                    {fmtDate(d.date, { year: false })}
                    {d.isHoliday && <Badge tone="blue">{t.msg(d.holidayName ?? '')}</Badge>}
                    {d.absenceType && (
                      <Badge tone="brand">
                        {absenceLabel(d, undefined, t)}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted tabular-nums">
                    {t('Ist {time}', { time: fmtH(d.workedMinutes) })}
                    {!plain && ` · ${t('Soll {time}', { time: fmtH(d.targetMinutes) })}`}
                    {d.creditMinutes > 0 && ` · ${t('Gutschrift {time}', { time: fmtH(d.creditMinutes) })}`}
                    {!plain && d.beforeAccount && d.workedMinutes > 0 && ` · ${t('zählt nicht fürs Zeitkonto')}`}
                    {!!d.holidayPaidMinutes && ` · ${t('Ausbezahlt {time}', { time: fmtH(d.holidayPaidMinutes) })}`}
                    {d.timeCompMinutes > 0 && ` · ${t('ZA {time}', { time: fmtH(d.timeCompMinutes) })}`}
                    {d.breakMinutes > 0 && ` · ${t('Pause {time}', { time: t('{n} min', { n: d.breakMinutes }) })}`}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!plain && (d.isWorkDay || d.workedMinutes > 0) && !isFuture && !d.beforeAccount && <span className={clsx('text-sm font-semibold tabular-nums', diff < 0 ? 'text-red-700' : diff > 0 ? 'text-emerald-700' : 'text-muted')}>{formatMinutes(diff, { sign: true })}</span>}
                {editable && !isFuture && (
                  <button className="btn-ghost btn-sm" aria-label={dayLocked ? t('Fehlende Buchung beantragen') : t('Buchung hinzufügen')} onClick={() => setEditing({ date: d.date, start: '', end: '', breakMinutes: 0, durationMinutes: null, type: 'work', location: suggestedPlace(places, shifts[0]?.location, workedAt), projectId: null, note: '' })}>
                    <Plus className="w-4 h-4" />
                  </button>
                )}
              </div>
            </header>
            {shifts.map((pl) => (
              <div key={pl.start} className={clsx('mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-xs', pl.adopted || pl.absent ? 'bg-gray-50 text-muted' : 'bg-brand-soft text-brand')} data-testid="plan-line">
                <span className="tabular-nums min-w-0 flex-1">
                  <span className="font-semibold">{t('Plan')}</span> {pl.start} – {pl.end} · {placeText(pl.location, t)}
                  {pl.project && ` · ${pl.project}`}
                  {pl.breakMinutes > 0 && ` · ${t('Pause {time}', { time: t('{n} min', { n: pl.breakMinutes }) })}`}
                  {pl.note && ` · ${pl.note}`}
                  {pl.adopted && ` · ${t('gebucht')}`}
                  {pl.absent && ` · ${t('entfällt (abwesend)')}`}
                </span>
                {pl === firstAdoptable && !dayLocked && <PlanAdopt from={d.date} userId={userId} small label={t('Wie geplant')} />}
                {pl.shiftId && handovers?.[pl.shiftId] && <HandOver shiftId={pl.shiftId} label={`${fmtDate(d.date, { weekday: true, year: false }, t)} ${pl.start}–${pl.end}`} view={handovers[pl.shiftId]} />}
                {pl.shiftId && swaps?.[pl.shiftId] && <SwapShift shiftId={pl.shiftId} label={`${fmtDate(d.date, { weekday: true, year: false }, t)} ${pl.start}–${pl.end}`} lines={swaps[pl.shiftId]} />}
              </div>
            ))}
            {d.entries.length > 0 && (
              <ul className="mt-2 divide-y divide-line">
                {d.entries.map((e) => {
                  const proj = projects.find((p) => p.id === e.projectId);
                  return (
                    <li key={e.id} className="py-1.5 flex items-center justify-between gap-2 text-sm">
                      <div className="min-w-0">
                        <span className="font-medium tabular-nums">{e.startAt ? `${fmtTime(e.startAt, timeZone)} – ${e.endAt ? fmtTime(e.endAt, timeZone) : '…'}` : `${formatMinutes(e.durationMinutes ?? 0)} h`}</span>
                        <span className="text-muted">
                          {' '}
                          · {e.type !== 'work' ? t(TYPE_LABELS[e.type]) + ' · ' : ''}
                          {placeText(e.location, t)}
                          {e.breakMinutes > 0 && ` · ${fmtBreaks(e, timeZone, t)}`}
                        </span>
                        {proj && (
                          <span className="ml-1 inline-flex items-center gap-1 text-xs text-muted">
                            <span className="w-2 h-2 rounded-full" style={{ background: proj.color || '#999' }} />
                            {proj.code}
                          </span>
                        )}
                        {e.note && <div className="text-xs text-muted truncate">{noteText(e, t)}</div>}
                      </div>
                      {editable && !asked.some((c) => c.targetId === e.id) && (
                        <button className="btn-ghost btn-sm" aria-label={dayLocked ? t('Korrektur beantragen') : t('Bearbeiten')} onClick={() => setEditing({ id: e.id, date: d.date, start: e.startAt ? toTime(e.startAt) : '', end: e.endAt ? toTime(e.endAt) : '', breakMinutes: e.breakMinutes, breaks: breakTimes(e.breaks, timeZone) ?? [], durationMinutes: e.durationMinutes, type: e.type, location: e.location, projectId: e.projectId, note: e.note ?? '' })}>
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {asked.map((c) => (
              <p key={c.id} className="mt-2 text-xs rounded-lg bg-amber-50 text-amber-800 px-3 py-1.5 break-words" data-testid="asked">
                <span className="font-semibold">{t('Beantragt')}</span> · {c.text}
              </p>
            ))}
            {d.violations.filter((x) => x.severity !== 'info').length > 0 && (
              <ul className="mt-2 space-y-1">
                {d.violations
                  .filter((x) => x.severity !== 'info')
                  .map((x, i) => (
                    <li key={i} className="text-xs flex items-start gap-2">
                      <SeverityBadge severity={x.severity} /> <span>{t.msg(x.message)}</span>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        );
      })}
      {editing && <EntryForm initial={editing} projects={projects} recordMode={recordMode} userId={userId} request={locked || !!lockedMonths?.includes(editing.date.slice(0, 7))} onClose={() => setEditing(null)} />}
    </div>
  );
}
