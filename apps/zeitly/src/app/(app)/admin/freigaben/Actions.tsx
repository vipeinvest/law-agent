'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { fmtChange, fmtMonth } from '@/lib/format';
import type { ReopenPreview } from '@/lib/periods';
import type { SnapshotDifference } from '@/lib/snapshot';

export function PeriodActions({ userId, year, month, canReopen, status }: { userId: string; year: number; month: number; canReopen: boolean; status: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReopenPreview | null>(null);
  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setErr(null);
    const res = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, year, month, ...body }) });
    setBusy(false);
    if (!res.ok) return setErr((await res.json().catch(() => ({}))).error || 'Fehler');
    setPreview(null);
    router.refresh();
  }
  async function askReopen() {
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/periods?userId=${userId}&year=${year}&month=${month}`).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !data) return setErr(data?.error || 'Der Monat konnte nicht geladen werden.');
    setPreview(data);
  }
  return (
    <div className="flex items-center gap-2">
      {(status === 'submitted' || status === 'open' || status === 'reopened') && (
        <button className="btn-primary btn-sm" disabled={busy} onClick={() => post({ action: 'approve' })} data-testid="approve-period">
          {busy ? <Spinner /> : 'Freigeben'}
        </button>
      )}
      {canReopen && status !== 'open' && status !== 'reopened' && (
        <button className="btn-ghost btn-sm text-muted" disabled={busy} onClick={askReopen} data-testid="reopen-period">
          Öffnen
        </button>
      )}
      {err && !preview && <span className="text-xs text-red-700">{err}</span>}
      {preview && <ReopenDialog title={fmtMonth(year, month)} preview={preview} busy={busy} error={err} onClose={() => setPreview(null)} onConfirm={(reason, terms) => post({ action: 'reopen', reason, terms })} />}
    </div>
  );
}

/** One decision for all submitted months in which nothing stands out. */
export function ApproveClean({ items }: { items: Array<{ userId: string; year: number; month: number; name: string }> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  async function run() {
    setBusy(true);
    const res = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve_clean', items: items.map(({ userId, year, month }) => ({ userId, year, month })) }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !data) return setFailed([data?.error || 'Keine Verbindung. Bitte nochmals versuchen.']);
    setFailed(data.results.filter((r: { error?: string }) => r.error).map((r: { userId: string; error: string }) => `${items.find((i) => i.userId === r.userId)?.name}: ${r.error}`));
    setOpen(false);
    router.refresh();
  }
  return (
    <div className="text-sm">
      {!open ? (
        <button className="btn-primary btn-sm" onClick={() => setOpen(true)} data-testid="approve-clean">
          {items.length} ohne Auffälligkeiten freigeben
        </button>
      ) : (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Monate freigeben">
          <div className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3">
            <h2 className="font-semibold text-lg">{items.length} Monate freigeben</h2>
            <p className="text-muted">Selbst eingereicht, keine Verstöße oder Hinweise, keine fehlenden Tage, keine Anmerkung.</p>
            <ul className="space-y-0.5">
              {items.map((i) => (
                <li key={`${i.userId}-${i.year}-${i.month}`}>
                  {i.name} · {fmtMonth(i.year, i.month)}
                </li>
              ))}
            </ul>
            <div className="flex gap-2 pt-1">
              <button className="btn-primary flex-1" onClick={run} disabled={busy}>
                {busy ? <Spinner /> : 'Jetzt freigeben'}
              </button>
              <button className="btn-ghost" onClick={() => setOpen(false)} disabled={busy}>
                Abbrechen
              </button>
            </div>
          </div>
        </div>
      )}
      {failed.map((f) => (
        <p key={f} className="text-xs text-red-700 mt-1">
          {f}
        </p>
      ))}
    </div>
  );
}

function ReopenDialog({ title, preview, busy, error, onClose, onConfirm }: { title: string; preview: ReopenPreview; busy: boolean; error: string | null; onClose: () => void; onConfirm: (reason: string, terms: 'keep' | 'today') => void }) {
  const [reason, setReason] = useState('');
  const { laterClosed: later, terms: calc } = preview;
  const [terms, setTerms] = useState<'keep' | 'today'>('keep');
  const changes = (list: SnapshotDifference[]) => (list.length ? list.map(fmtChange).join(' · ') : 'Alle Werte bleiben gleich, bis du etwas änderst.');
  const option = (value: 'keep' | 'today', label: string, list: SnapshotDifference[]) => (
    <label className="flex items-start gap-2">
      <input type="radio" name="reopen-terms" className="mt-1" checked={terms === value} onChange={() => setTerms(value)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-muted tabular-nums">{changes(list)}</span>
      </span>
    </label>
  );
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={`${title} wieder öffnen`}>
      <form
        className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3 text-sm text-left"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(reason, terms);
        }}
      >
        <h2 className="font-semibold text-lg">{title} wieder öffnen</h2>
        {calc?.kept && (
          <fieldset className="space-y-2">
            <legend className="mb-1">Seit der Freigabe haben sich Vertrag oder Einstellungen geändert. Womit soll gerechnet werden?</legend>
            {option('keep', 'Wie bei der Freigabe', calc.kept)}
            {option('today', 'Mit heutigem Vertrag und heutigen Einstellungen', calc.today)}
          </fieldset>
        )}
        {calc && !calc.kept && (
          <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            Der Vertrag von damals ist nicht gespeichert. Nach dem Öffnen wird der Monat neu berechnet: <span className="tabular-nums">{changes(calc.today)}</span>
          </p>
        )}
        {later.length > 0 && (
          <p className="text-muted">
            {later.join(', ')} {later.length > 1 ? 'sind' : 'ist'} schon freigegeben und {later.length > 1 ? 'bleiben' : 'bleibt'} unverändert. Ändert sich hier der Saldo, steht der Unterschied im nächsten offenen Monat als „Korrektur Vormonate“.
          </p>
        )}
        <Field label="Grund (wird protokolliert)" htmlFor="reopen-reason">
          <input id="reopen-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required autoFocus />
        </Field>
        {error && <p className="text-red-700">{error}</p>}
        <div className="flex gap-2 pt-1">
          <button className="btn-primary flex-1" disabled={busy || !reason.trim()}>
            {busy ? <Spinner /> : 'Monat öffnen'}
          </button>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
        </div>
      </form>
    </div>
  );
}

export function AbsenceDecision({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function decide(status: 'approved' | 'rejected') {
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/absences/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) });
    setBusy(false);
    if (!res.ok) return setErr((await res.json().catch(() => ({}))).error || 'Fehler');
    router.refresh();
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn-primary btn-sm" disabled={busy} onClick={() => decide('approved')}>
        Genehmigen
      </button>
      <button className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => decide('rejected')}>
        Ablehnen
      </button>
      {err && <span className="text-xs text-red-700">{err}</span>}
    </div>
  );
}
