'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import type { ExpenseRules } from '@/domain/expenses';

/** Whether people enter what they paid for the company. */
export function ExpensesForm({ rules }: { rules: ExpenseRules }) {
  const router = useRouter();
  const [r, setR] = useState(rules);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/expenses', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <form onSubmit={save} className="space-y-3" noValidate>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={r.on} onChange={(e) => setR({ ...r, on: e.target.checked })} /> Mitarbeiter:innen tragen Auslagen mit Beleg ein
      </label>
      <p className="text-sm text-muted">Beleg fotografieren, Betrag und Zweck dazu, fertig. Unter „Export“ siehst du alle Belege, gibst den Betrag mit dem Lohn weiter oder vermerkst, dass er schon ausbezahlt ist.</p>
      {r.on && (
        <>
          <div className="sm:w-1/2">
            <Field label="Lohnart Auslagenersatz" htmlFor="expense-code" hint="Nummer im Lohnprogramm, wenn es eine gibt">
              <input id="expense-code" className="input" maxLength={20} value={r.code} onChange={(e) => setR({ ...r, code: e.target.value })} />
            </Field>
          </div>
          <p className="text-xs text-muted">Ob ein Foto als Beleg reicht oder die Buchhaltung das Papier braucht, klärt bitte mit der Steuerberatung. Bis dahin heben die Mitarbeiter:innen die Belege auf.</p>
        </>
      )}
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>{msg?.text}</span>
      </div>
    </form>
  );
}
