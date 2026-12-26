'use client';
import { useRef, useState, type FormEvent } from 'react';
import { Card } from '@/components/ui';

/** For whoever does the wages for several companies: clients that register through the link show up in the list by themselves. */
export function InviteClients({ link, name: saved, email }: { link: string; name: string; email: string }) {
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState(saved);
  const [typed, setTyped] = useState<string | null>(null); // while the name is being changed
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const subject = 'Zeiterfassung mit Fairhours';
  const text = `Guten Tag,\n\nfür die Zeiterfassung empfehle ich Fairhours: Ihre Leute stempeln am Handy, und ich hole die fertigen Monatsdaten für die Lohnverrechnung selbst ab.\n\nÜber diesen Link können Sie Ihre Firma anlegen und kostenlos testen:\n${link}\n\nViele Grüße\n${name}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      field.current?.select(); // not allowed here: ready to be copied by hand
    }
  }
  async function rename(e: FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/firms/link', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: typed }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok || !d) return setError(d?.error || 'Keine Verbindung.');
    setName(d.name);
    setTyped(null);
    setError(null);
  }
  return (
    <Card title="Klienten einladen" className="mt-4">
      <div className="text-sm space-y-3" data-testid="invite-clients">
        <p className="text-muted">Machst du die Lohnverrechnung für andere Firmen? Wer sich über deinen Link registriert, kann dir dabei gleich den Zugang geben. Die Firma steht dann hier in deiner Liste, und du holst die Monate ab, ohne nachzufragen.</p>
        <input ref={field} className="input" readOnly value={link} aria-label="Dein Einladungslink" onFocus={(e) => e.target.select()} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary btn-sm" onClick={copy}>
            Link kopieren
          </button>
          <a className="btn-secondary btn-sm" href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`}>
            E-Mail schreiben
          </a>
          <span role="status" className="self-center text-emerald-700">
            {copied && 'Kopiert.'}
          </span>
        </div>
        {typed === null ? (
          <p className="text-muted [overflow-wrap:anywhere]">
            Wer den Link öffnet, liest: {name} ({email}).{' '}
            <button className="underline" onClick={() => setTyped(name)}>
              Namen ändern
            </button>
          </p>
        ) : (
          <form onSubmit={rename} className="space-y-2">
            <label className="label" htmlFor="adviser-name">
              Name, den deine Klienten lesen
            </label>
            <input id="adviser-name" className="input" maxLength={120} autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
            {error && (
              <p role="alert" className="text-red-700">
                {error}
              </p>
            )}
            <button className="btn-secondary btn-sm">Speichern</button>
          </form>
        )}
      </div>
    </Card>
  );
}
