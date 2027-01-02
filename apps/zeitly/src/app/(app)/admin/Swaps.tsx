'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Spinner } from '@/components/ui';
import { whereOf } from '@/domain/places';
import { fmtDate } from '@/lib/format';
import type { SwapWish } from '@/lib/swaps';
import { whileOpen } from '@/components/after-trial';

/** Shifts two people have agreed to exchange: yes or no. */
function SwapsOpen({ wishes }: { wishes: SwapWish[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!wishes.length && !msg) return null;
  async function decide(w: SwapWish, yes: boolean) {
    const names = w.sides.map((x) => x.person).join(' und ');
    if (!yes && !confirm(`Ablehnen? ${names} behalten ihre Schichten und bekommen eine E-Mail.`)) return;
    setBusy(w.id + yes);
    const r = await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'swap_decide', id: w.id, yes }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(null);
    const done = yes ? `${names} haben getauscht, der Dienstplan ist angepasst.` : `${names} behalten ihre Schichten.`;
    setMsg(!r?.ok ? { ok: false, text: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' } : d.notSent.length ? { ok: false, text: `${done} Keine E-Mail an: ${d.notSent.join(', ')}. Bitte selbst Bescheid geben.` } : { ok: true, text: `${done} Beide bekommen eine E-Mail.` });
    router.refresh();
  }
  return (
    <Card title="Schichten, die zwei tauschen möchten" className="mb-4">
      {msg && (
        <p role="status" className={`text-sm rounded-lg px-3 py-2 mb-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
          {msg.text}
        </p>
      )}
      <ul className="divide-y divide-line text-sm" data-testid="swaps">
        {wishes.map((w) => (
          <li key={w.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-1">
              {w.sides.map((x, i) => (
                <div key={i}>
                  <span className="font-medium">
                    {fmtDate(x.date, { weekday: true, year: false })} {x.start}–{x.end}
                  </span>{' '}
                  <span className="text-muted">
                    · {whereOf(x.location, x.project)} · von {x.person} zu {w.sides[1 - i].person}
                  </span>
                  {w.sides[1 - i].hints.length > 0 && (
                    <span className="block text-amber-800">
                      {w.sides[1 - i].person}: {w.sides[1 - i].hints.join('; ')}
                    </span>
                  )}
                </div>
              ))}
            </div>
            {w.own ? (
              <span className="text-xs text-muted">Das entscheidet jemand anderer.</span>
            ) : (
              <span className="flex gap-2">
                <button className="btn-ghost btn-sm border border-line" onClick={() => decide(w, false)} disabled={busy !== null} aria-label={`Tausch ${w.sides.map((x) => x.person).join(' und ')} ablehnen`}>
                  {busy === `${w.id}false` ? <Spinner /> : 'Ablehnen'}
                </button>
                <button className="btn-secondary btn-sm" onClick={() => decide(w, true)} disabled={busy !== null} aria-label={`Tausch ${w.sides.map((x) => x.person).join(' und ')} freigeben`}>
                  {busy === `${w.id}true` ? <Spinner /> : 'Freigeben'}
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {wishes.length > 0 && <p className="text-xs text-muted mt-2">Die beiden sind sich einig. Bis du entscheidest, bleibt jede Schicht, wo sie ist.</p>}
    </Card>
  );
}

export const Swaps = whileOpen(SwapsOpen);
