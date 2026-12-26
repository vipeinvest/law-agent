'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { Download } from 'lucide-react';
import { Field, Spinner } from '@/components/ui';

export interface InspectionChoice {
  from: string;
  to: string;
  /** Empty = everybody */
  userIds: string[];
}
const search = (c: InspectionChoice, name: { from: string; to: string; user: string }) => new URLSearchParams([[name.from, c.from], [name.to, c.to], ...c.userIds.map((id) => [name.user, id])]).toString();
const keyOf = (c: InspectionChoice) => [c.from, c.to, ...c.userIds].join();
const isMonth = (v: string) => /^20\d\d-(0[1-9]|1[0-2])$/.test(v);

/** Period and people of the folder, and the download. Every choice reloads the check below. */
export function InspectionPanel({ choice, presets, latest, people, sheets, problem }: { choice: InspectionChoice; presets: Array<{ label: string; from: string; to: string }>; /** The running month */ latest: string; people: Array<{ id: string; name: string }>; /** Null when there is nothing to download */ sheets: string | null; /** Why not */ problem: string | null }) {
  const router = useRouter();
  const [loading, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // what the person has set; the page below belongs to `choice` and follows
  const [draft, setDraft] = useState(choice);
  const [open, setOpen] = useState(choice.userIds.length > 0);
  const typing = useRef<ReturnType<typeof setTimeout>>();
  const shown = keyOf(choice);
  const asked = useRef(shown);
  const { userIds: picked } = draft;
  // once nothing loads any more the fields show what is on the page, also after going back in the browser
  useEffect(() => {
    if (loading) return;
    clearTimeout(typing.current);
    const [from, to, ...userIds] = shown.split(',');
    asked.current = shown;
    setDraft({ from, to, userIds });
  }, [shown, loading]);
  useEffect(() => () => clearTimeout(typing.current), []);

  const go = (change: Partial<InspectionChoice>) => {
    clearTimeout(typing.current);
    const next = { ...draft, ...change };
    setDraft(next);
    if (keyOf(next) === asked.current) return;
    asked.current = keyOf(next);
    setError(null);
    startTransition(() => router.push(`/admin/export/pruefmappe?${search(next, { from: 'von', to: 'bis', user: 'p' })}`, { scroll: false }));
  };
  const pick = (userIds: string[]) => go({ userIds });
  /** Keys change a month step by step, so the page waits until nothing follows. */
  const type = (key: 'from' | 'to', value: string) => {
    const next = { ...draft, [key]: value };
    setDraft(next);
    clearTimeout(typing.current);
    if (isMonth(value)) typing.current = setTimeout(() => settle(next, key), 900);
  };
  const settle = (r: { from: string; to: string }, changed: 'from' | 'to') => {
    if (!isMonth(r[changed])) return go({ from: choice.from, to: choice.to });
    go(r.from > r.to ? { from: r[changed], to: r[changed] } : { from: r.from, to: r.to });
  };

  const waiting = loading || keyOf(draft) !== shown;
  const typed = isMonth(draft.from) && isMonth(draft.to);
  const ready = !!sheets && !busy && !waiting;
  async function download() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/export/inspection?${search(choice, { from: 'from', to: 'to', user: 'userId' })}`).catch(() => null);
    const pdf = r?.ok ? await r.blob().catch(() => null) : null;
    if (!pdf) {
      const d = await r?.json().catch(() => null);
      setError(d?.error || 'Nicht erstellt: Keine Verbindung.');
      return setBusy(false);
    }
    const url = URL.createObjectURL(pdf);
    const a = document.createElement('a');
    a.href = url;
    a.download = /filename="([^"]+)"/.exec(r!.headers.get('content-disposition') ?? '')?.[1] ?? 'Pruefmappe.pdf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setBusy(false);
  }

  return (
    <section className="card p-4 sm:p-5">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Zeitraum">
        {presets.map((p) => {
          const active = p.from === choice.from && p.to === choice.to;
          return (
            <button key={p.label} type="button" aria-pressed={active} className={clsx('tab', active && 'tab-active')} onClick={() => go({ from: p.from, to: p.to })}>
              {p.label}
            </button>
          );
        })}
      </div>
      <div className="mt-3 grid grid-cols-1 min-[400px]:grid-cols-2 gap-3 max-w-md">
        <Field label="Von" htmlFor="i-from">
          <input id="i-from" type="month" className="input" max={latest} value={draft.from} onChange={(e) => type('from', e.target.value)} onBlur={() => settle(draft, 'from')} />
        </Field>
        <Field label="Bis" htmlFor="i-to">
          <input id="i-to" type="month" className="input" max={latest} value={draft.to} onChange={(e) => type('to', e.target.value)} onBlur={() => settle(draft, 'to')} />
        </Field>
      </div>
      {(people.length > 1 || picked.length > 0) && (
        <details className="mt-3" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer text-sm font-medium py-1">{picked.length ? `${picked.length} von ${people.length} Personen` : `Alle ${people.length} Personen`}</summary>
          <p className="text-sm text-muted mt-1">Nur bestimmte Personen? Hake sie an. Ohne Auswahl sind alle dabei.</p>
          <ul className="mt-2 grid sm:grid-cols-2 lg:grid-cols-3 gap-x-4 max-h-72 overflow-auto">
            {people.map((p) => (
              <li key={p.id}>
                <label className="flex items-center gap-2 py-1.5 text-sm">
                  <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => pick(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))} /> <span className="min-w-0 truncate">{p.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {picked.length > 0 && (
            <button type="button" className="btn-ghost btn-sm mt-1" onClick={() => pick([])}>
              Alle Personen
            </button>
          )}
        </details>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className={clsx('btn-primary', !ready && 'opacity-60 cursor-not-allowed')} onClick={download} aria-disabled={!ready} aria-describedby="i-status">
          {busy || (waiting && typed) ? <Spinner /> : <Download className="w-4 h-4" />} Prüfmappe herunterladen
        </button>
        <span id="i-status" role="status" className={clsx('text-sm', problem && !waiting ? 'rounded-lg bg-amber-50 text-amber-800 p-3' : 'text-muted')}>
          {busy ? 'Wird erstellt …' : !typed ? 'Bitte Monat und Jahr angeben.' : waiting ? 'Wird geprüft …' : (problem ?? sheets)}
        </span>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}
