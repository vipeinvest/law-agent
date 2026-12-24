'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import { fmtDate, fmtH, fmtNumber } from '@/lib/format';
import type { StaffColumns, StaffField, StaffResult } from '@/lib/staff-import';

interface Table {
  headers: string[];
  rows: string[][];
}

const FIELDS: Array<[StaffField, string]> = [
  ['name', 'Name *'],
  ['firstName', 'Vorname'],
  ['lastName', 'Nachname'],
  ['email', 'E-Mail'],
  ['personnelNo', 'Personalnummer'],
  ['weeklyHours', 'Wochenstunden'],
  ['startDate', 'Eintritt'],
  ['vacationDays', 'Urlaubstage im Jahr'],
  ['vacationLeft', 'Resturlaub (mit heurigem Anspruch)'],
  ['balance', 'Startsaldo (Stunden)'],
];
const people = (n: number) => `${n} ${n === 1 ? 'Person' : 'Personen'}`;

export function StaffImport({ weekly }: { weekly: string }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [table, setTable] = useState<Table | null>(null);
  const [columns, setColumns] = useState<StaffColumns>({});
  const [result, setResult] = useState<StaffResult | null>(null);
  const [invite, setInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send<T>(body: object | FormData): Promise<T | null> {
    setBusy(true);
    setError(null);
    const form = body instanceof FormData;
    const res = await fetch('/api/admin/users/import', { method: 'POST', ...(form ? {} : { headers: { 'content-type': 'application/json' } }), body: form ? body : JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (res?.ok && d) return d;
    setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    return null;
  }
  async function read(body: object | FormData) {
    const d = await send<{ table: Table; columns: StaffColumns }>(body);
    if (d) await check(d.table, d.columns);
  }
  async function check(t: Table, c: StaffColumns) {
    setTable(t);
    setColumns(c);
    setResult(null);
    if (c.name == null && c.lastName == null) return setError('Bitte die Spalte für den Namen auswählen.');
    setResult(await send<StaffResult>({ table: t, columns: c, dryRun: true }));
  }
  async function save() {
    const d = await send<StaffResult>({ table, columns, dryRun: false, invite });
    if (!d) return;
    setResult(d);
    router.refresh();
  }

  const count = (state: string) => result?.rows.filter((r) => r.state === state).length ?? 0;
  const done = result && !result.dryRun;
  return (
    <div className="space-y-4">
      {!done && (
        <Card title="1. Liste einfügen">
          <p className="text-sm text-muted mb-3">In Excel die Zeilen samt Überschriften markieren, kopieren und hier einfügen. Nötig ist nur der Name. Wer keine E-Mail-Adresse hat, stempelt am gemeinsamen Tablet. Personalnummer, Wochenstunden, Eintritt, Urlaubstage und Startsaldo werden erkannt, wenn es sie gibt.</p>
          <textarea className="input font-mono text-xs min-h-[7rem]" aria-label="Mitarbeiterliste" value={text} onChange={(e) => setText(e.target.value)} placeholder={'Name\tE-Mail\tWochenstunden\tEintritt\nAnna Huber\tanna@firma.at\t38,5\t01.09.2020'} />
          <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <button className="btn-primary" onClick={() => read({ text })} disabled={busy || !text.trim()}>
              {busy ? <Spinner /> : 'Vorschau'}
            </button>
            <label className="text-sm flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
              <span className="shrink-0">oder Datei (.xlsx, .csv)</span>
              <input
                type="file"
                accept=".xlsx,.csv"
                className="input pt-2 min-w-0"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const fd = new FormData();
                  fd.append('file', file);
                  read(fd);
                }}
              />
            </label>
          </div>
        </Card>
      )}
      {error && (
        <p role="alert" className="text-sm rounded-lg px-3 py-2 bg-red-50 text-red-800">
          {error}
        </p>
      )}

      {table && !done && (
        <Card title="2. Spalten prüfen">
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {FIELDS.map(([f, label]) => (
              <Field key={f} label={label} htmlFor={`col-${f}`}>
                <select id={`col-${f}`} className="input" disabled={busy} value={columns[f] ?? ''} onChange={(e) => check(table, { ...columns, [f]: e.target.value === '' ? null : Number(e.target.value) })}>
                  <option value="">– nicht vorhanden –</option>
                  {table.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
        </Card>
      )}

      {result && (
        <Card title={done ? 'Fertig' : '3. Vorschau'}>
          <p className="text-sm" data-testid="staff-summary">
            {done ? `${people(result.created)} angelegt` : `${people(count('new'))} neu`}
            {count('exists') > 0 && ` · ${count('exists')} schon vorhanden`}
            {count('error') > 0 && <span className="text-amber-800"> · {count('error')} mit Problemen</span>}
            {result.invited > 0 && ` · ${result.invited} eingeladen`}
          </p>
          {result.notSent.length > 0 && <p className="text-sm text-red-700 mt-1">Einladung nicht gesendet an: {result.notSent.join(', ')}. Füge die Liste nochmals ein, um es erneut zu versuchen.</p>}
          {!done && <p className="text-xs text-muted mt-1">Wo nichts steht, gelten {weekly} pro Woche und 25 Urlaubstage, der Eintritt bleibt offen. Das Zeitkonto beginnt heute mit dem Startsaldo.{result.rows.some((r) => r.vacationLeft !== null) && ' Der Resturlaub gilt als Stand am Ersten dieses Monats, bei späterem Eintritt am Ersten des Eintrittsmonats.'} Vorhandene Personen und Zeilen mit Problemen bleiben unverändert.</p>}
          <div className="overflow-x-auto mt-3">
            <table className="table text-sm min-w-[640px]">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Nr.</th>
                  <th className="text-right">Woche</th>
                  <th>Eintritt</th>
                  <th className="text-right">Urlaub</th>
                  <th className="text-right">Saldo</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.row}>
                    <td>
                      <div className="font-medium">{r.name || '–'}</div>
                      <div className="text-xs text-muted">{r.email || (r.state === 'error' ? '–' : 'ohne E-Mail, stempelt am Tablet')}</div>
                      {r.error && (
                        <div className="text-xs text-red-700">
                          Zeile {r.row}: {r.error}
                        </div>
                      )}
                    </td>
                    <td>{r.personnelNo ?? '–'}</td>
                    <td className="text-right tabular-nums">{r.state === 'new' ? fmtH(r.weeklyMinutes) : '–'}</td>
                    <td className="tabular-nums">{r.state === 'new' ? (r.startDate ? fmtDate(r.startDate) : 'offen') : '–'}</td>
                    <td className="text-right tabular-nums">{r.state === 'new' ? fmtNumber(r.vacationDays) : '–'}
                      {r.vacationLeft !== null && r.state === 'new' && <div className="text-xs text-muted">{fmtNumber(r.vacationLeft)} offen</div>}
                    </td>
                    <td className="text-right tabular-nums">{r.state === 'new' ? fmtH(r.openingBalanceMinutes, true) : '–'}</td>
                    <td>{r.state === 'error' ? <Badge tone="red">Problem</Badge> : r.state === 'exists' ? <Badge tone="gray">vorhanden</Badge> : <Badge tone="green">{done ? 'angelegt' : 'neu'}</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {done ? (
            <div className="mt-4 flex gap-2">
              <Link href="/admin/mitarbeiter" className="btn-primary">
                Zur Mitarbeiterliste
              </Link>
              {result.rows.some((r) => r.state === 'new' && !r.email) && (
                <Link href="/admin/stempeluhr" className="btn-secondary">
                  PINs fürs Tablet vergeben
                </Link>
              )}
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {result.invitable > 0 && <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={invite} onChange={(e) => setInvite(e.target.checked)} />
                <span>
                  Einladung gleich per E-Mail senden ({people(result.invitable)})
                  <span className="block text-xs text-muted">Ohne Haken bekommt niemand eine Mail. Du kannst später unter „Mitarbeiter“ alle auf einmal einladen.</span>
                </span>
              </label>}
              <button className="btn-primary" onClick={save} disabled={busy || (count('new') === 0 && !(invite && result.invitable > 0))}>
                {busy ? <Spinner /> : count('new') > 0 ? `${people(count('new'))} anlegen` : 'Einladen'}
              </button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
