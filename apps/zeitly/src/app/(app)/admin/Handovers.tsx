'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Card, Spinner } from '@/components/ui';
import { weekStart } from '@/domain/time';
import { whereOf } from '@/domain/places';
import { fmtDate } from '@/lib/format';
import type { HandoverWish } from '@/lib/handover';
import { whileOpen } from '@/components/after-trial';

/** Shifts people would like to give away: find somebody, or say no. */
function HandoversOpen({ wishes }: { wishes: HandoverWish[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!wishes.length && !msg) return null;
  async function decline(w: HandoverWish) {
    if (!confirm(`Ablehnen? Die Schicht am ${fmtDate(w.date, { weekday: true, year: false })} bleibt dann bei ${w.person}, und ${w.person} bekommt eine E-Mail.`)) return;
    setBusy(w.id);
    const r = await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'handover_decline', id: w.id, seen: w.seen }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(null);
    setMsg(!r?.ok ? { ok: false, text: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' } : d.told ? { ok: true, text: `Die Schicht bleibt bei ${d.name}. Die E-Mail dazu ist verschickt.` } : { ok: false, text: `Die Schicht bleibt bei ${d.name}. Es ging keine E-Mail hinaus, bitte selbst Bescheid geben.` });
    router.refresh();
  }
  return (
    <Card title="Schichten, die jemand abgeben möchte" className="mb-4">
      {msg && (
        <p role="status" className={`text-sm rounded-lg px-3 py-2 mb-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
          {msg.text}
        </p>
      )}
      <ul className="divide-y divide-line text-sm" data-testid="handovers">
        {wishes.map((w) => (
          <li key={w.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0">
              <span className="font-medium">
                {fmtDate(w.date, { weekday: true, year: false })} {w.start}–{w.end}
              </span>{' '}
              <span className="text-muted">
                · {whereOf(w.location, w.project)} · {w.person}
                {w.asked > 0 && ` · ${w.asked} gefragt${w.declined ? `, ${w.declined} abgesagt` : ''}`}
              </span>
            </span>
            <span className="flex gap-2">
              {!w.own && (
                <button className="btn-ghost btn-sm border border-line" onClick={() => decline(w)} disabled={busy !== null} aria-label={`${w.person}, ${fmtDate(w.date, { weekday: true, year: false })} ${w.start}: ablehnen`}>
                  {busy === w.id ? <Spinner /> : 'Ablehnen'}
                </button>
              )}
              <Link href={`/admin/dienstplan?w=${weekStart(w.date)}&ersatz=${w.id}`} className="btn-secondary btn-sm">
                Ersatz finden
              </Link>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted mt-2">Bis jemand anderer eingeteilt ist, bleibt die Schicht bei der Person.</p>
    </Card>
  );
}

export const Handovers = whileOpen(HandoversOpen);
