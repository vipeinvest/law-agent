'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Field, Spinner } from '@/components/ui';
import { isPlain, parseUid } from '@/domain/order';

type Values = { company: string; address: string; uid: string; billingEmail: string };
/** What is needed for the invoice; most of it is filled in already. */
export function OrderForm({ again, initial, price, terms, people, days, termsUrl, dpaUrl }: { again: boolean; initial: Values; price: string; terms: string; people: number; days: number; termsUrl: string; dpaUrl: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(!again);
  const [v, setV] = useState(initial);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const done = useRef<HTMLParagraphElement>(null);
  useEffect(() => done.current?.focus(), [saved]);
  const field = (key: keyof Values) => ({ id: `order-${key}`, className: 'input', value: v[key], onChange: (e: { target: { value: string } }) => (setV({ ...v, [key]: e.target.value }), setError(null)) });

  async function send(e: FormEvent) {
    e.preventDefault();
    const wrong = !isPlain(v.company) ? 'Bitte den Firmennamen für die Rechnung angeben, ohne Internetadresse.' : !isPlain(v.address) ? 'Bitte die Anschrift für die Rechnung angeben, ohne Internetadresse.' : v.uid.trim() && !parseUid(v.uid) ? 'Diese UID-Nummer ist nicht vollständig. In Österreich lautet sie ATU und acht Ziffern. Ohne UID-Nummer lass das Feld leer.' : !/^[\w.+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v.billingEmail.trim()) ? 'Bitte die E-Mail-Adresse für die Rechnung prüfen.' : !again && !accepted ? 'Bitte den Nutzungsbedingungen zustimmen.' : null;
    setError(wrong);
    if (wrong) return;
    setBusy(true);
    const r = await fetch('/api/admin/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...v, uid: v.uid.trim() || null, price, terms, accepted: true }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    setOpen(false);
    setAccepted(false);
    setSaved(again);
    router.refresh();
    window.scrollTo(0, 0);
  }

  if (!open)
    return (
      <>
        {saved && (
          <p ref={done} tabIndex={-1} role="status" className="text-sm text-emerald-700 mb-3">
            Deine geänderten Angaben sind gespeichert.
          </p>
        )}
        <button className="btn-secondary btn-sm" onClick={() => (setSaved(false), setOpen(true))}>
          Angaben ändern
        </button>
      </>
    );
  const link = (href: string, text: string) =>
    href ? (
      <a href={href} target="_blank" rel="noreferrer" className="underline">
        {text}
      </a>
    ) : (
      text
    );
  return (
    <Card>
      <form onSubmit={send} className="space-y-4" noValidate>
        <div>
          <p className="font-semibold [overflow-wrap:anywhere]">{price}</p>
          <p className="text-sm text-muted">Derzeit {people === 1 ? 'ist 1 Person' : `sind ${people} Personen`} angelegt, reine Zugänge für die Lohnverrechnung nicht mitgezählt. Alle Zeiten und Einstellungen aus der Testphase bleiben.</p>
        </div>
        <Field label="Firma laut Rechnung" htmlFor="order-company">
          <input {...field('company')} maxLength={200} autoComplete="organization" />
        </Field>
        <Field label="Anschrift" htmlFor="order-address" hint="Straße, Postleitzahl und Ort">
          <input {...field('address')} maxLength={300} autoComplete="street-address" />
        </Field>
        <Field label="UID-Nummer" htmlFor="order-uid" hint="Leer lassen, wenn ihr keine habt">
          <input {...field('uid')} maxLength={30} placeholder="ATU12345678" />
        </Field>
        <Field label="Rechnung per E-Mail an" htmlFor="order-billingEmail">
          <input {...field('billingEmail')} type="email" maxLength={200} />
        </Field>
        <p className="text-xs text-muted">Firma, Anschrift und UID-Nummer kommen auch in die Firmendaten, wenn dort noch nichts eingetragen ist. Sie stehen dann auf den Arbeitszeitnachweisen.</p>
        {again ? (
          <p className="text-sm text-muted">Preis und Nutzungsbedingungen bleiben so, wie du bestellt hast.</p>
        ) : (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            <span>
              Ich bestelle für mein Unternehmen und stimme den {link(termsUrl, 'Nutzungsbedingungen')} und dem {link(dpaUrl, 'Vertrag zur Auftragsverarbeitung')} zu.
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button className="btn-primary w-full sm:w-auto" disabled={busy}>
          {busy ? <Spinner /> : again ? 'Änderung senden' : 'Kostenpflichtig bestellen'}
        </button>
        {!again && <p className="text-xs text-muted">Wir bestätigen die Bestellung per E-Mail. Bis dahin arbeitet ihr weiter, mindestens {days} Tage ab heute.</p>}
      </form>
    </Card>
  );
}
