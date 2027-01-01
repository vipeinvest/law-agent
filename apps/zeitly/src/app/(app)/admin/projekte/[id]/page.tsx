import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDb } from '@/db/client';
import { fmtAmount } from '@/domain/pay-items';
import { isoWeekday, monthRange, toISODate } from '@/domain/time';
import { hasRole, requireSession } from '@/lib/auth';
import { fmtDate, fmtH, fmtMonth, fmtRange, fmtTime, placeLabel, TYPE_LABELS, WEEKDAYS_SHORT } from '@/lib/format';
import { nextMonth, prevMonth } from '@/lib/period';
import { isTravel } from '@/domain/types';
import { projectLabel, secondName } from '@/domain/project-label';
import { billOf, groupless, leftOf, NO_PROJECT, projectLabor, projectProgress, projectReport, projectsFor, readReport, reportQuery, usedOf, wholeMonths, type ReportView } from '@/lib/project-report';
import { Card, EmptyState, Field, PageHeader, Stat } from '@/components/ui';
import { Budget } from '../ProjectsTable';
import { Bookings } from './Bookings';

export const dynamic = 'force-dynamic';

const CHOICES: Array<{ key: keyof ReportView; name: string; label: string }> = [
  { key: 'names', name: 'namen', label: 'Namen der Personen' },
  { key: 'notes', name: 'notizen', label: 'Notizen als Leistung' },
  { key: 'times', name: 'zeiten', label: 'Beginn und Ende' },
  { key: 'travel', name: 'reise', label: 'Reisezeit' },
  { key: 'amounts', name: 'betrag', label: 'Stundensatz und Betrag' },
];

