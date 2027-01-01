'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Field, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';
import { fmtAmount } from '@/domain/pay-items';
import { fmtH } from '@/lib/format';
import type { ListedProject } from '@/lib/project-import';

const price = (p: ListedProject) => (p.fixedPrice !== null ? `${fmtAmount(p.fixedPrice, 'eur')} Festpreis` : p.monthlyPrice !== null ? `${fmtAmount(p.monthlyPrice, 'eur')} im Monat` : p.rate !== null ? `${fmtAmount(p.rate, 'eur')} je Stunde` : '–');
const count = (n: number) => (n === 1 ? '1 Projekt' : `${n} Projekte`);

/** Objects or projects from Excel: pasted, shown, then created together. */
function ProjectListOpen({ done }: { done: () => void }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<ListedProject[] | null>(null);
  const [unused, setUnused] = useState<string[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [made, setMade] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const shown = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (rows) shown.current?.focus();
  }, [rows]);
  async function send(dryRun: boolean) {
    setBusy(true);
    setErr(null);
    const res = await fetch('/api/admin/projects/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, dryRun }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !d) return setErr(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    const got: ListedProject[] = d.rows;
    setUnused(d.unused ?? []);
    setSkipped(d.skipped ?? []);
    setMade(dryRun ? 0 : d.created);
    if (dryRun) return setRows(got);
    router.refresh();
    // what was unclear is still to be put right
    if (!got.some((r) => r.state === 'problem')) return done();
    setRows(got.map((r) => (r.state === 'new' ? { ...r, state: 'exists' } : r)));
  }
  const fresh = rows?.filter((r) => r.state === 'new').length ?? 0;
  const unclear = rows?.filter((r) => r.state === 'problem').length ?? 0;
  const there = (rows?.length ?? 0) - fresh - unclear;
  return (
    <div className="mt-4 space-y-3">
      <Field label="Liste aus Excel" htmlFor="p-list" hint="Die Zeilen samt Überschriften kopieren, z. B. Nummer, Objekt, Kunde, Honorar oder Stundensatz, Stundenbudget. Oder nur Namen untereinander.">
        <textarea
          id="p-list"
          className="input min-h-32 font-mono text-sm"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setRows(null);
            setMade(0);
          }}
        />
      </Field>
      {!rows && (
        <button className="btn-primary btn-sm" onClick={() => send(true)} disabled={busy || !text.trim()}>
          {busy ? <Spinner /> : 'Vorschau'}
        </button>
      )}
      {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      {rows && (
        <>
          <p ref={shown} tabIndex={-1} className="text-sm font-medium outline-none" data-testid="project-list-summary">
            {[made > 0 ? `${count(made)} angelegt` : `${count(fresh)} neu`, there - made > 0 && `${there - made} schon da`, unclear > 0 && `${unclear} unklar, bitte oben in der Liste ausbessern`].filter(Boolean).join(', ')}
          </p>
          {unused.length > 0 && <p className="text-sm text-amber-800">Nicht übernommen: {unused.map((h) => `„${h}“`).join(', ')}. Gelesen werden Nummer, Name, Kunde, Kostenstelle, Stundensatz, Honorar für das ganze Projekt, Stundenbudget und bisherige Stunden oder Pauschale und Stunden pro Monat, alles netto.</p>}
          {skipped.length > 0 && <p className="text-sm text-muted">Als Summe ausgelassen: {skipped.map((h) => `„${h}“`).join(', ')}</p>}
          <ul className="divide-y divide-line text-sm border-y border-line max-h-96 overflow-y-auto">
            {rows.map((r) => (
              <li key={r.row} className="py-2 flex items-start justify-between gap-3">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{r.name || `Zeile ${r.row}`}</span>
                  <span className="block text-xs text-muted">{[r.code, r.customer, r.plannedMinutes !== null && `${fmtH(r.plannedMinutes)} im Monat kalkuliert`, r.budgetMinutes !== null && `${fmtH(r.budgetMinutes)} Budget`, r.priorMinutes !== null && `${fmtH(r.priorMinutes)} bisher`].filter(Boolean).join(', ')}</span>
                  {r.message && <span className={`block text-xs ${r.state === 'problem' ? 'text-red-700' : 'text-muted'}`}>{r.message}</span>}
                </span>
                <span className="shrink-0 text-right">
                  <Badge tone={r.state === 'new' ? 'green' : r.state === 'problem' ? 'red' : 'gray'}>{r.state === 'new' ? 'neu' : r.state === 'problem' ? 'unklar' : 'schon da'}</Badge>
                  <span className="block text-xs text-muted mt-1 tabular-nums">{price(r)}</span>
                </span>
              </li>
            ))}
          </ul>
          {fresh > 0 && (
            <button className="btn-primary btn-sm" onClick={() => send(false)} disabled={busy}>
              {busy ? <Spinner /> : `${count(fresh)} anlegen`}
            </button>
          )}
        </>
      )}
    </div>
  );
}
export const ProjectList = whileOpen(ProjectListOpen);
