import Link from 'next/link';
import type { ReactNode } from 'react';
import { getDb } from '@/db/client';
import { ApiError } from '@/lib/api';
import { hasRole, requireSession } from '@/lib/auth';
import { youthRegister } from '@/lib/youth-register';
import { findingsOf, hasFindings, inspectionPeople, isOpen, lastMonths, loadInspection, papersOf, withoutSheet, type Findings, type Inspection } from '@/lib/inspection';
import { fmtDate, fmtMonth } from '@/lib/format';
import type { UserRow } from '@/lib/org';
import { visibleUsers } from '@/lib/repo';
import { Card, PageHeader } from '@/components/ui';
import { InspectionPanel } from './InspectionPanel';
import { byName } from '@/domain/by-name';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const month = (v: unknown) => (typeof v === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(v) ? v : null);
const monthName = (m: string) => fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5, 7)));
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default async function InspectionPage({ searchParams }: { searchParams: { von?: string; bis?: string; p?: string | string[] } }) {
  const s = await requireSession();
  const db = await getDb();
  const tz = s.org.time_zone;
  const presets = [3, 6, 12].map((n) => ({ label: `Letzte ${n} Monate`, ...lastMonths(n, tz) }));
  const to = month(searchParams.bis) ?? presets[0].to;
  const range = { from: month(searchParams.von) ?? (to === presets[0].to ? presets[0].from : to), to };

  // the choice stays as it was made, also when it does not fit the period: nobody becomes "everybody" by it
  const userIds = [searchParams.p ?? []].flat().filter((id) => UUID.test(id));
  let inspection: Inspection | null = null;
  let problem: string | null = null;
  let users: UserRow[] = [];
  try {
    users = await inspectionPeople(db, s, range);
    inspection = await loadInspection(db, s, range, userIds);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    problem = e.message;
  }
  const missing = userIds.filter((id) => !users.some((u) => u.id === id));
  if (missing.length) users = [...users, ...(await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => missing.includes(u.id))].sort(byName);
  const people = users.map((u) => ({ id: u.id, name: u.name }));
  const checked = (inspection?.people ?? []).map((p) => ({ ...p, findings: findingsOf(p) }));
  const conspicuous = checked.filter((p) => hasFindings(p.findings));
  const papers = inspection ? papersOf(s, inspection) : [];
  const sheets = checked.reduce((n, p) => n + p.months.length, 0);
  const carried = inspection ? withoutSheet(inspection).length : 0;
  if (inspection && !sheets && !carried) problem = `In diesem Zeitraum gibt es ${userIds.length ? 'für diese Auswahl ' : ''}keine Aufzeichnungen.`;
  const running = checked.some((p) => p.months.some((m) => isOpen(m)));

  return (
    <div>
      <PageHeader title="Prüfmappe" subtitle="Für eine Kontrolle der Arbeitszeiten: alle Aufzeichnungen in einem PDF" action={<Link className="btn-ghost btn-sm" href="/admin/export">Zum Export</Link>} />
      {hasRole(s.user, 'admin') && (await youthRegister(db, s.org)).length > 0 && (
        <p className="text-sm mb-3">
          Für Personen unter 18 kann die Kontrolle auch das <Link className="underline" href="/admin/jugendliche">Verzeichnis der Jugendlichen</Link> verlangen.
        </p>
      )}
      <InspectionPanel choice={{ ...range, userIds }} presets={presets} latest={presets[0].to} people={people} sheets={sheets || carried ? [sheets && `${count(checked.length, 'Person', 'Personen')}, ${count(sheets, 'Monatsblatt', 'Monatsblätter')}`, carried && count(carried, 'Schicht vom Vortag ohne Blatt', 'Schichten vom Vortag ohne Blatt')].filter(Boolean).join(', ') : null} problem={problem} />
      {sheets > 0 && (
        <>
          <Card title="Vorher ansehen" className="mt-4">
            {conspicuous.length === 0 ? (
              <p className="text-sm">{running ? 'Es fehlt nichts. Offen ist nur der laufende Monat.' : 'Alle Monate sind freigegeben, und es fehlt nichts.'}</p>
            ) : (
              <>
                <p className="text-sm text-muted">Diese Hinweise siehst nur du, sie stehen nicht in der Mappe. Was in den Zeiten steckt, kann die Kontrolle dort aber selbst ablesen. Trage nur nach, was stimmt: Jede Änderung steht im Protokoll.</p>
                <ul className="mt-3 divide-y divide-line" data-testid="inspection-findings">
                  {conspicuous.map((p) => (
                    <li key={p.user.id} className="py-3">
                      <h3 className="font-medium text-sm">{p.user.name}</h3>
                      <FindingList findings={p.findings} userId={s.user.role === 'payroll' ? null : p.user.id} />
                    </li>
                  ))}
                </ul>
                {conspicuous.length < checked.length && <p className="text-sm text-muted border-t border-line pt-3">{count(checked.length - conspicuous.length, 'weitere Person', 'weitere Personen')} ohne offene Punkte.</p>}
              </>
            )}
          </Card>
          <Card title="Das steht in der Mappe" className="mt-4">
            <div className="text-sm space-y-2">
              <p>Je Person und Monat ein Blatt mit Beginn, Ende, Pausen, Arbeitszeit und Wochensummen, dazu eine Liste der Arbeit an Sonn- und Feiertagen.</p>
              <p>Nicht enthalten sind Gründe von Abwesenheiten, Notizen und Zeitsalden. Das PDF weist auf der ersten Seite darauf hin.</p>
            </div>
            {papers.length > 0 && (
              <>
                <h3 className="mt-4 font-medium text-sm">Das liegt nicht in Fairhours. Halte es dazu bereit:</h3>
                <ul className="mt-1 list-disc pl-5 text-sm space-y-1" data-testid="inspection-papers">
                  {papers.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

const SHOWN = 6;

function FindingList({ findings: f, userId }: { findings: Findings; userId: string | null }) {
  const link = (month: string, hash: string, label: ReactNode) => (userId ? <Link key={hash || month} className="underline underline-offset-2 decoration-line hover:decoration-current" href={`/admin/mitarbeiter/${userId}?m=${month}${hash && `#${hash}`}`}>{label}</Link> : <span key={hash || month}>{label}</span>);
  const more = (n: number) => (n > SHOWN ? ` und ${n - SHOWN} weitere` : '');
  const listed = (items: ReactNode[]) => items.slice(0, SHOWN).flatMap((x, i) => (i ? [', ', x] : [x]));
  const days = (label: string, dates: string[]) =>
    dates.length > 0 && (
      <li>
        {label}: {listed(dates.map((d) => link(d.slice(0, 7), d, fmtDate(d))))}
        {more(dates.length)}
      </li>
    );
  return (
    <ul className="mt-1 text-sm space-y-1 tabular-nums">
      {f.open.length > 0 && (
        <li>
          Noch nicht freigegeben: {f.open.flatMap((m, i) => [i ? ', ' : '', link(m, '', monthName(m))])}
        </li>
      )}
      {days('Arbeitstage ohne Eintrag', f.missing)}
      {days('Buchungen ohne Ende', f.unfinished)}
      {days('Pausen ohne Uhrzeit', f.breaks)}
      {f.limits.length > 0 && (
        <li>
          {count(f.limits.length, 'Auffälligkeit', 'Auffälligkeiten')} bei Höchstarbeitszeit, Pausen oder Ruhezeit:
          <ul className="mt-0.5 pl-4 text-muted">
            {f.limits.slice(0, SHOWN).map((v, i) => (
              <li key={i}>
                {link(v.date.slice(0, 7), v.date, fmtDate(v.date))} {v.message}
              </li>
            ))}
            {f.limits.length > SHOWN && <li>{more(f.limits.length).trim()}</li>}
          </ul>
        </li>
      )}
    </ul>
  );
}
