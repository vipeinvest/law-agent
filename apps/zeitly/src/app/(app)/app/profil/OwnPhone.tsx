'use client';
import { useState, type FormEvent } from 'react';
import { Field, Spinner } from '@/components/ui';
import { PHONE_HINT, readPhone } from '@/domain/phone';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

/** People know their own number best; empty takes it out again. */
export function OwnPhone({ phone }: { phone: string | null }) {
  const t = useT();
  const [value, setValue] = useState(phone ?? '');
  const [saved, setSaved] = useState(phone ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const next = value.trim() ? readPhone(value) : '';
    if (next === null) return setMsg({ ok: false, text: t(PHONE_HINT) });
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: next || null }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: t.msg((await res?.json().catch(() => null))?.error || tk('Nicht gespeichert: Keine Verbindung.')) });
    setValue(next);
    setSaved(next);
    setMsg({ ok: true, text: t('Gespeichert.') });
  }
  return (
    <form onSubmit={save} className="mt-4 border-t border-line pt-3">
      <Field label={t('Telefon')} htmlFor="p-phone" hint={t('Freiwillig, für Rückfragen, etwa wenn jemand ausfällt. Deine Führungskraft und die Administration sehen die Nummer, Kolleg:innen nicht.')}>
        <div className="flex gap-2">
          <input id="p-phone" type="tel" autoComplete="tel" className="input min-w-0" maxLength={40} value={value} onChange={(e) => setValue(e.target.value)} />
          <button className="btn-secondary shrink-0" disabled={busy || value.trim() === saved}>
            {busy ? <Spinner /> : t('Speichern')}
          </button>
        </div>
      </Field>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={`text-sm mt-2 ${msg.ok ? '' : 'text-red-700'}`}>
          {msg.text}
        </p>
      )}
    </form>
  );
}
