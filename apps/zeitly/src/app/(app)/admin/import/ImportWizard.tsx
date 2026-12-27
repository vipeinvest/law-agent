'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { PlaceSelect, usePlaces } from '@/components/places';
import type { EntryLocation } from '@/domain/types';
import { whileOpen } from '@/components/after-trial';

interface Sheet {
  sheet: string;
  headers: string[];
  rows: string[][];
}
interface Parsed {
  filename: string;
  sheets: Sheet[];
  users: Array<{ id: string; name: string; email: string; personnelNo: string | null }>;
}
type Mapping = { sheet: string; date: number; start: number | null; end: number | null; breakMinutes: number | null; duration: number | null; employee: number | null; note: number | null; project: number | null; defaultUserId: string | null; defaultLocation: EntryLocation };

function guess(headers: string[], ...needles: string[]): number | null {
  const i = headers.findIndex((h) => needles.some((n) => h.toLowerCase().includes(n)));
  return i >= 0 ? i : null;
}

const rows = (n: number) => `${n} ${n === 1 ? 'Zeile' : 'Zeilen'}`;

function ImportWizardOpen() {
  const router = useRouter();
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const places = usePlaces();
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ dryRun: boolean; ok: number; duplicates: number; beforeAccount: string[]; errorCount: number; errors: Array<{ row: number; error: string }>; sample: Array<Record<string, unknown>> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sheet = useMemo(() => parsed?.sheets.find((s) => s.sheet === mapping?.sheet) ?? parsed?.sheets[0], [parsed, mapping]);

  /** Another assignment needs a new preview. */
  function change(m: Mapping) {
    setMapping(m);
    setResult(null);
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
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: parsed.filename, mapping: { ...mapping, dryRun }, rows: sheet.rows }) });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(d.error || 'Fehler');
    setResult(d);
    if (!dryRun) router.refresh();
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
        <h2 className="font-semibold mb-2">1. Datei wählen</h2>
        <p className="text-sm text-muted mb-3">Excel (.xlsx) oder CSV. Eine Zeile pro Tag oder pro Buchung. Datum wird in den Formaten 02.11.2026, 2026-11-02 und Excel-Datum erkannt; Zeiten als 08:30, Dauer als 7:30 oder 7,5.</p>
        <input type="file" aria-label="Datei mit Zeiten" accept=".xlsx,.csv" className="input pt-2" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} disabled={busy} />
        {busy && !parsed && <Spinner className="mt-2" />}
        {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
      </section>

      {parsed && mapping && sheet && (
        <section className="card p-4 sm:p-5">
          <h2 className="font-semibold mb-2">2. Spalten zuordnen</h2>
          <p className="text-sm text-muted mb-3">
            {parsed.filename} · {sheet.rows.length} Datenzeilen
          </p>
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
            {colSelect('date', 'Datum *')}
            {colSelect('start', 'Beginn')}
            {colSelect('end', 'Ende')}
            {colSelect('breakMinutes', 'Pause (min oder h:mm)')}
            {colSelect('duration', 'Dauer (wenn kein Beginn/Ende)')}
            {colSelect('employee', 'Mitarbeiter:in (Name, E-Mail oder Personalnr)')}
            {mapping.employee == null && (
              <Field label="Alle Zeilen gehören zu" htmlFor="imp-user">
                <select id="imp-user" className="input" value={mapping.defaultUserId ?? ''} onChange={(e) => change({ ...mapping, defaultUserId: e.target.value || null })}>
                  <option value="">– bitte wählen –</option>
                  {parsed.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {colSelect('project', 'Projekt (Kürzel oder Name)')}
            {colSelect('note', 'Notiz / Tätigkeit')}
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
            <button className="btn-secondary btn-sm" onClick={() => run(true)} disabled={busy || (mapping.employee == null && !mapping.defaultUserId)}>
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
                  Zeile {e.row}: {e.error}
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
