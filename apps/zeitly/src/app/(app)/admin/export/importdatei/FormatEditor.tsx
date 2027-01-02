'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { triedFormat, type TriedFormat } from '@/lib/tried-format';
import { FilePreview, FormatFields } from '@/components/FormatFields';
import { Card, Field, Spinner } from '@/components/ui';
import { fileFormatSchema, fileLines, type FileFormat, type FileRow } from '@/domain/payroll-file';

type Firm = { account: string; name: string; client: string; set: boolean };

export function FormatEditor({ initial, isSet, codes, rows, example, firms, month, travelIncluded }: { initial: FileFormat; isSet: boolean; codes: Array<{ key: string; code: string; label: string }>; rows: FileRow[]; example: string; firms: Firm[]; month: string; travelIncluded: boolean }) {
  const router = useRouter();
  const [f, setF] = useState<FileFormat>({ columns: initial.columns, separator: initial.separator, decimal: initial.decimal, header: initial.header, charset: initial.charset, without: initial.without });
  const [numbers, setNumbers] = useState<Record<string, string>>(Object.fromEntries(codes.map((c) => [c.key, c.code])));
  const [client, setClient] = useState<Record<string, string>>(Object.fromEntries(firms.map((x) => [x.account, x.client])));
  const [chosen, setChosen] = useState<string[]>([firms[0].account]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const [tried, setTried] = useState<TriedFormat | null>(null);
  const [adopted, setAdopted] = useState(false);
  useEffect(() => setTried(isSet ? null : triedFormat()), [isSet]);
  const saved = useRef<Record<string, string>>(Object.fromEntries(codes.map((c) => [c.key, c.code])));

  const change = (patch: Partial<FileFormat>) => (setF({ ...f, ...patch }), setMsg(null));
  const usesClient = f.columns.some((c) => c.key === 'client');
  const lines = fileLines({ ...f, client: client[firms[0].account] }, rows.map((r) => (r.key ? { ...r, code: numbers[r.key === 'travelIncluded' ? 'travel' : r.key] ?? r.code } : r)));
  /** Travel that is part of the hours has a mark of its own, so a company that pays it separately keeps it in its file. */
  const mark = (key: string) => (key === 'travel' && travelIncluded ? 'travelIncluded' : key);

  /** What this browser kept from the public page; wage types that page does not show or that were left out there keep their number. */
  function adopt({ format, codes: tried }: TriedFormat) {
    change({ ...format, without: [...new Set([...f.without, ...format.without])].filter((k) => k === 'travelIncluded' || (codes.some((c) => c.key === k) && (!(k in tried) || format.without.includes(k)))) });
    setNumbers({ ...numbers, ...Object.fromEntries(Object.entries(tried).filter(([k, code]) => k in numbers && code.trim() && !format.without.includes(k))) });
    setTried(null);
    setAdopted(true);
  }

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
    setAdopted(false);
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
    <>
      {tried && (
        <div className="card p-3 mb-4 flex flex-wrap items-center gap-2 text-sm" data-testid="tried-format">
          <p className="flex-1 min-w-[14rem]">In diesem Browser sind Spalten und Nummern gemerkt, die du schon mit dem Lohnprogramm ausprobiert hast.</p>
          <button type="button" className="btn-secondary btn-sm" onClick={() => adopt(tried)}>
            Übernehmen
          </button>
        </div>
      )}
      {adopted && (
        <p className="card p-3 mb-4 text-sm" role="status" data-testid="adopted-format">
          Übernommen, aber noch nicht gespeichert. Alle anderen Lohnarten haben ihre bisherige Nummer, bitte schau sie noch durch. Die Nummer für Kilometergeld steht in den Einstellungen bei den Fahrten, die für Prämien gibst du beim Eintragen an.
        </p>
      )}
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <FormatFields
          f={f}
          change={change}
          codes={codes}
          numbers={numbers}
          setNumber={(key, value) => (setNumbers({ ...numbers, [key]: value }), setMsg(null))}
          mark={mark}
          note="Trag die Nummern aus dem Lohnprogramm ein. Ohne Häkchen kommt eine Lohnart nicht in diese Datei. Die Nummern gelten auch für Excel und „Lohnarten (CSV)“."
        />

        <div className="space-y-4 min-w-0 lg:sticky lg:top-4">
          <FilePreview lines={lines} example={example} />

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
    </>
  );
}
