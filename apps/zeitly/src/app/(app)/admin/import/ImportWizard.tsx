'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { PlaceSelect, usePlaces } from '@/components/places';
import type { EntryLocation } from '@/domain/types';
import type { UnreadLine } from '@/domain/read-timesheet';
import { readFiles } from '@/lib/read-files';
import { forget, recall } from '@/lib/tab-memory';
import { listKey, quoted, UNANSWERED, whoIs, type ListAnswers } from '@/domain/person-keys';
import { NewPeople, type Choice } from './NewPeople';
import { fmtDate } from '@/lib/format';
import { whileOpen } from '@/components/after-trial';

interface Sheet {
  sheet: string;
  headers: string[];
  rows: string[][];
}
interface Parsed {
  filename: string;
  sheets: Sheet[];
  /** Read from pasted text: the columns are known then. */
  list?: { from: string; to: string; unread: UnreadLine[]; absent: number };
}
export interface Person {
  id: string;
  name: string;
  email: string | null;
  personnelNo: string | null;
}
type Mapping = { sheet: string; date: number; start: number | null; end: number | null; breakMinutes: number | null; duration: number | null; employee: number | null; note: number | null; project: number | null; defaultUserId: string | null; defaultLocation: EntryLocation };

function guess(headers: string[], ...needles: string[]): number | null {
  const i = headers.findIndex((h) => needles.some((n) => h.toLowerCase().includes(n)));
  return i >= 0 ? i : null;
}

const hhmm = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
const rows = (n: number) => `${n} ${n === 1 ? 'Zeile' : 'Zeilen'}`;

