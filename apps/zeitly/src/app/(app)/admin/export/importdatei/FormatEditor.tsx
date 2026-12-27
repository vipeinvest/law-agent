'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { Card, Field, Spinner } from '@/components/ui';
import { FILE_COLUMNS, fileFormatSchema, fileLines, SEPARATORS, TEMPLATES, type FileColumn, type FileFormat, type FileRow } from '@/domain/payroll-file';

type Firm = { account: string; name: string; client: string; set: boolean };
const SHOWN = 12;

export function FormatEditor({ initial, isSet, codes, rows, example, firms, month, travelIncluded }: { initial: FileFormat; isSet: boolean; codes: Array<{ key: string; code: string; label: string }>; rows: FileRow[]; example: string; firms: Firm[]; month: string; travelIncluded: boolean }) {
  const router = useRouter();
  const [f, setF] = useState<FileFormat>({ columns: initial.columns, separator: initial.separator, decimal: initial.decimal, header: initial.header, charset: initial.charset, without: initial.without });
  const [numbers, setNumbers] = useState<Record<string, string>>(Object.fromEntries(codes.map((c) => [c.key, c.code])));
  const [client, setClient] = useState<Record<string, string>>(Object.fromEntries(firms.map((x) => [x.account, x.client])));
  const [chosen, setChosen] = useState<string[]>([firms[0].account]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const saved = useRef<Record<string, string>>(Object.fromEntries(codes.map((c) => [c.key, c.code])));

  const change = (patch: Partial<FileFormat>) => (setF({ ...f, ...patch }), setMsg(null));
  const column = (i: number, patch: Partial<FileFormat['columns'][number]>) => change({ columns: f.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const move = (i: number, by: number) => {
    const next = [...f.columns];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    change({ columns: next });
  };
  const usesClient = f.columns.some((c) => c.key === 'client');
  const lines = fileLines({ ...f, client: client[firms[0].account] }, rows.map((r) => (r.key ? { ...r, code: numbers[r.key === 'travelIncluded' ? 'travel' : r.key] ?? r.code } : r)));
  /** Travel that is part of the hours has a mark of its own, so a company that pays it separately keeps it in its file. */
  const mark = (key: string) => (key === 'travel' && travelIncluded ? 'travelIncluded' : key);

  async function save(format: FileFormat | null, accounts: string[]) {
    const checked = format && fileFormatSchema.safeParse(format);
    if (checked && !checked.success) return tell(false, checked.error.issues[0].code === 'custom' ? checked.error.issues[0].message : 'Bitte die Spalten prüfen.');
    const without = usesClient ? accounts.filter((a) => !client[a]?.trim()) : [];
    if (format && without.length) return tell(false, `Bitte die Klientennummer angeben: ${without.map((a) => firms.find((x) => x.account === a)!.name).join(', ')}.`);
    const blank = codes.filter((c) => format && !format.without.includes(mark(c.key)) && !numbers[c.key].trim());
    if (blank.length) return tell(false, `Bitte die Nummer eintragen oder das Häkchen entfernen: ${blank.map((c) => c.label).join(', ')}.`);
    setBusy(true);
    const r = await fetch('/api/export/format', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format, codes: Object.fromEntries(codes.filter((c) => format && numbers[c.key].trim() !== saved.current[c.key]).map((c) => [c.key, numbers[c.key].trim()])), firms: accounts.map((account) => ({ account, client: (client[account] ?? '').trim() })) }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return tell(false, d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    if (!format) {
      router.push(`/admin/export?m=${month}`);
      return router.refresh();
    }
    saved.current = Object.fromEntries(codes.map((c) => [c.key, numbers[c.key].trim()]));
    tell(true, accounts.length === 1 ? 'Gespeichert. Die Datei liegt jetzt beim Export.' : `Gespeichert für ${accounts.length} Firmen. Die Datei liegt jetzt bei jedem Export.`);
    router.refresh();
  }
  function tell(ok: boolean, text: string) {
    setMsg({ ok, text });
    setTimeout(() => said.current?.focus());
  }

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4 min-w-0">
        <Card title="Spalten">
          <div className="flex flex-wrap items-center gap-2 mb-3 text-sm">
            <span className="text-muted">Vorlage:</span>
            {Object.entries(TEMPLATES).map(([name, columns]) => (
              <button key={name} type="button" className="btn-ghost btn-sm border border-line" onClick={() => change({ columns })}>
                {name}
              </button>
            ))}
          </div>
          <ol className="space-y-2" data-testid="file-columns">
            {f.columns.map((c, i) => (
              <li key={i} className="flex items-center gap-1">
                <span className="w-6 shrink-0 text-sm text-muted tabular-nums">{i + 1}</span>
                <select className="input flex-1 min-w-0" aria-label={`Spalte ${i + 1}`} value={c.key} onChange={(e) => column(i, { key: e.target.value as FileColumn, text: undefined })}>
                  {Object.entries(FILE_COLUMNS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                {c.key === 'text' && <input className="input w-24 shrink-0" aria-label={`Text in Spalte ${i + 1}`} placeholder="leer" maxLength={40} value={c.text ?? ''} onChange={(e) => column(i, { text: e.target.value })} />}
                <button type="button" className="btn-ghost btn-sm !px-2" aria-label={`Spalte ${i + 1} nach oben`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button type="button" className="btn-ghost btn-sm !px-2" aria-label={`Spalte ${i + 1} nach unten`} disabled={i === f.columns.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button type="button" className="btn-ghost btn-sm !px-2" aria-label={`Spalte ${i + 1} entfernen`} disabled={f.columns.length === 1} onClick={() => change({ columns: f.columns.filter((_, j) => j !== i) })}>
                  <X className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ol>
          {f.columns.length < 20 && (
            <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => change({ columns: [...f.columns, { key: 'text' }] })}>
              <Plus className="w-4 h-4" /> Spalte
            </button>
          )}
        </Card>

        <Card title="Aufbau">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Trennzeichen" htmlFor="ff-sep">
              <select id="ff-sep" className="input" value={f.separator} onChange={(e) => change({ separator: e.target.value as FileFormat['separator'] })}>
                {Object.entries(SEPARATORS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Kommazahlen" htmlFor="ff-dec">
              <select id="ff-dec" className="input" value={f.decimal} onChange={(e) => change({ decimal: e.target.value as FileFormat['decimal'] })}>
                <option value=",">6,50</option>
                <option value=".">6.50</option>
              </select>
            </Field>
            <Field label="Zeichensatz" htmlFor="ff-set" hint="Stimmen im Lohnprogramm die Umlaute nicht, nimm den anderen.">
              <select id="ff-set" className="input" value={f.charset} onChange={(e) => change({ charset: e.target.value as FileFormat['charset'] })}>
                <option value="windows-1252">Windows (ANSI)</option>
                <option value="utf-8">UTF-8</option>
              </select>
            </Field>
            <label className="flex items-center gap-2 text-sm sm:mt-7 self-start min-h-[44px]">
              <input type="checkbox" checked={f.header} onChange={(e) => change({ header: e.target.checked })} /> Erste Zeile mit den Spaltennamen
            </label>
          </div>
        </Card>

        <Card title="Lohnarten">
          <p className="text-sm text-muted mb-3">Trag die Nummern aus dem Lohnprogramm ein. Ohne Häkchen kommt eine Lohnart nicht in diese Datei. Die Nummern gelten auch für Excel und „Lohnarten (CSV)“.</p>
          <ul className="divide-y divide-line" data-testid="file-codes">
            {codes.map((c) => (
              <li key={c.key} className="py-1.5 flex items-center gap-3 text-sm">
                <label className="flex items-center gap-2 flex-1 min-w-0">
                  <input type="checkbox" checked={!f.without.includes(mark(c.key))} onChange={(e) => change({ without: e.target.checked ? f.without.filter((k) => k !== mark(c.key)) : [...f.without, mark(c.key)] })} />
                  <span className="[overflow-wrap:anywhere]">
                    {c.label}
                    {mark(c.key) === 'travelIncluded' && <span className="text-muted"> · steckt schon in den Stunden</span>}
                  </span>
                </label>
                <input className="input w-24 shrink-0 font-mono" maxLength={20} aria-label={`Nummer für ${c.label}`} value={numbers[c.key]} onChange={(e) => (setNumbers({ ...numbers, [c.key]: e.target.value }), setMsg(null))} />
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="space-y-4 min-w-0 lg:sticky lg:top-4">
        <Card title="So sieht die Datei aus">
          <p className="text-sm text-muted mb-2">{example}</p>
          <pre className="text-xs bg-gray-50 border border-line rounded-lg p-3 overflow-x-auto" tabIndex={0} aria-label="Vorschau der Datei" data-testid="file-preview">
            {lines.slice(0, SHOWN).join('\n').replaceAll('\t', '    ')}
          </pre>
          {lines.length > SHOWN && <p className="text-xs text-muted mt-2">Hier stehen nur die ersten {SHOWN} Zeilen.</p>}
        </Card>

        {(firms.length > 1 || usesClient) && (
          <Card title={firms.length > 1 ? 'Für welche Firmen?' : 'Klientennummer'}>
            {firms.length > 1 ? (
              <>
                <p className="text-sm text-muted mb-2">Spalten und Lohnart-Nummern gelten für alle angehakten Firmen und ersetzen dort die bisherigen.</p>
                <ul className="divide-y divide-line" data-testid="file-firms">
                  {firms.map((x, i) => (
                    <li key={x.account} className="py-1.5 flex items-center gap-3 text-sm">
                      <label className="flex items-center gap-2 flex-1 min-w-0">
                        <input type="checkbox" checked={chosen.includes(x.account)} disabled={i === 0} onChange={(e) => (setChosen(e.target.checked ? [...chosen, x.account] : chosen.filter((a) => a !== x.account)), setMsg(null))} />
                        <span className="[overflow-wrap:anywhere]">
                          {x.name}
                          {i > 0 && x.set && <span className="text-muted"> · hat schon eine</span>}
                        </span>
                      </label>
                      {usesClient && <input className="input w-28 shrink-0" maxLength={20} placeholder="Nummer" aria-label={`Klientennummer von ${x.name}`} value={client[x.account]} onChange={(e) => (setClient({ ...client, [x.account]: e.target.value }), setMsg(null))} />}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Field label="Nummer der Firma im Lohnprogramm" htmlFor="ff-client" hint="Die Lohnverrechnung kennt sie.">
                <input id="ff-client" className="input" maxLength={20} value={client[firms[0].account]} onChange={(e) => (setClient({ ...client, [firms[0].account]: e.target.value }), setMsg(null))} />
              </Field>
            )}
          </Card>
        )}

        {msg && (
          <p ref={said} tabIndex={-1} role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {msg.text}{' '}
            {msg.ok && (
              // loaded anew, so that the page knows the file for sure
              <a className="underline" href={`/admin/export?m=${month}`}>
                Zum Export
              </a>
            )}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => save(f, chosen)}>
            {busy ? <Spinner /> : 'Speichern'}
          </button>
          {isSet && (
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => confirm('Diese Importdatei nicht mehr erstellen? Die Nummern der Lohnarten bleiben.') && save(null, [firms[0].account])}>
              Nicht mehr verwenden
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
