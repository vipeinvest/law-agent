import Link from 'next/link';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getDb } from '@/db/client';
import { budgetPercent, openShiftCost } from '@/domain/budget';
import type { CostFigures, CostRow } from '@/domain/costs';
import { DEFAULT_OVERTIME } from '@/domain/settlement';
import { allowancesIn, allowancesOf } from '@/domain/allowances';
import { yearsInRange } from '@/domain/holidays';
import { addDays, eachDay, isoWeekKey, monthRange, toISODate, weekStart } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { hourlyRate, laborCosts, listDepartments, pieceOf, surchargeOf, worksFor } from '@/lib/departments';
import { listOpenShifts } from '@/lib/open-shifts';
import { orgRules } from '@/lib/org';
import { monthOvertime } from '@/lib/month-overtime';
import { fmtDate, fmtEuro, fmtH, fmtMonth, fmtNumber, fmtRange } from '@/lib/format';
import { nextMonth, prevMonth } from '@/lib/period';
import { listUsers, recordsTime } from '@/lib/repo';
import { Card, PageHeader } from '@/components/ui';
import { DepartmentButton } from './DepartmentButton';

export const dynamic = 'force-dynamic';

const key = ([y, m]: [number, number]) => `${y}-${String(m).padStart(2, '0')}`;

