'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

const people = (n: number) => (n === 1 ? '1 Person' : `${n} Personen`);

/** With a person: invites them again. Without: everybody who has had no invitation yet. */
function InviteButtonOpen({ userId, waiting = 1, label, className }: { userId?: string; waiting?: number; label: string; className: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function invite() {
    if (!userId && !window.confirm(`Einladung an ${people(waiting)} senden?`)) return;
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/users/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !data) return setMsg({ ok: false, text: data?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg(data.notSent.length ? { ok: false, text: `Nicht gesendet an: ${data.notSent.join(', ')}` } : { ok: true, text: userId ? 'Gesendet' : `${people(data.invited)} eingeladen` });
    router.refresh();
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {!(msg?.ok) && (
        <button type="button" className={className} onClick={invite} disabled={busy}>
          {busy ? <Spinner /> : label}
        </button>
      )}
      {msg && (
        <span role={msg.ok ? 'status' : 'alert'} className={`text-xs ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {msg.text}
        </span>
      )}
    </span>
  );
}

export const InviteButton = whileOpen(InviteButtonOpen);
