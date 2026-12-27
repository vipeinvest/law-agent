'use client';
import { useEffect, useRef, useState } from 'react';
import { FilePreview, FormatFields } from '@/components/FormatFields';
import { Card, Field } from '@/components/ui';
import { DEFAULT_FORMAT, fileFormatSchema, fileLines, importFile, type FileFormat, type FileRow } from '@/domain/payroll-file';
import { dropTried, keepTried, triedFormat } from '@/lib/tried-format';

type Code = { key: string; code: string; label: string };

/** Makes the import file of an invented month in the browser, with the columns and numbers of the visitor. */
export function TryFile({ months, codes, people }: { months: Array<{ key: string; label: string; rows: FileRow[] }>; codes: Code[]; people: Array<{ pn: string; name: string }> }) {
  const [f, setF] = useState<FileFormat>(DEFAULT_FORMAT);
  const [numbers, setNumbers] = useState<Record<string, string>>(Object.fromEntries(codes.map((c) => [c.key, c.code])));
  const [pns, setPns] = useState<Record<string, string>>(Object.fromEntries(people.map((p) => [p.pn, p.pn])));
  const [client, setClient] = useState('');
  const [month, setMonth] = useState(months[0].key);
  const [kept, setKept] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const t = triedFormat();
    if (!t) return;
    setF(t.format);
    setNumbers((n) => ({ ...n, ...t.codes }));
    setKept(true);
  }, []);

  const change = (patch: Partial<FileFormat>) => (setF({ ...f, ...patch }), setMsg(null));
  const usesClient = f.columns.some((c) => c.key === 'client');
  const rows = months.find((m) => m.key === month)!.rows.map((r) => ({ ...r, code: numbers[r.key!].trim(), pn: pns[r.pn].trim() }));
  const file = { ...f, client: client.trim() };

  function problem(): string | null {
    const checked = fileFormatSchema.safeParse(f);
    if (!checked.success) return checked.error.issues[0].code === 'custom' ? checked.error.issues[0].message : 'Bitte die Spalten prüfen.';
    const blank = codes.filter((c) => !f.without.includes(c.key) && !numbers[c.key].trim());
    if (blank.length) return `Bitte die Nummer eintragen oder das Häkchen entfernen: ${blank.map((c) => c.label).join(', ')}.`;
    const nobody = people.filter((p) => !pns[p.pn].trim());
    if (nobody.length) return `Bitte die Personalnummer eintragen: ${nobody.map((p) => p.name).join(', ')}.`;
    return usesClient && !client.trim() ? 'Bitte die Klientennummer deines Testklienten eintragen.' : null;
  }
  function tell(ok: boolean, text: string) {
    setMsg({ ok, text });
    setTimeout(() => said.current?.focus());
  }
  function download() {
    const wrong = problem();
    if (wrong) return tell(false, wrong);
    const url = URL.createObjectURL(new Blob([importFile(file, rows)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `Lohnarten_Muster_${month}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setMsg(null);
  }
  function keep() {
    const wrong = problem();
    if (wrong) return tell(false, wrong);
    if (!keepTried({ format: f, codes: numbers })) return tell(false, 'Dieser Browser lässt kein Speichern zu.');
    setKept(true);
    tell(true, 'Gemerkt. Richtest du später in diesem Browser die Importdatei für einen Klienten ein, kannst du Spalten und Nummern übernehmen.');
  }

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <FormatFields f={f} change={change} codes={codes} numbers={numbers} setNumber={(key, value) => (setNumbers({ ...numbers, [key]: value }), setMsg(null))} note="Trag die Nummern aus deinem Lohnprogramm ein. Ohne Häkchen kommt eine Lohnart nicht in die Datei." />
      <div className="space-y-4 min-w-0 lg:self-stretch">
        <Card title="Dein Testklient">
          <p className="text-sm text-muted mb-3">Nimm einen Klienten, den du nur zum Testen angelegt hast, und Personalnummern, die es dort gibt.</p>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Monat" htmlFor="tf-month">
              <select id="tf-month" className="input" value={month} onChange={(e) => (setMonth(e.target.value), setMsg(null))}>
                {months.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            {usesClient && (
              <Field label="Klientennummer" htmlFor="tf-client">
                <input id="tf-client" className="input" maxLength={20} value={client} onChange={(e) => (setClient(e.target.value), setMsg(null))} />
              </Field>
            )}
          </div>
          <ul className="mt-3 divide-y divide-line" data-testid="try-people">
            {people.map((p) => (
              <li key={p.pn} className="py-1.5 flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                <input className="input w-28 shrink-0 font-mono" maxLength={20} aria-label={`Personalnummer von ${p.name}`} value={pns[p.pn]} onChange={(e) => (setPns({ ...pns, [p.pn]: e.target.value }), setMsg(null))} />
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4 lg:sticky lg:top-4">
          <FilePreview lines={fileLines(file, rows)} example="Vier erfundene Personen einer Tischlerei, gerechnet wie ein echter Monat" />
          {msg && (
            <p ref={said} tabIndex={-1} role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
              {msg.text}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={download}>
              Importdatei herunterladen
            </button>
            <button type="button" className="btn-ghost border border-line bg-white" onClick={keep}>
              In diesem Browser merken
            </button>
            {kept && (
              <button type="button" className="btn-ghost" onClick={() => (dropTried(), setKept(false), tell(true, 'Gelöscht. In diesem Browser ist nichts mehr gespeichert.'))}>
                Gemerktes löschen
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