/** `weekly`: hours a new person gets. */
function ImportWizardOpen({ users, today, weekly }: { users: Person[]; today: string; weekly: string }) {
  const router = useRouter();
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const places = usePlaces();
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ dryRun: boolean; ok: number; duplicates: number; beforeAccount: string[]; errorCount: number; errors: Array<{ row: number; error: string }>; sample: Array<Record<string, unknown>> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [month, setMonth] = useState('');
  const [needsMonth, setNeedsMonth] = useState(false);
  /** The list does not tell whose it is: names that may be people, or none at all. */
  const [unclear, setUnclear] = useState<string[] | null>(null);
  const [answers, setAnswers] = useState(UNANSWERED);
  /** Whose a name in the pasted list is, where the company does not have it like this. */
  const [chosen, setChosen] = useState<Record<string, Choice>>({});
  const sheet = useMemo(() => parsed?.sheets.find((s) => s.sheet === mapping?.sheet) ?? parsed?.sheets[0], [parsed, mapping]);

  const names = useMemo(() => (parsed?.list && mapping?.employee != null ? [...new Set(sheet!.rows.map((r) => r[0]))].map((name) => ({ name, who: whoIs(name, users) })) : []), [parsed, mapping?.employee, sheet, users]);
  /** "Mehl" and "Vera" in one list are hardly both Vera Mehl. */
  const taken = (id: string) => names.filter((n) => (n.who.sure ?? n.who.likely) === id).length > 1;
  const choiceOf = ({ name, who }: (typeof names)[number]): Choice => who.sure ?? chosen[listKey(name)] ?? (who.likely && taken(who.likely) ? '' : who.likely) ?? (name && !users.some((u) => listKey(u.name) === listKey(name)) ? 'new' : '');
  const open = names.some((n) => ['new', ''].includes(choiceOf(n)));
  const everybody = names.length > 0 && names.every((n) => choiceOf(n) === 'skip');
  /** The rows as they are sent: in a pasted list with the person instead of the name. */
  const sent = () => {
    if (!names.length) return sheet!.rows;
    const ids = new Map(names.map((n) => [n.name, choiceOf(n)]));
    return sheet!.rows.filter((r) => ids.get(r[0]) !== 'skip').map((r) => [ids.get(r[0])!, ...r.slice(1)]);
  };
  const [rowsSent, setRowsSent] = useState<string[][]>([]);
  /** Lines of a pasted list have no number anybody could look up. */
  const place = (row: number) => ((r) => (parsed?.list && r ? [users.find((u) => u.id === r[0])?.name, r[1]].filter(Boolean).join(', ') : `Zeile ${row}`))(rowsSent[row - 2]);

  /** Another assignment needs a new preview. */
  function change(m: Mapping) {
    setMapping(m);
    setResult(null);
  }

  // the list somebody has checked on the public page before registering
  useEffect(() => {
    const kept = recall<{ text: string; month: string; answers?: ListAnswers }>('list', 720);
    if (!kept) return;
    setText(kept.text);
    setMonth(kept.month);
    void readList(kept.text, kept.month, kept.answers);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the page opens

  const second = useRef<HTMLElement>(null);
  useEffect(() => {
    if (parsed?.list) second.current?.scrollIntoView({ block: 'start' });
  }, [parsed]);

  /** Pasted text is read in the browser; from there on it is a table like that of a file. */
  async function readList(pasted: string, inMonth: string, said = UNANSWERED) {
    setResult(null);
    setParsed(null);
    setUnclear(null);
    setAnswers(said);
    setChosen({});
    if (pasted.split('\n').length > 20_000) return setError('Höchstens 20.000 Zeilen auf einmal. Teile die Liste bitte auf.');
    setBusy(true);
    setError(null);
    const read = await import('@/domain/read-timesheet').then((m) => m.readTimesheet(pasted, today, inMonth || null, said.people)).catch(() => null);
    setBusy(false);
    if (!read) return setError('Keine Verbindung. Bitte nochmals versuchen.');
    setNeedsMonth(read.needsMonth);
    if (!read.shifts.length) return setError(read.needsMonth ? 'In der Liste steht nur der Tag. Bitte den Monat dazu auswählen.' : 'Keine Zeiten gefunden. Jede Zeile braucht ein Datum, einen Beginn und ein Ende.');
    if (read.maybe.length || (read.mixed && !said.one)) return setUnclear(read.maybe);
    const dates = read.shifts.map((s) => s.date).sort();
    setParsed({
      filename: 'Eingefügte Liste',
      sheets: [{ sheet: 'Liste', headers: ['Name', 'Datum', 'Beginn', 'Ende', 'Pause'], rows: read.shifts.map((s) => [s.person, fmtDate(s.date), s.start, s.end, s.breakMinutes ? hhmm(s.breakMinutes) : '']) }],
      list: { from: dates[0], to: dates[dates.length - 1], unread: read.unread, absent: read.absent.length },
    });
    setMapping({ sheet: 'Liste', date: 1, start: 2, end: 3, breakMinutes: 4, duration: null, employee: read.shifts.some((s) => s.person) ? 0 : null, note: null, project: null, defaultUserId: null, defaultLocation: places.standard });
  }

  /** Files with times are read like a pasted list. What has a column for projects, notes or only hours goes the other way. */
  async function choose(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    setUnclear(null);
    setText('');
    setMonth('');
    const got = await readFiles(files, today);
    setBusy(false);
    if (!got) return setError('Keine Verbindung. Bitte nochmals versuchen.');
    if (files.length === 1 && (got.more || !got.text)) return upload(files[0]);
    if (!got.text) return setError(got.error);
    setText(got.text);
    await readList(got.text, '');
    const lost = got.lost.length ? `Nicht übernommen: ${quoted(got.lost)}.${files.length > 1 ? ' Mit diesen Spalten bitte eine Datei nach der anderen wählen.' : ''}` : null;
    if (got.error || lost) setError([got.error, lost].filter(Boolean).join(' '));
  }

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    setResult(null);
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/admin/import', { method: 'POST', body: fd });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(d.error || 'Datei konnte nicht gelesen werden.');
    setParsed(d);
    const h = d.sheets[0].headers as string[];
    setMapping({ sheet: d.sheets[0].sheet, date: guess(h, 'datum', 'date', 'tag') ?? 0, start: guess(h, 'beginn', 'von', 'start', 'kommen'), end: guess(h, 'ende', 'bis', 'end', 'gehen'), breakMinutes: guess(h, 'pause'), duration: guess(h, 'dauer', 'stunden', 'netto', 'summe'), employee: guess(h, 'mitarbeiter', 'name', 'person', 'email', 'e-mail'), note: guess(h, 'notiz', 'bemerk', 'tätigkeit', 'kommentar', 'beschreib'), project: guess(h, 'projekt', 'kostenstelle', 'kunde', 'auftrag'), defaultUserId: null, defaultLocation: places.standard });
  }

  async function run(dryRun: boolean) {
    if (!parsed || !mapping || !sheet) return;
    const rows = sent();
    setRowsSent(rows);
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: parsed.filename, mapping: { ...mapping, dryRun }, rows }) });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(d.error || 'Fehler');
    setResult(d);
    if (dryRun) return;
    if (parsed.list) forget('list');
    router.refresh();
  }

  const colSelect = (key: keyof Mapping, label: string, hint?: string) =>
    sheet && mapping ? (
      <Field label={label} hint={hint} htmlFor={`imp-${key}`}>
        <select id={`imp-${key}`} className="input" value={(mapping[key] as number | null) ?? ''} onChange={(e) => change({ ...mapping, [key]: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">– nicht vorhanden –</option>
          {sheet.headers.map((h, i) => (
            <option key={i} value={i}>
              {h}
            </option>
          ))}
        </select>
      </Field>
    ) : null;

  return (
    <div className="space-y-4">
      <section className="card p-4 sm:p-5">
        <h2 className="font-semibold mb-2">1. Liste einfügen</h2>
        <p className="text-sm text-muted mb-3">In Excel die Zeilen samt Überschriften markieren, kopieren und hier einfügen. Nötig sind Datum, Beginn und Ende, bei mehreren Personen auch der Name.</p>
        <textarea className="input font-mono text-xs min-h-[7rem] whitespace-pre overflow-x-auto" aria-label="Liste mit Zeiten" value={text} onChange={(e) => (setText(e.target.value), setNeedsMonth(false), setUnclear(null), setMonth(''))} placeholder={'Name\tDatum\tBeginn\tEnde\tPause\nAnna Huber\t02.11.2026\t07:00\t16:00\t30'} />
        {needsMonth && (
          <div className="mt-3 max-w-[14rem]">
            <Field label="Monat der Liste" htmlFor="imp-month">
              <input id="imp-month" type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} placeholder="2026-11" pattern="20\d\d-(0[1-9]|1[0-2])" />
            </Field>
          </div>
        )}
        <button className="btn-primary mt-3" onClick={() => readList(text, month)} disabled={busy || !text.trim() || (needsMonth && !month)}>
          Liste lesen
        </button>
        {unclear && (
          <div role="alert" className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2 mt-3">
            {unclear.length ? (
              <>
                <p>In der Liste steht {quoted(unclear)}. Sind das die Leute, deren Zeiten dort stehen?</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  <button className="btn-primary btn-sm" onClick={() => readList(text, month, { ...answers, people: true })}>
                    Ja, das sind Personen
                  </button>
                  <button className="btn-secondary btn-sm" onClick={() => readList(text, month, { ...answers, people: false })}>
                    Nein
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>Dieselben Tage kommen mehrmals vor, und es steht kein Name dazu. Füge bei mehreren Personen eine Spalte „Name“ ein.</p>
                <button className="btn-secondary btn-sm mt-2" onClick={() => readList(text, month, { ...answers, one: true })}>
                  Alles gehört zu einer Person
                </button>
              </>
            )}
          </div>
        )}
        <h3 className="font-semibold text-sm mt-5 mb-1">Oder Dateien wählen</h3>
        <p className="text-sm text-muted mb-3">Excel (.xlsx) oder CSV, auch mehrere auf einmal, zum Beispiel eine pro Person. Alle Blätter werden gelesen. Steht der Name nicht in der Liste, zählt der Name der Datei.</p>
        <input type="file" multiple aria-label="Dateien mit Zeiten" accept=".xlsx,.xlsm,.csv" className="input pt-2" onChange={(e) => (void choose(Array.from(e.target.files ?? [])), (e.target.value = ''))} disabled={busy} />
        {busy && !parsed && <Spinner className="mt-2" />}
        {error && (
          <p role="alert" className="text-sm text-red-700 mt-2">
            {error}
          </p>
        )}
      </section>

      {parsed && mapping && sheet && (
        <section ref={second} className="card p-4 sm:p-5 scroll-mt-20">
          <h2 className="font-semibold mb-2">{parsed.list ? '2. Personen' : '2. Spalten zuordnen'}</h2>
          {parsed.list ? (
            <>
              <p className="text-sm text-muted mb-3">
                {rows(sheet.rows.length)} mit Zeiten, {fmtDate(parsed.list.from)} bis {fmtDate(parsed.list.to)}
              </p>
              {parsed.list.unread.length > 0 && (
                <details className="text-sm text-amber-800 mb-3">
                  <summary className="cursor-pointer">{rows(parsed.list.unread.length)} nicht gelesen</summary>
                  <ul className="text-xs list-disc pl-4 mt-1 max-h-40 overflow-auto">
                    {parsed.list.unread.slice(0, 50).map((u, i) => (
                      <li key={i} className="[overflow-wrap:anywhere]">
                        {u.text}: {u.why}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {parsed.list.absent > 0 && <p className="text-sm text-amber-800 mb-3">{parsed.list.absent === 1 ? 'Ein Tag Urlaub oder Krankenstand steht' : `${parsed.list.absent} Tage Urlaub oder Krankenstand stehen`} in der Liste. Übernommen werden nur Arbeitszeiten, trage Abwesenheiten bitte unter „Abwesenheiten“ ein.</p>}
              <NewPeople
                names={mapping.employee === null ? null : names.filter((n) => !n.who.sure).map((n) => ({ name: n.name, choice: choiceOf(n) }))}
                onChoose={(name, choice) => (setChosen((c) => ({ ...c, [listKey(name)]: choice })), setResult(null))}
                users={users}
                weekly={weekly}
                fromMonthStart={parsed.list.to >= `${today.slice(0, 7)}-01`}
                onCreated={(ids) => mapping.employee === null && change({ ...mapping, defaultUserId: ids[0] })}
              />
            </>
          ) : (
            <p className="text-sm text-muted mb-3">
              {parsed.filename} · {sheet.rows.length} Datenzeilen
            </p>
          )}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {parsed.sheets.length > 1 && (
              <Field label="Tabellenblatt" htmlFor="imp-sheet">
                <select id="imp-sheet" className="input" value={mapping.sheet} onChange={(e) => change({ ...mapping, sheet: e.target.value })}>
                  {parsed.sheets.map((s) => (
                    <option key={s.sheet} value={s.sheet}>
                      {s.sheet} ({s.rows.length})
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!parsed.list && (
              <>
                {colSelect('date', 'Datum *')}
                {colSelect('start', 'Beginn')}
                {colSelect('end', 'Ende')}
                {colSelect('breakMinutes', 'Pause (min oder h:mm)')}
                {colSelect('duration', 'Dauer (wenn kein Beginn/Ende)')}
                {colSelect('employee', 'Mitarbeiter:in (Name, E-Mail oder Personalnr)')}
              </>
            )}
            {mapping.employee == null && (
              <Field label="Alle Zeilen gehören zu" htmlFor="imp-user">
                <select id="imp-user" className="input" value={mapping.defaultUserId ?? ''} onChange={(e) => change({ ...mapping, defaultUserId: e.target.value || null })}>
                  <option value="">– bitte wählen –</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!parsed.list && colSelect('project', 'Projekt (Kürzel oder Name)')}
            {!parsed.list && colSelect('note', 'Notiz / Tätigkeit')}
            <Field label="Arbeitsort für alle Zeilen" htmlFor="imp-loc">
              <PlaceSelect id="imp-loc" value={mapping.defaultLocation} onChange={(defaultLocation) => change({ ...mapping, defaultLocation })} />
            </Field>
          </div>
          <div className="overflow-x-auto mt-4">
            <table className="table text-xs">
              <thead>
                <tr>
                  {sheet.headers.map((h, i) => (
                    <th key={i}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.slice(0, 5).map((r, i) => (
                  <tr key={i}>
                    {sheet.headers.map((_, j) => (
                      <td key={j}>{r[j]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-2 mt-4">
            <button className="btn-secondary btn-sm" onClick={() => run(true)} disabled={busy || open || everybody || (mapping.employee == null && !mapping.defaultUserId)}>
              {busy ? <Spinner /> : '3. Prüfen (Vorschau)'}
            </button>
            <button className="btn-primary btn-sm" onClick={() => run(false)} disabled={busy || !result?.dryRun || result.ok === 0}>
              4. Importieren
            </button>
          </div>
        </section>
      )}

      {result && (
        <section className="card p-4 sm:p-5" data-testid="import-result">
          <h2 className="font-semibold mb-2">{result.dryRun ? 'Vorschau' : 'Ergebnis'}</h2>
          <p className="text-sm">
            {result.dryRun ? `${rows(result.ok)} importierbar` : `${result.ok} ${result.ok === 1 ? 'Buchung' : 'Buchungen'} importiert`}
            {result.duplicates > 0 && ` · ${result.duplicates} schon vorhanden`}
            {result.errorCount > 0 && <span className="text-amber-800"> · {rows(result.errorCount)} mit Problemen</span>}
          </p>
          {result.beforeAccount.length > 0 && (
            <p className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2 mt-2">
              Buchungen vor „Zeiterfassung ab“ ändern das Zeitkonto nicht: {result.beforeAccount.slice(0, 5).join(', ')}
              {result.beforeAccount.length > 5 && ` und ${result.beforeAccount.length - 5} weitere`}. Soll das Konto früher beginnen, ändere das Datum bei der Person.
            </p>
          )}
          {result.duplicates + result.errorCount > 0 && <p className="text-xs text-muted mt-1">Schon vorhandene Buchungen und Zeilen mit Problemen {result.dryRun ? 'werden' : 'wurden'} übersprungen.</p>}
          {result.errorCount > result.errors.length && <p className="text-xs text-muted mt-2">Die ersten {result.errors.length} Zeilen mit Problemen:</p>}
          {result.errors.length > 0 && (
            <ul className="text-xs text-muted mt-2 max-h-40 overflow-auto list-disc pl-4">
              {result.errors.map((e, i) => (
                <li key={i}>
                  {place(e.row)}: {e.error}
                </li>
              ))}
            </ul>
          )}
          {result.sample.length > 0 && (
            <div className="overflow-x-auto mt-3">
              <table className="table text-xs">
                <thead>
                  <tr>
                    <th>Zeile</th>
                    <th>Mitarbeiter</th>
                    <th>Datum</th>
                    <th>Beginn</th>
                    <th>Ende</th>
                    <th>Pause</th>
                    <th>Dauer</th>
                    <th>Notiz</th>
                  </tr>
                </thead>
                <tbody>
                  {result.sample.map((r, i) => (
                    <tr key={i}>
                      <td>{String(r.row)}</td>
                      <td>{String(r.userName)}</td>
                      <td>{String(r.date)}</td>
                      <td>{String(r.start ?? '')}</td>
                      <td>{String(r.end ?? '')}</td>
                      <td>{String(r.breakMinutes ?? '')}</td>
                      <td>{r.durationMinutes != null ? `${Math.floor(Number(r.durationMinutes) / 60)}:${String(Number(r.durationMinutes) % 60).padStart(2, '0')}` : ''}</td>
                      <td>{String(r.note ?? '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export const ImportWizard = whileOpen(ImportWizardOpen);
