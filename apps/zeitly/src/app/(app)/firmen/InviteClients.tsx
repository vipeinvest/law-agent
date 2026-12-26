'use client';
import { useRef, useState } from 'react';
import { Card } from '@/components/ui';

/** For whoever does the wages for several companies: clients that register through the link show up in the list by themselves. */
export function InviteClients({ link, name, email }: { link: string; name: string; email: string }) {
  const [copied, setCopied] = useState(false);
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
        <p className="text-xs text-muted [overflow-wrap:anywhere]">Wer den Link öffnet, sieht deinen Namen ({name}) und deine E-Mail-Adresse ({email}).</p>
      </div>
    </Card>
  );
}
