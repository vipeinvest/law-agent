'use client';
import { useState } from 'react';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';
import { whatsappLink } from '@/domain/whatsapp';

/** For somebody without an e-mail address: makes the link with which they enter their own, and hands it on. */
function JoinLinkOpen({ userId, name, phone, sent }: { userId: string; name: string; phone: string | null; /** when the last link was made */ sent: string | null }) {
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ link: string; text: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function make() {
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/users/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !data) return setMsg({ ok: false, text: data?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMade(data);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(made!.text);
      setMsg({ ok: true, text: 'Kopiert' });
    } catch {
      setMsg({ ok: false, text: 'Kopieren ging nicht. Bitte den Link markieren und kopieren.' });
    }
  }

  return (
    <div className="space-y-2">
      {!made ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" className="btn-secondary btn-sm" onClick={make} disabled={busy} aria-label={`Link für ${name} erstellen`}>
            {busy ? <Spinner /> : sent ? 'Neuen Link erstellen' : 'Link erstellen'}
          </button>
          {sent && <span className="text-xs text-muted">Link vom {sent} noch nicht benutzt</span>}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <a className="btn-primary btn-sm" href={whatsappLink(phone, made.text)} target="_blank" rel="noreferrer" aria-label={`Link für ${name} per WhatsApp senden`}>
              Per WhatsApp senden
            </a>
            <button type="button" className="btn-secondary btn-sm" onClick={copy} aria-label={`Nachricht für ${name} kopieren`}>
              Kopieren
            </button>
          </div>
          <p className="text-xs text-muted">
            <span className="select-all [overflow-wrap:anywhere]">{made.link}</span>
            <span className="block mt-1">Nur für {name}, 14 Tage gültig und einmal benutzbar. Wer ihn öffnet, kann den Zugang einrichten, also bitte nicht in eine Gruppe schicken. Ein neuer Link macht diesen ungültig.</span>
          </p>
        </>
      )}
      <p role="status" className={`text-xs ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>
        {msg?.text}
      </p>
    </div>
  );
}

export const JoinLink = whileOpen(JoinLinkOpen);
