'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

/** Announce that the company is deleted, or take that back. `day` is set once it is announced. */
export function ClosePanel({ name, day, byOperator, contact, days, held }: { name: string; day: string | null; byOperator: boolean; /** With a contract: whom to write to instead. */ contact: string | null; days: number; /** People whose records are kept for a dispute. */ held: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(body: { action: 'close'; name: string } | { action: 'keep' }) {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/close', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    setOpen(false);
    setTyped('');
    router.refresh();
  }

  return (
    <section className="card p-4 sm:p-5 scroll-mt-20" id="firma-loeschen">
      <h2 className="font-semibold mb-1">Firma löschen</h2>
      {day ? (
        <div className="text-sm space-y-3">
          <p>
            Am <strong>{day}</strong> werden alle Personen, Zeiten und Unterlagen gelöscht. Danach lässt sich nichts zurückholen. Lade vorher <a href="#alle-daten" className="underline">alle Daten herunter</a>.
          </p>
          {byOperator ? <p className="text-muted">Euer Vertrag endet. Stimmt das nicht, schreib bitte an {contact}.</p> : <button className="btn-secondary btn-sm" onClick={() => send({ action: 'keep' })} disabled={busy}>{busy ? <Spinner /> : 'Löschung zurücknehmen'}</button>}
        </div>
      ) : contact ? (
        <p className="text-sm text-muted">Deine Firma hat einen Vertrag. Zum Beenden schreib an <a className="underline" href={`mailto:${contact}`}>{contact}</a>. Danach bleiben noch {days} Tage zum Herunterladen, dann löschen wir alles und bestätigen es dir.</p>
      ) : (
        <div className="text-sm space-y-3">
          <p className="text-muted">Du brauchst Fairhours nicht mehr? Nach {days} Tagen werden alle Personen, Zeiten und Unterlagen gelöscht. Bis dahin kannst du es zurücknehmen und alles herunterladen.</p>
          {open ? (
            <form
              className="space-y-3 max-w-md"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                void send({ action: 'close', name: typed });
              }}
            >
              <ul className="list-disc pl-5 space-y-1">
                <li>Arbeitszeiten und Lohnunterlagen musst du in der Regel 7 Jahre aufheben. Lade vorher <a href="#alle-daten" className="underline">alle Daten herunter</a>.</li>
                <li>Alle Inhaber:innen, die schon einmal angemeldet waren, bekommen eine E-Mail, und alle Personen mit Zugang sehen den Tag in der App.</li>
                {held.length > 0 && <li className="text-amber-800">Löschsperre bei {held.join(', ')}: Auch diese Unterlagen werden gelöscht. Sichere sie vorher.</li>}
              </ul>
              <Field label={`Zur Bestätigung den Namen eingeben: ${name}`} htmlFor="close-name">
                <input id="close-name" className="input" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <button className="btn-danger btn-sm" disabled={busy || typed.trim().toLowerCase() !== name.trim().toLowerCase()}>
                  {busy ? <Spinner /> : `In ${days} Tagen löschen`}
                </button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen(false)} disabled={busy}>
                  Abbrechen
                </button>
              </div>
            </form>
          ) : (
            <button className="btn-ghost btn-sm border border-line" onClick={() => setOpen(true)}>
              Firma löschen …
            </button>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-700 mt-2">{error}</p>}
    </section>
  );
}
