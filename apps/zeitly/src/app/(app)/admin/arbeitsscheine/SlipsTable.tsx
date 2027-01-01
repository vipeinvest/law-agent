'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FileText, Trash2 } from 'lucide-react';
import { useAfterTrial } from '@/components/after-trial';
import { Badge, Spinner } from '@/components/ui';
import { formatMinutes } from '@/domain/time';
import { fmtDate } from '@/lib/format';

export interface SlipRow {
  id: string;
  no: number;
  date: string;
  by: string;
  customer: string | null;
  project: string | null;
  projectId: string | null;
  done: string;
  material: number;
  minutes: number;
  signed: boolean;
  billedOn: string | null;
  /** Hours on the slip that the time records do not have, or the other way round. */
  booked: number | null;
}

/** The office goes through the slips, writes the invoice and ticks them off. */
export function SlipsTable({ rows, open }: { rows: SlipRow[]; /** Those not billed yet, otherwise all. */ open: boolean }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = rows.filter((r) => picked.has(r.id));
  const billed = chosen.length > 0 && chosen.every((r) => r.billedOn);

  async function send(method: 'PATCH' | 'DELETE', body: object) {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/slips', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(d?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.');
    setPicked(new Set());
    router.refresh();
  }
  const toggle = (id: string) => setPicked((p) => new Set(p.has(id) ? [...p].filter((x) => x !== id) : [...p, id]));
  return (
    <div className="card divide-y divide-line">
      {!over && (
        <div className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={chosen.length === rows.length} onChange={(e) => setPicked(new Set(e.target.checked ? rows.map((r) => r.id) : []))} /> Alle {rows.length} auswählen
          </label>
          <button className="btn-primary btn-sm" disabled={busy || !chosen.length} onClick={() => send('PATCH', { ids: chosen.map((r) => r.id), billed: !billed })}>
            {busy ? <Spinner /> : billed ? 'Doch nicht verrechnet' : chosen.length > 1 ? `${chosen.length} als verrechnet markieren` : 'Als verrechnet markieren'}
          </button>
          {error && <p role="alert" className="text-red-700">{error}</p>}
        </div>
      )}
      <ul className="divide-y divide-line text-sm" data-testid="office-slips">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start gap-3 p-4">
            {!over && <input type="checkbox" className="mt-1" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Arbeitsschein Nr. ${r.no} auswählen`} />}
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <p className="font-medium">{r.customer ?? r.project}</p>
              <p className="text-muted tabular-nums">
                Nr. {r.no}, {fmtDate(r.date)}, {r.by}
                {r.customer && r.project && <>, {r.projectId ? <Link className="text-brand hover:underline" href={`/admin/projekte/${r.projectId}?von=${r.date}&bis=${r.date}`}>{r.project}</Link> : r.project}</>}
              </p>
              {r.done && <p className="mt-1 line-clamp-2 whitespace-pre-line">{r.done}</p>}
              <p className="mt-1 flex flex-wrap items-center gap-2 tabular-nums">
                {r.minutes > 0 && <span>{formatMinutes(r.minutes)} h</span>}
                {r.material > 0 && <span>{r.material} Posten Material</span>}
                {!r.signed && <Badge tone="amber">ohne Unterschrift</Badge>}
                {r.billedOn && !open && <Badge tone="green">verrechnet am {fmtDate(r.billedOn)}</Badge>}
                {r.booked !== null && <Badge tone="amber">{r.booked ? `in den Zeiten stehen ${formatMinutes(r.booked)} h` : 'in den Zeiten steht dazu nichts'}</Badge>}
              </p>
            </div>
            <div className="flex shrink-0 flex-col sm:flex-row items-end gap-1">
              <a className="btn-ghost btn-sm" href={`/api/slips/${r.id}`} target="_blank" rel="noreferrer" aria-label={`Arbeitsschein Nr. ${r.no} als PDF`}>
                <FileText className="w-4 h-4" /> PDF
              </a>
              {!over && !r.billedOn && (
                <button className="btn-ghost btn-sm" disabled={busy} aria-label={`Arbeitsschein Nr. ${r.no} löschen`} onClick={() => confirm(`Arbeitsschein Nr. ${r.no} löschen? Die Unterschrift geht dabei verloren.`) && send('DELETE', { id: r.id })}>
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
