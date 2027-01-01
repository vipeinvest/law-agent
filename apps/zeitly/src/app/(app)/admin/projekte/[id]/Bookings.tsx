'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { useAfterTrial } from '@/components/after-trial';

export interface Booking {
  id: string;
  /** "Mo 7.12.2026" */
  day: string;
  name: string;
  times: string;
  kind: string;
  note: string;
  hours: string;
  /** why it cannot be changed any more */
  fixed: string | null;
}

/** Most bookings one call takes. */
const AT_ONCE = 200;
/** How many are shown first, and how many more each time. */
const PAGE = 200;

/** The bookings with the choice to put some of them on another project; those of closed months are only shown. */
export function Bookings({ bookings, projects, loose }: { bookings: Booking[]; projects: Array<{ id: string; label: string }>; loose: boolean }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const free = bookings.filter((b) => !b.fixed);
  const chosen = free.filter((b) => picked.has(b.id)).map((b) => b.id);
  const all = free.length > 0 && chosen.length === free.length;
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };

  async function assign() {
    setBusy(true);
    setMsg(null);
    let [changed, kept] = [0, 0];
    let error: string | null = null;
    for (let i = 0; i < chosen.length && !error; i += AT_ONCE) {
      const r = await fetch('/api/admin/projects/assign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: target === 'ohne' ? null : target, entryIds: chosen.slice(i, i + AT_ONCE) }) }).catch(() => null);
      const body = await r?.json().catch(() => null);
      if (r?.ok && body) [changed, kept] = [changed + body.changed, kept + body.kept];
      else error = body?.error ?? 'Keine Verbindung. Bitte noch einmal versuchen.';
    }
    setBusy(false);
    setPicked(new Set());
    const done = changed === 1 ? '1 Buchung geändert.' : `${changed} Buchungen geändert.`;
    const stayed = kept ? ` ${kept === 1 ? '1 Buchung blieb' : `${kept} Buchungen blieben`} gleich, weil der Monat inzwischen eingereicht oder abgeschlossen oder die Buchung gelöscht ist.` : '';
    setMsg(error ? { ok: false, text: changed ? `${done} Dann: ${error}` : error } : { ok: !kept, text: done + stayed });
    router.refresh();
  }

  return (
    <>
      {!over && free.length > 0 && projects.length > 0 && (
        <div className="p-4 flex flex-wrap items-end gap-3 border-b border-line">
          <label className="flex items-center gap-2 text-sm min-h-11">
            <input type="checkbox" className="w-5 h-5" checked={all} onChange={() => setPicked(new Set(all ? [] : free.map((b) => b.id)))} />
            Alle {free.length} auswählen
          </label>
          <div className="grow sm:grow-0 sm:w-72 min-w-0">
            <label className="label" htmlFor="target">
              {chosen.length === 1 ? '1 Buchung' : `${chosen.length} Buchungen`} zuordnen zu
            </label>
            <select id="target" className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Projekt wählen</option>
              {!loose && <option value="ohne">Ohne Projekt</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <button className="btn-primary" disabled={busy || !chosen.length || !target} onClick={assign}>
            {busy ? <Spinner /> : 'Zuordnen'}
          </button>
        </div>
      )}
      <p role="status" className={msg ? `px-4 pt-3 text-sm ${msg.ok ? 'text-emerald-700' : 'text-amber-800'}` : 'sr-only'}>
        {msg?.text}
      </p>
      <ul className="divide-y divide-line">
        {bookings.slice(0, shown).map((b) => (
          <li key={b.id}>
            <label className="flex items-start gap-3 px-4 py-3 text-sm">
              {projects.length > 0 && <input type="checkbox" className="w-5 h-5 mt-0.5 shrink-0 disabled:opacity-40" disabled={over || !!b.fixed} checked={!b.fixed && picked.has(b.id)} onChange={() => toggle(b.id)} aria-label={`${b.day}, ${b.name}, ${b.hours}`} />}
              <span className="grow min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">
                  {b.day}, {b.name}
                </span>
                <span className="block text-muted">{[b.times, b.kind].filter(Boolean).join(', ')}</span>
                {b.note && <span className="block">{b.note}</span>}
              </span>
              <span className="shrink-0 text-right tabular-nums font-medium">
                {b.hours}
                {b.fixed && <span className="block text-xs font-normal text-muted">{b.fixed}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {bookings.length > shown && (
        <div className="p-4 border-t border-line text-center">
          <button className="btn-secondary btn-sm" onClick={() => setShown(shown + PAGE)}>
            Weitere anzeigen ({bookings.length - shown})
          </button>
        </div>
      )}
    </>
  );
}