/** The hours of one project, or those on none, over any span; the list for the customer is downloaded from here. */
export default async function ProjectPage({ params, searchParams }: { params: { id: string }; searchParams: Record<string, string | undefined> }) {
  const s = await requireSession('manager');
  const db = await getDb();
  const admin = hasRole(s.user, 'admin');
  const loose = admin && params.id === NO_PROJECT;
  const { projects, only } = await projectsFor(db, s);
  const project = projects.find((p) => p.id === params.id);
  if (!project && !loose) notFound();
  const today = toISODate(new Date(), s.org.time_zone);
  const { from, to, view: asked } = readReport(searchParams, today);
  const view = { ...asked, amounts: admin && asked.amounts };
  const report = await projectReport(db, s.org, project?.id ?? null, from, to, loose || view.travel, only);
  const labor = await projectLabor(db, s.org.id, admin ? report.lines : []);
  const bill = project ? billOf(project, report.lines, from, to) : null;
  const whole = project ? (await projectProgress(db, s.org, [project]))[project.id] : undefined;
  const used = usedOf(whole);
  const without = project ? groupless(project, report.lines) : [];
  const left = leftOf(bill, labor, to, today);
  const total = report.work + report.travel;
  // what was planned is for months, and for everybody who works there
  const planned = project?.plannedMinutes && !report.others ? project.plannedMinutes * wholeMonths(from, to) : 0;
  const beyond = total - planned;
  const tz = s.org.time_zone;
  const month: [number, number] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
  const months = [prevMonth(...month), nextMonth(...month)].map(([y, m]) => ({ label: fmtMonth(y, m), ...monthRange(y, m) }));
  const file = `/api/export/project?id=${params.id}&${reportQuery(from, to, view)}`;
  const targets = projects.filter((p) => admin && p.active && p.id !== project?.id).map((p) => ({ id: p.id, label: projectLabel(p) }));
  const open = report.open.map((o) => `${o.name} (${fmtMonth(o.year, o.month)})`);

  return (
    <div className="space-y-4">
      <PageHeader
        title={project ? project.name : 'Stunden ohne Projekt'}
        subtitle={[project && secondName(project), project?.customer, fmtRange(from, to)].filter(Boolean).join(', ')}
        action={
          <Link className="btn-ghost btn-sm" href="/admin/projekte">
            Alle Projekte
          </Link>
        }
      />

      <form method="get" className="card p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-end gap-3">
          <Field label="Von" htmlFor="von">
            <input key={from} id="von" name="von" type="date" className="input" defaultValue={from} required />
          </Field>
          <Field label="Bis" htmlFor="bis">
            <input key={to} id="bis" name="bis" type="date" className="input" defaultValue={to} required />
          </Field>
          <nav aria-label="Monat" className="col-span-2 flex flex-wrap gap-1">
            {months.map((m) => (
              <Link key={m.from} className="tab" href={`/admin/projekte/${params.id}?${reportQuery(m.from, m.to, view)}`}>
                {m.label}
              </Link>
            ))}
          </nav>
        </div>
        {!loose && (
          <fieldset>
            <legend className="label">Der Kunde sieht</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {CHOICES.filter((c) => admin || c.key !== 'amounts').map((c) => (
                <label key={c.key} className="flex items-center gap-2 min-h-8">
                  <input key={String(view[c.key])} type="checkbox" className="w-5 h-5" name={c.name} value="1" defaultChecked={view[c.key]} /> {c.key === 'amounts' && project?.monthlyPrice != null ? 'Pauschale' : c.label}
                </label>
              ))}
            </div>
            {view.notes && <p className="text-xs text-muted mt-2">Was Fairhours selbst dazuschreibt, etwa wer eine Uhr beendet hat, bleibt weg.</p>}
            {view.amounts && without.length > 0 && (
              <p className="text-sm text-amber-800 mt-2 [overflow-wrap:anywhere]" data-testid="groupless">
                Für den Betrag fehlt noch die Gruppe von {without.slice(0, 5).join(', ')}
                {without.length > 5 && ` und ${without.length - 5} weiteren`}.{' '}
                <Link className="underline font-medium" href="/admin/projekte/saetze">
                  Gruppen zuordnen
                </Link>
              </p>
            )}
            {view.amounts && !bill && !without.length && <p className="text-xs text-muted mt-2">{project?.monthlyPrice != null ? 'Die Pauschale gilt für ganze Monate. Für den Betrag den Zeitraum vom Monatsersten bis zum Monatsletzten wählen.' : project?.fixedPrice != null ? 'Beim Festpreis stehen im Nachweis nur die Stunden.' : 'Für den Betrag beim Projekt den Stundensatz oder die Pauschale eintragen.'}</p>}
          </fieldset>
        )}
        <button className="btn-secondary btn-sm">Anzeigen</button>
        <input type="hidden" name="f" value="1" />
      </form>

      {whole && used && (
        <Card title="Stundenbudget seit Beginn">
          <div className="text-sm tabular-nums" data-testid="project-budget">
            <Budget u={used} total={whole.budget!} />
            <p className="mt-1 text-muted">
              {fmtH(used.done)} gebraucht{whole.prior > 0 && `, davon ${fmtH(whole.prior)} vor Fairhours`}{!admin && ', alle Teams zusammen'}
            </p>
          </div>
        </Card>
      )}

      {report.others && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900" data-testid="project-others">
          Auf dem Projekt haben auch andere Teams gearbeitet. Hier und im Nachweis stehen nur die Stunden deiner Leute, den ganzen Nachweis macht ein Admin.
        </p>
      )}

      {!loose && (open.length > 0 || report.running > 0) && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900 space-y-1 [overflow-wrap:anywhere]">
          {report.running > 0 && <p>{report.running === 1 ? 'Eine Buchung läuft noch oder hat kein Ende. Sie fehlt in der Liste.' : `${report.running} Buchungen laufen noch oder haben kein Ende. Sie fehlen in der Liste.`}</p>}
          {open.length > 0 && (
            <p>
              Noch nicht freigegeben, die Stunden können sich also ändern: {open.slice(0, 5).join(', ')}
              {open.length > 5 && ` und ${open.length - 5} weitere`}.
            </p>
          )}
        </div>
      )}

      {report.lines.length > 0 && !loose && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Stat label="Stunden gesamt" value={fmtH(total)} hint={report.travel ? `davon ${fmtH(report.travel)} Reisezeit` : undefined} />
            {planned > 0 && <Stat label="Kalkuliert" value={fmtH(planned)} hint={beyond > 0 ? (to < today ? `${fmtH(beyond)} mehr gebraucht` : `schon ${fmtH(beyond)} mehr gebraucht`) : to < today ? `${fmtH(-beyond)} weniger gebraucht` : `${fmtH(-beyond)} noch übrig`} />}
            {bill && <Stat label="Betrag netto" value={fmtAmount(bill.amount, 'eur')} hint={bill.parts.length === 1 ? `${fmtAmount(bill.parts[0].rate, 'eur')} ${bill.parts[0].months ? 'im Monat' : 'je Stunde'}` : bill.parts.map((x) => `${x.label} ${fmtAmount(x.amount, 'eur')}`).join(', ')} />}
          </div>
          <Card title="Stundennachweis für den Kunden">
            <p className="text-sm text-muted mb-3">Mit den Häkchen von oben und einer Zeile für die Unterschrift.</p>
            <div className="flex flex-wrap gap-2">
              <a className="btn-primary btn-sm" href={file}>
                PDF herunterladen
              </a>
              <a className="btn-secondary btn-sm" href={`${file}&format=xlsx`}>
                Excel herunterladen
              </a>
            </div>
          </Card>
          {admin && (
            <Card title="Was es dich kostet">
              <div className="space-y-2 text-sm" data-testid="project-cost">
                {labor.cost > 0 && (
                  <p>
                    Personalkosten {labor.unrated > 0 && 'mindestens '}
                    <strong className="tabular-nums">{fmtAmount(labor.cost, 'eur')}</strong>
                    {left !== null && (left < 0 ? <>, das sind <strong className="tabular-nums text-red-700">{fmtAmount(-left, 'eur')} mehr</strong>, als der Kunde bezahlt.</> : <>, vom Betrag bleiben <strong className="tabular-nums">{fmtAmount(left, 'eur')}</strong>.</>)}
                  </p>
                )}
                {whole?.fixedPrice != null && whole.cost > 0 && (
                  <p data-testid="project-fee">
                    Seit Beginn {whole.unrated > 0 && 'mindestens '}
                    <strong className="tabular-nums">{fmtAmount(whole.cost, 'eur')}</strong> Personalkosten von {fmtAmount(whole.fixedPrice, 'eur')} Festpreis
                    {whole.cost > whole.fixedPrice ? <>, das sind <strong className="tabular-nums text-red-700">{fmtAmount(whole.cost - whole.fixedPrice, 'eur')} zu viel</strong>.</> : whole.unrated > 0 ? '.' : <>, es bleiben <strong className="tabular-nums">{fmtAmount(whole.fixedPrice - whole.cost, 'eur')}</strong>.</>}
                    {whole.prior > 0 && ` Die ${fmtH(whole.prior)} vor Fairhours sind darin nicht enthalten.`}
                  </p>
                )}
                {labor.unrated > 0 && (
                  <p className="[overflow-wrap:anywhere]">
                    {fmtH(labor.unrated)} sind nicht eingerechnet, weil der Kostensatz fehlt: {labor.without.slice(0, 5).map((p) => p.name).join(', ')}
                    {labor.without.length > 5 && ` und ${labor.without.length - 5} weitere`}.{' '}
                    <Link className="underline font-medium" href={`/admin/mitarbeiter/angaben?satz=${from}_${to}`}>
                      Kostensätze eintragen
                    </Link>
                  </p>
                )}
                <p className="text-xs text-muted">Nur für dich: Im Nachweis für den Kunden steht davon nichts. Gerechnet mit den heutigen Kostensätzen, ohne Zuschläge.</p>
              </div>
            </Card>
          )}
          {report.people.length > 1 && (
            <Card title="Je Person">
              <ul className="text-sm divide-y divide-line">
                {report.people.map((p, i) => (
                  <li key={i} className="flex justify-between gap-3 py-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                    <span className="tabular-nums shrink-0">{fmtH(p.minutes)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}

      <Card title={!report.lines.length ? 'Buchungen' : report.lines.length === 1 ? '1 Buchung' : `${report.lines.length} Buchungen`} padded={false}>
        <Bookings
          loose={loose}
          projects={targets}
          bookings={report.lines.map((l) => ({
            id: l.id,
            day: `${WEEKDAYS_SHORT[isoWeekday(l.date) - 1]} ${fmtDate(l.date)}`,
            name: l.name,
            times: l.start && l.end ? `${fmtTime(l.start, tz)}–${fmtTime(l.end, tz)}` : '',
            kind: isTravel(l.type) ? TYPE_LABELS[l.type] : placeLabel(l.location),
            note: l.note ?? '',
            hours: fmtH(l.minutes),
            fixed: l.gone ? 'Person entfernt' : l.locked ? 'abgeschlossen' : null,
          }))}
        />
        {!report.lines.length && (
          <EmptyState title="Keine Stunden in diesem Zeitraum" text={loose ? 'Alle Buchungen gehören zu einem Projekt.' : admin ? 'Wähle einen anderen Zeitraum oder ordne Buchungen ohne Projekt zu.' : 'Wähle einen anderen Zeitraum.'} action={loose || !admin ? undefined : <Link className="btn-secondary btn-sm" href={`/admin/projekte/${NO_PROJECT}?von=${from}&bis=${to}`}>Stunden ohne Projekt</Link>} />
        )}
      </Card>
    </div>
  );
}
