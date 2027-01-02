'use client';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { Card, Field } from '@/components/ui';
import { FILE_COLUMNS, SEPARATORS, TEMPLATES, type FileColumn, type FileFormat } from '@/domain/payroll-file';

const SHOWN = 12;

/** Columns, signs and wage types of the file for a payroll program, with the numbers that program uses. */
export function FormatFields({ f, change, codes, numbers, setNumber, mark = (key) => key, note }: { f: FileFormat; change: (patch: Partial<FileFormat>) => void; codes: Array<{ key: string; code: string; label: string }>; numbers: Record<string, string>; setNumber: (key: string, value: string) => void; mark?: (key: string) => string; note: string }) {
  const column = (i: number, patch: Partial<FileFormat['columns'][number]>) => change({ columns: f.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const move = (i: number, by: number) => {
    const next = [...f.columns];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    change({ columns: next });
  };
  const used = codes.filter((c) => !f.without.includes(mark(c.key)) && numbers[c.key].trim());
  const twice = [...new Set(used.map((c) => numbers[c.key].trim()))].map((n) => ({ n, labels: used.filter((c) => numbers[c.key].trim() === n).map((c) => c.label) })).filter((x) => x.labels.length > 1);
  return (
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
        <p className="text-sm text-muted mb-3">{note}</p>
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
              <input className="input w-24 shrink-0 font-mono" maxLength={20} aria-label={`Nummer für ${c.label}`} value={numbers[c.key]} onChange={(e) => setNumber(c.key, e.target.value)} />
            </li>
          ))}
        </ul>
        {twice.map(({ n, labels }) => (
          <p key={n} className="text-sm text-amber-800 mt-3" data-testid="same-number">
            Nummer {n} steht mehrfach: {labels.join(', ')}. Das Lohnprogramm rechnet sie dann gleich ab.
          </p>
        ))}
      </Card>
    </div>
  );
}

export function FilePreview({ lines, example }: { lines: string[]; example: string }) {
  return (
    <Card title="So sieht die Datei aus">
      <p className="text-sm text-muted mb-2">{example}</p>
      <pre className="text-xs bg-gray-50 border border-line rounded-lg p-3 overflow-x-auto" tabIndex={0} aria-label="Vorschau der Datei" data-testid="file-preview">
        {lines.slice(0, SHOWN).join('\n').replaceAll('\t', '    ')}
      </pre>
      {lines.length > SHOWN && <p className="text-xs text-muted mt-2">Hier stehen nur die ersten {SHOWN} Zeilen.</p>}
    </Card>
  );
}
