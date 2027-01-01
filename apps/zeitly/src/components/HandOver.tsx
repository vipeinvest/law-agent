'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import type { HandoverResult, HandoverView } from '@/lib/handover';
import { whileOpen } from '@/components/after-trial';

/** Giving away an own shift: ask for it, see how it stands, keep it after all. */
function HandOverOpen({ shiftId, label, view, times }: { /** shown where several shifts stand together */ times?: string; shiftId: string; /** which shift, for screen readers */ label: string; view: HandoverView }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  async function send(method: 'POST' | 'DELETE') {
    if (method === 'POST' && !confirm(view.team ? t('Diese Schicht abgeben? Deine Führungskraft bekommt eine E-Mail, und passende Kolleg:innen werden gleich gefragt. Wer zuerst zusagt, hat die Schicht sofort. Bis dahin bleibt sie bei dir.') : t('Diese Schicht abgeben? Deine Führungskraft bekommt eine E-Mail. Bis jemand anderer eingeteilt ist, bleibt die Schicht bei dir.'))) return;
    setBusy(true);
    setMsg(null);
    const r = await fetch(`/api/shift-handovers/${shiftId}`, { method }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as (HandoverResult & { error?: string }) | null;
    setBusy(false);
    if (!r?.ok) setMsg(t.msg(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')));
    else if (method === 'POST' && d?.told === false) setMsg(t('Die E-Mail an deine Führungskraft ist nicht hinausgegangen. Bitte sag selbst Bescheid.'));
    router.refresh();
  }
  const can = view.state === 'can';
  // a quiet link while there is nothing to say: most shifts stay where they are
  return (
    <div className={clsx('flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs', (!can || msg) && 'w-full')} data-testid="handover">
      <span className={clsx('min-w-0 text-ink empty:hidden', (!can || msg) && 'flex-1')} role="status">
        {times && !can && `${times}: `}
        {view.state === 'open' && t('Du möchtest diese Schicht abgeben. Bis jemand anderer eingeteilt ist, bleibt sie bei dir.')}
        {view.state === 'open' && view.asked > 0 && ` ${t('Gefragt: {asked}, abgesagt: {declined}.', { asked: view.asked, declined: view.declined })}`}
        {view.state === 'declined' && t('Abgeben geht hier leider nicht. Bitte sprich mit deiner Führungskraft.')}
        {msg && <span className="block text-red-700">{msg}</span>}
      </span>
      {view.state !== 'declined' && (
        <button className={can ? 'underline underline-offset-2 py-2 -my-1 font-medium' : 'btn-secondary btn-sm shrink-0 bg-white border border-line'} onClick={() => send(can ? 'POST' : 'DELETE')} disabled={busy} aria-label={`${can ? t('Schicht abgeben') : t('Schicht behalten')}: ${label}`}>
          {busy ? <Spinner /> : can ? t('Schicht abgeben') : t('Schicht behalten')}
          {can && times && !busy && ` (${times})`}
        </button>
      )}
    </div>
  );
}

export const HandOver = whileOpen(HandOverOpen);
