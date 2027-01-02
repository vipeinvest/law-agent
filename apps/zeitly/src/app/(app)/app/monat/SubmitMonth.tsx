'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

export function SubmitMonth({ year, month, monthOver, hasBlocking, errorCount, missing, oncall }: { year: number; month: number; monthOver: boolean; hasBlocking: boolean; errorCount: number; /** days without booking or absence */ missing: number; /** days on call that are not entered */ oncall: number }) {
  const t = useT();
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'submit', year, month, note: note || null }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(t.msg((await res?.json().catch(() => null))?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')));
    router.refresh();
  }
  return (
    <section className="card p-4 border-brand/30">
      <h2 className="font-semibold">{t('Monat abschließen')}</h2>
      {!monthOver ? (
        <p className="text-sm text-muted mt-1">{t('Der Monat kann nach seinem letzten Tag eingereicht werden. Prüfe bis dahin deine Buchungen.')}</p>
      ) : (
        <div className="mt-2 space-y-3">
          <p className="text-sm text-muted">{t('Mit dem Einreichen bestätigst du die Richtigkeit deiner Arbeitszeitaufzeichnungen (§ 26 Abs 2 AZG). Danach kann nur noch deine Führungskraft korrigieren.')}</p>
          {errorCount > 0 && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-2">{t('Es gibt {n} Auffälligkeit(en). Du kannst trotzdem einreichen; sie werden deiner Führungskraft angezeigt. Ergänze unten gern eine Erklärung.', { n: errorCount })}</p>}
          {missing > 0 && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-2">{missing === 1 ? t('An 1 Tag fehlen Zeiten oder eine Abwesenheit. Ergänze sie oben oder schreib kurz dazu, warum das passt.') : t('An {n} Tagen fehlen Zeiten oder eine Abwesenheit. Ergänze sie oben oder schreib kurz dazu, warum das passt.', { n: missing })}</p>}
          {oncall > 0 && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-2">{oncall === 1 ? t('1 Tag Rufbereitschaft ist noch nicht eingetragen. Trage ihn unten bei „Rufbereitschaft“ ein, bevor du einreichst.') : t('{n} Tage Rufbereitschaft sind noch nicht eingetragen. Trage sie unten bei „Rufbereitschaft“ ein, bevor du einreichst.', { n: oncall })}</p>}
          <textarea className="input" aria-label={t('Anmerkung für die Führungskraft')} placeholder={missing > 0 ? t('Warum an diesen Tagen nichts gebucht ist') : t('Anmerkung für die Führungskraft (optional), z. B. Grund für Überstunden')} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            <span>{t('Ich bestätige, dass die Aufzeichnungen vollständig und richtig sind.')}</span>
          </label>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button className="btn-primary" onClick={submit} disabled={!confirm || busy || hasBlocking || (missing > 0 && !note.trim())} data-testid="submit-month">
            {busy ? <Spinner /> : t('Monat einreichen')}
          </button>
          {hasBlocking && <p className="text-xs text-red-700">{t('Offene oder überlappende Buchungen müssen zuerst korrigiert werden.')}</p>}
        </div>
      )}
    </section>
  );
}
