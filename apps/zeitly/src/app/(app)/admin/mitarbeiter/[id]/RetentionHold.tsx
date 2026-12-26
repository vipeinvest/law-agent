'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

/** Keeps the records of a person out of the yearly deletion while a case is pending. */
export function RetentionHold({ userId, name, reason }: { userId: string; name: string; reason: string | null }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string | null) {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/retention/hold', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, reason: next }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.');
    setText('');
    router.refresh();
  }

  return (
    <div className="space-y-3 text-sm">
      {reason ? (
        <>
          <p data-testid="hold">
            Gesperrt: <strong>{reason}</strong>. Der Löschlauf lässt alle Aufzeichnungen von {name} stehen, auch wenn die Frist abgelaufen ist.
          </p>
          <button className="btn-secondary btn-sm" disabled={busy} onClick={() => confirm('Löschsperre aufheben? Der nächste Löschlauf löscht dann alles, dessen Frist abgelaufen ist.') && save(null)}>
            {busy ? <Spinner /> : 'Löschsperre aufheben'}
          </button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(text);
          }}
          className="space-y-3"
        >
          <p className="text-muted">Für ein laufendes Verfahren (Gericht, Behörde, Abgabenprüfung): Der jährliche Löschlauf lässt dann alle Aufzeichnungen von {name} stehen, bis du die Sperre aufhebst.</p>
          <div className="max-w-sm">
            <Field label="Grund" htmlFor="hold-reason" hint="Kurz, etwa die Geschäftszahl. Er steht auch in der Datenauskunft der Person.">
              <input id="hold-reason" className="input" value={text} onChange={(e) => setText(e.target.value)} minLength={3} maxLength={200} required />
            </Field>
          </div>
          <button className="btn-secondary btn-sm" disabled={busy}>
            {busy ? <Spinner /> : 'Löschsperre setzen'}
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