export default async function CostsPage({ searchParams }: { searchParams: { w?: string; m?: string } }) {
  const s = await requireSession('admin');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : null;
  const [y, m] = (month ?? '2000-01').split('-').map(Number);
  const monday = weekStart(/^\d{4}-\d{2}-\d{2}$/.test(searchParams.w ?? '') ? searchParams.w! : today);
  const { from, to } = month ? monthRange(y, m) : { from: monday, to: addDays(monday, 6) };
  const link = (step: -1 | 1) => (month ? `/admin/kosten?m=${key(step < 0 ? prevMonth(y, m) : nextMonth(y, m))}` : `/admin/kosten?w=${addDays(monday, 7 * step)}`);

  const [report, departments, users] = [await laborCosts(db, s.org, from, to, today), await listDepartments(db, s.org.id), await listUsers(db, s.org.id)];
  const people = users.filter((u) => u.role !== 'payroll' && recordsTime(u)).map((u) => ({ id: u.id, name: u.name, departmentId: u.department_id }));
  const counts = worksFor(s.org, departments);
  const extra = surchargeOf(s.org, yearsInRange(from, to));
  const rules = allowancesIn(allowancesOf(s.org.settings)).filter((r) => r.percent);
  const toFill = openShiftCost(
    (await listOpenShifts(db, s, from > today ? from : today, to)).map((x) => ({ date: x.date, start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes, departmentId: counts(x), extra: extra(null, pieceOf(x, s.org.time_zone), counts(x)) })),
    people,
    Object.fromEntries(users.map((u) => [u.id, hourlyRate(u)])),
  );
  const when: When = to < today ? 'past' : from >= today ? 'future' : 'now';
  const days = Array.from(eachDay(from, to)).length;
  /** Overtime is counted by the month: what a week alone brings is only known at its end. */
  const percent = orgRules(s.org).overtimeAccount ?? DEFAULT_OVERTIME;
  const overtime = month && when !== 'future' ? await monthOvertime(db, s, y, m, percent) : null;
  /** Whether more than a weekend is still without a plan: then the span costs more than it says here. */
  const unplanned = (f: CostFigures) => to >= today && Array.from(eachDay(f.plannedUntil ? addDays(f.plannedUntil, 1) : from > today ? from : today, to)).length > 2;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Personalkosten"
        subtitle={month ? fmtMonth(y, m) : `${isoWeekKey(monday).replace('-W', ' · KW ')} · ${fmtRange(from, to)}`}
        action={
          <div className="flex flex-wrap items-center gap-1">
            <Link className={clsx('tab', !month && 'tab-active')} href={`/admin/kosten?w=${month ? (when === 'now' ? weekStart(today) : from) : monday}`}>
              Woche
            </Link>
            <Link className={clsx('tab', month && 'tab-active')} href={`/admin/kosten?m=${month ?? (from <= today && today <= to ? today : from).slice(0, 7)}`}>
              Monat
            </Link>
            <Link className="btn-ghost btn-sm" href={link(-1)} aria-label={month ? 'Voriger Monat' : 'Vorige Woche'}>
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <Link className="btn-ghost btn-sm" href={link(1)} aria-label={month ? 'Nächster Monat' : 'Nächste Woche'}>
              <ChevronRight className="w-5 h-5" />
            </Link>
          </div>
        }
      />

      {report.unrated.length > 0 && (
        <div className="text-sm rounded-lg border border-amber-200 bg-amber-50 text-amber-900 p-3" data-testid="unrated">
          <strong>Die Beträge sind zu niedrig.</strong> Ohne Kostensatz fehlen:{' '}
          {report.unrated.slice(0, 12).map((p, i) => (
            <span key={p.id}>
              {i > 0 && ', '}
              {p.gone ? (
                p.name
              ) : (
                <Link className="underline" href={`/admin/mitarbeiter/${p.id}?tab=stammdaten`}>
                  {p.name}
                </Link>
              )}
            </span>
          ))}
          {report.unrated.length > 12 && ` und ${report.unrated.length - 12} weitere`}.{' '}
          <Link className="underline font-semibold" href={`/admin/mitarbeiter/angaben?satz=${from}_${to}`}>
            Kostensätze eintragen
          </Link>
        </div>
      )}

      <Card title={departments.length ? 'Ganzer Betrieb' : undefined}>
        <Figures f={report.total} when={when} testid="cost-total" />
        {when !== 'past' && unplanned(report.total) && (
          <div className="mt-1 text-sm">
            {report.total.plannedUntil ? `Geplant ist erst bis ${fmtDate(report.total.plannedUntil)}` : when === 'now' ? 'Ab heute ist noch nichts geplant' : 'Noch nichts geplant'}. Was danach dazukommt, fehlt hier.
          </div>
        )}
        {report.total.forecast.surcharge >= 0.5 && (
          <div className="mt-1 text-sm" data-testid="surcharges">
            Darin etwa {fmtEuro(report.total.forecast.surcharge)} Zuschläge: {rules.map((r) => r.label).join(', ')}.
          </div>
        )}
        {toFill.minutes > 0 && (
          <div className="mt-1 text-sm" data-testid="open-cost">
            Nicht enthalten: {fmtH(toFill.minutes)} in offenen Schichten{toFill.cost !== null && `, etwa ${fmtEuro(toFill.cost)} zum Durchschnittssatz`}.
          </div>
        )}
        {overtime && overtime.minutes > 0 && (
          <div className="mt-1 text-sm" data-testid="overtime-cost">
            Darin {fmtH(overtime.minutes)} Überstunden{overtime.base > 0 && <>, mit Zuschlag etwa {fmtEuro(overtime.base + overtime.surcharge)}. Der Zuschlag von etwa {fmtEuro(overtime.surcharge)} ({fmtNumber(percent.percent50)} und {fmtNumber(percent.percent100)} %) ist oben nicht enthalten</>}.
            {overtime.unrated > 0 && ` Ohne Kostensatz: ${fmtH(overtime.unrated)}.`}
          </div>
        )}
      </Card>

      {report.rows.length > 0 && departments.length > 0 && (
        <Card title="Abteilungen" action={<DepartmentButton people={people} departments={departments} />}>
          <ul className="divide-y divide-line">
            {report.rows.map((r) => (
              <li key={r.department?.id ?? 'none'} className="py-4 first:pt-1 last:pb-0" data-testid="cost-row">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <h3 className="font-semibold">{r.department?.name ?? 'Ohne Abteilung'}</h3>
                    {r.department?.costCenter && <div className="text-xs text-muted">Kostenstelle {r.department.costCenter}</div>}
                  </div>
                  {r.department && <DepartmentButton people={people} departments={departments} edit={r.department} />}
                </div>
                <Figures f={r} when={when} />
                {r.people.length > 0 && <People row={r} when={when} />}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!departments.length && (
        <Card title="Kosten je Abteilung">
          <p className="text-sm text-muted mb-3 max-w-prose">Teile dein Team in Abteilungen, zum Beispiel Küche und Service, und gib jeder ein Wochenbudget. Dann siehst du hier und im Dienstplan, welche Abteilung im Rahmen bleibt.</p>
          <DepartmentButton people={people} departments={departments} primary />
          {report.rows[0]?.people.length ? <People row={report.rows[0]} when={when} /> : null}
        </Card>
      )}

      <div className="text-xs text-muted space-y-1 max-w-prose">
        <p>
          Kosten sind Stunden mal Kostensatz, mit den heutigen Sätzen und Abteilungen.{' '}
          {rules.length
            ? 'Dazu kommen die Zuschläge mit einem Prozentsatz, außer bei All-in. Zuschläge für Überstunden und die Zeit im Urlaub oder Krankenstand sind nicht dabei, außer der Kostensatz enthält sie anteilig.'
            : 'Zuschläge für Überstunden, Nacht- oder Feiertagsarbeit und die Zeit im Urlaub oder Krankenstand sind nicht dabei, außer der Kostensatz enthält sie anteilig.'}{' '}
          <Link className="underline" href="/admin/export?zulagen=1">
            {rules.length ? 'Zuschläge ändern' : 'Zuschläge für Nacht, Sonntag und Feiertag einrechnen'}
          </Link>
          .
          {' Gehört der Arbeitsort zu einer Abteilung, zählt die Zeit dort, sonst bei der Abteilung der Person.'}
          {when !== 'future' && ' Für vergangene Tage zählt der veröffentlichte Plan.'}
          {when !== 'past' && ' Ab heute zählen auch Entwürfe.'} {month ? `Das Monatsbudget ist das Wochenbudget geteilt durch 7 mal ${days} Tage.` : ''}
        </p>
        <p>
          Das Budget für den ganzen Betrieb legst du im{' '}
          <Link className="underline" href={`/admin/dienstplan?w=${weekStart(from)}`}>
            Dienstplan
          </Link>{' '}
          fest. Ohne eigenes Budget gilt die Summe der Abteilungen, sobald jede eines hat und niemand ohne Abteilung arbeitet.{' '}
          <a className="underline" href={`/api/export/costs?from=${from}&to=${to}`}>
            Zahlen für Excel herunterladen
          </a>
        </p>
      </div>
    </div>
  );
}

type When = 'past' | 'now' | 'future';
const BAR = { none: 'bg-brand', ok: 'bg-emerald-600', tight: 'bg-amber-500', over: 'bg-red-600' };

/** Where the span ends against its budget, and how the days up to yesterday went against the plan. */
function Figures({ f, when, testid }: { f: Pick<CostRow, 'budget' | 'status'> & CostFigures; when: When; testid?: string }) {
  const share = f.budget ? Math.round((f.forecast.cost / f.budget) * 100) : 0;
  const diff = f.actual.cost - f.planned.cost;
  return (
    <div data-testid={testid}>
      <div className="flex flex-wrap items-baseline gap-x-2 mt-1">
        <span className="text-xl font-bold tabular-nums">{fmtEuro(f.forecast.cost)}</span>
        <span className="text-sm text-muted">
          {when === 'past' ? 'gearbeitet' : when === 'future' ? 'geplant' : f.plannedUntil ? 'voraussichtlich' : 'bisher'} · {fmtH(f.forecast.minutes)}
        </span>
      </div>
      {f.budget ? (
        <>
          <div className="mt-1.5 h-2 rounded-full bg-black/10 overflow-hidden" role="progressbar" aria-label="Anteil am Budget" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100}>
            <div className={clsx('h-full rounded-full', BAR[f.status])} style={{ width: `${Math.min(100, share)}%` }} />
          </div>
          <div className={clsx('mt-1 text-sm tabular-nums', f.status === 'over' ? 'text-red-700 font-semibold' : 'text-muted')}>
            {budgetPercent(f.forecast.cost, f.budget)} von {fmtEuro(f.budget)} Budget, {f.status === 'over' ? `${fmtEuro(f.forecast.cost - f.budget)} darüber` : `${fmtEuro(f.budget - f.forecast.cost)} frei`}
          </div>
        </>
      ) : (
        <div className="mt-1 text-sm text-muted">Kein Budget festgelegt</div>
      )}
      {when !== 'future' && (f.planned.minutes > 0 || f.actual.minutes > 0) && (
        <div className="mt-1 text-sm tabular-nums">
          {when === 'now' && 'Bis gestern: '}
          {f.planned.minutes > 0 ? (
            <>
              Plan {fmtEuro(f.planned.cost)}, Ist {fmtEuro(f.actual.cost)}
              {Math.abs(diff) >= 0.5 && `, ${fmtEuro(Math.abs(diff))} ${diff > 0 ? 'mehr' : 'weniger'}`}
              {f.unplanned.cost >= 0.5 && ` (${fmtEuro(f.unplanned.cost)} an Tagen ohne Schicht)`}
            </>
          ) : (
            <>Ist {fmtEuro(f.actual.cost)}, nichts geplant</>
          )}
        </div>
      )}
      {f.unbooked > 0 && <div className="mt-1 text-sm text-amber-800">{fmtH(f.unbooked)} waren geplant, sind aber nicht gebucht. Vielleicht hat jemand vergessen zu stempeln oder ist ausgefallen.</div>}
      {f.away > 0 && <div className="mt-1 text-sm text-muted">{fmtH(f.away)} aus dem Plan zählen nicht, weil dort eine Abwesenheit genehmigt ist.</div>}
    </div>
  );
}

function People({ row, when }: { row: CostRow; when: When }) {
  return (
    <details className="mt-2">
      <summary className="text-sm underline cursor-pointer w-fit py-1">
        {row.people.length} {row.people.length === 1 ? 'Person' : 'Personen'}
      </summary>
      {when === 'now' && <p className="text-xs text-muted">Plan und Ist bis gestern</p>}
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              {when !== 'future' && <th className="text-right">Plan</th>}
              {when !== 'future' && <th className="text-right">Ist</th>}
              {when !== 'past' && <th className="text-right">{when === 'now' ? 'Vorauss.' : 'Plan'}</th>}
              <th className="text-right">Kosten</th>
            </tr>
          </thead>
          <tbody>
            {row.people.map((p) => (
              <tr key={p.id} className="tabular-nums [&>td+td]:whitespace-nowrap">
                <td>{p.name}</td>
                {when !== 'future' && <td className="text-right">{fmtH(p.planned.minutes)}</td>}
                {when !== 'future' && <td className="text-right">{fmtH(p.actual.minutes)}</td>}
                {when !== 'past' && <td className="text-right">{fmtH(p.forecast.minutes)}</td>}
                <td className="text-right">{p.rated ? fmtEuro(p.forecast.cost) : 'kein Satz'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
