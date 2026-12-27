'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Field, Spinner } from '@/components/ui';
import { Sheet } from '@/components/Sheet';
import { fmtChange, fmtDate, fmtMonth, fmtRange } from '@/lib/format';
import type { CorrectionResult } from '@/lib/corrections';
import type { ReopenPreview } from '@/lib/periods';
import type { SnapshotDifference } from '@/lib/snapshot';

export const PeriodActions = whileOpen(PeriodActionsNow);
function PeriodActionsNow({ userId, year, month, canReopen, status, problems = [] }: { userId: string; year: number; month: number; canReopen: boolean; status: string; /** Violations of the law in the month, to be seen before it is approved. */ problems?: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReopenPreview | null>(null);
  /** days without times that nobody has explained, to be seen before the month is approved */
  const [gaps, setGaps] = useState<string[] | null>(null);
  const [asking, setAsking] = useState(false);
  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setErr(null);
    const res = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, year, month, ...body }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      if (Array.isArray(data?.details?.missing)) {
        setAsking(false);
        return setGaps(data.details.missing);
      }
      return setErr(data?.error || (res ? 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.'));
    }
    setPreview(null);
    setGaps(null);
    setAsking(false);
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
        <button className="btn-primary btn-sm" disabled={busy} onClick={() => (problems.length ? setAsking(true) : post({ action: 'approve' }))} data-testid="approve-period">
          {busy ? <Spinner /> : 'Freigeben'}
        </button>
      )}
      {canReopen && status !== 'open' && status !== 'reopened' && (
        <button className="btn-ghost btn-sm text-muted" disabled={busy} onClick={askReopen} data-testid="reopen-period">
          Wieder öffnen
        </button>
      )}
      {err && !preview && !gaps && !asking && <span className="text-xs text-red-700">{err}</span>}
      {asking && (
        <Sheet title={`${fmtMonth(year, month)} trotzdem freigeben?`} onClose={() => setAsking(false)}>
          <div className="space-y-3 text-sm text-left" data-testid="approve-problems">
            <p>{problems.length === 1 ? 'In diesem Monat steht ein Verstoß gegen die Arbeitszeitregeln:' : `In diesem Monat stehen ${problems.length} Verstöße gegen die Arbeitszeitregeln:`}</p>
            <ul className="space-y-1">
              {problems.slice(0, 8).map((p) => (
                <li key={p}>{p}</li>
              ))}
              {problems.length > 8 && <li className="text-muted">und {problems.length - 8} weitere</li>}
            </ul>
            <p className="text-muted">Stimmen die Zeiten, bleiben die Verstöße im Nachweis stehen. Ist etwas falsch eingetragen, korrigiere es vor der Freigabe.</p>
            {err && <p className="text-red-700">{err}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary flex-1" disabled={busy} onClick={() => post({ action: 'approve' })}>
                {busy ? <Spinner /> : 'Trotzdem freigeben'}
              </button>
              <Link className="btn-secondary" href={`/admin/mitarbeiter/${userId}?m=${year}-${String(month).padStart(2, '0')}`} onClick={() => setAsking(false)}>
                Zeiten ansehen
              </Link>
            </div>
          </div>
        </Sheet>
      )}
      {gaps && (
        <Sheet title={`${fmtMonth(year, month)} trotzdem freigeben?`} onClose={() => setGaps(null)}>
          <div className="space-y-3 text-sm text-left" data-testid="approve-gaps">
            <p>
              An {gaps.length === 1 ? 'diesem Tag' : `diesen ${gaps.length} Tagen`} fehlen Zeiten oder eine Abwesenheit: <strong>{gaps.map((d) => fmtDate(d, { weekday: true, year: false })).join(' · ')}</strong>
            </p>
            <p className="text-muted">Nach der Freigabe zählen sie als nicht gearbeitet und fehlen am Zeitkonto. In der E-Mail an die Lohnverrechnung stehen sie dabei.</p>
            {err && <p className="text-red-700">{err}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary flex-1" disabled={busy} onClick={() => post({ action: 'approve', gapsSeen: true })}>
                {busy ? <Spinner /> : 'Trotzdem freigeben'}
              </button>
              <Link className="btn-secondary" href={`/admin/mitarbeiter/${userId}?m=${gaps[0].slice(0, 7)}#${gaps[0]}`} onClick={() => setGaps(null)}>
                Zeiten nachtragen
              </Link>
            </div>
          </div>
        </Sheet>
      )}
      {preview && <ReopenDialog title={fmtMonth(year, month)} preview={preview} busy={busy} error={err} onClose={() => setPreview(null)} onConfirm={(choice) => post({ action: 'reopen', ...choice })} />}
    </div>
  );
}

/** Months approved with one request. */
const PORTION = 50;

/** One decision for all months in which nothing stands out. */
export const ApproveClean = whileOpen(ApproveCleanNow);
function ApproveCleanNow({ items, which = 'submitted', paid }: { /** open: nobody has handed them in */ which?: 'submitted' | 'open'; items: Array<{ userId: string; year: number; month: number; name: string; /** worked */ hours: string; /** What becomes of overtime and work on holidays. */ more: string | null }>; /** What all of them together bring to be paid out ("33:45 h"). */ paid: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  async function run() {
    setBusy(true);
    const problems: string[] = [];
    // in portions, so that big companies see how far it is; earlier months first, later ones start with their balance
    const all = [...items].sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month));
    for (let i = 0; i < all.length; i += PORTION) {
      setDone(i);
      const res = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve_clean', which, items: all.slice(i, i + PORTION).map(({ userId, year, month }) => ({ userId, year, month })) }) }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (!res?.ok || !data) {
        problems.push(`${i ? `${i} Monate sind bearbeitet, der Rest nicht. ` : ''}${data?.error || 'Keine Verbindung. Bitte nochmals versuchen.'}`);
        break;
      }
      problems.push(...data.results.filter((r: { error?: string }) => r.error).map((r: { userId: string; error: string }) => `${items.find((x) => x.userId === r.userId)?.name}: ${r.error}`));
    }
    setBusy(false);
    setDone(0);
    setFailed(problems);
    setOpen(false);
    router.refresh();
  }
  return (
    <div className="text-sm">
      {!open ? (
        <button className="btn-primary btn-sm" onClick={() => setOpen(true)} data-testid={which === 'open' ? 'approve-open' : 'approve-clean'}>
          {items.length} ohne Auffälligkeiten freigeben
        </button>
      ) : (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Monate freigeben">
          <div className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3">
            <h2 className="font-semibold text-lg">{items.length} Monate freigeben</h2>
            <p className="text-muted">{which === 'open' ? 'Keine Verstöße oder Hinweise, keine fehlenden Tage, keine offenen Anträge. Diese Monate hat noch niemand bestätigt. Das steht so im Nachweis, bis die Person nach der Freigabe gegenzeichnet.' : 'Selbst eingereicht, keine Verstöße oder Hinweise, keine fehlenden Tage, keine Anmerkung.'}</p>
            {paid && (
              <p data-testid="approve-paid">
                Zusammen werden <strong className="tabular-nums">{paid}</strong> zusätzlich ausbezahlt.
              </p>
            )}
            <ul className="space-y-0.5">
              {items.map((i) => (
                <li key={`${i.userId}-${i.year}-${i.month}`}>
                  {i.name} · {fmtMonth(i.year, i.month)} <span className="text-muted tabular-nums">· {i.hours}</span>
                  {i.more && <span className="block pl-3 tabular-nums">{i.more}</span>}
                </li>
              ))}
            </ul>
            <div className="flex gap-2 pt-1">
              <button className="btn-primary flex-1" onClick={run} disabled={busy}>
                {busy ? <Spinner /> : 'Jetzt freigeben'} {busy && items.length > PORTION && `${done} von ${items.length}`}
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

function ReopenDialog({ title, preview, busy, error, onClose, onConfirm }: { title: string; preview: ReopenPreview; busy: boolean; error: string | null; onClose: () => void; onConfirm: (choice: { reason: string; terms: 'keep' | 'today'; withNext: boolean }) => void }) {
  const [reason, setReason] = useState('');
  const { laterClosed, sharedWeek, terms: calc } = preview;
  const [withNext, setWithNext] = useState(false);
  const later = laterClosed.filter((m) => !withNext || m !== sharedWeek?.month);
  const [terms, setTerms] = useState<'keep' | 'today'>('keep');
  const months = [{ name: title, calc }, ...(withNext && sharedWeek ? [{ name: sharedWeek.month, calc: sharedWeek.terms }] : [])];
  const choices = months.filter((m) => m.calc && !m.calc.lost);
  const use = choices.length ? terms : 'keep';
  const lost = months.filter((m) => m.calc?.lost).map((m) => ({ name: m.name, list: use === 'keep' ? m.calc!.kept : m.calc!.today }));
  const changes = (list: SnapshotDifference[]) => (list.length ? list.map(fmtChange).join(' · ') : 'Alle Werte bleiben gleich, bis du etwas änderst.');
  const option = (value: 'keep' | 'today', label: string) => {
    const changed = choices.map((m) => ({ name: m.name, list: value === 'keep' ? m.calc!.kept : m.calc!.today })).filter((m) => m.list.length);
    return (
      <label className="flex items-start gap-2">
        <input type="radio" name="reopen-terms" className="mt-1" checked={terms === value} onChange={() => setTerms(value)} />
        <span>
          <span className="font-medium">{label}</span>
          {!changed.length && <span className="block text-muted">{lost.length > 0 && `${choices.map((m) => m.name).join(', ')}: `}{changes([])}</span>}
          {changed.map((m) => (
            <span key={m.name} className="block text-muted tabular-nums">
              {months.length > 1 && `${m.name}: `}
              {changes(m.list)}
            </span>
          ))}
        </span>
      </label>
    );
  };
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={`${title} wieder öffnen`}>
      <form
        className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3 text-sm text-left"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm({ reason, terms: use, withNext });
        }}
      >
        <h2 className="font-semibold text-lg">{title} wieder öffnen</h2>
        {sharedWeek && (
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={withNext} onChange={(e) => setWithNext(e.target.checked)} />
            <span>
              <span className="font-medium">Auch {sharedWeek.month} öffnen</span>
              <span className="block text-muted">
                Nötig, wenn du Tage in der Woche {fmtRange(sharedWeek.from, sharedWeek.to)} änderst: Überstunden und Mehrarbeit, die sich erst aus der ganzen Woche ergeben, zählen im {sharedWeek.month}.
              </span>
            </span>
          </label>
        )}
        {choices.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="mb-1">Seit der Freigabe haben sich Vertrag oder Einstellungen geändert. Womit soll gerechnet werden?</legend>
            {option('keep', 'Wie bei der Freigabe')}
            {option('today', 'Mit heutigem Vertrag und heutigen Einstellungen')}
          </fieldset>
        )}
        {lost.filter((m) => m.list.length).map((m) => (
          <p key={m.name} className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            Der Vertrag von damals ist nicht gespeichert. Nach dem Öffnen wird {months.length > 1 ? m.name : 'der Monat'} neu berechnet: <span className="tabular-nums">{changes(m.list)}</span>
          </p>
        ))}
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
            {busy ? <Spinner /> : withNext ? 'Beide Monate öffnen' : 'Monat öffnen'}
          </button>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
        </div>
      </form>
    </div>
  );
}

/** Approve a request, or turn it down with a reason that the person sees. */
export const AbsenceDecision = whileOpen(AbsenceDecisionNow);
function AbsenceDecisionNow({ id, text }: { id: string; text: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  async function decide(body: { status: 'approved' } | { status: 'rejected'; reason: string }) {
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/absences/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr((await res?.json().catch(() => null))?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    setRejecting(false);
    router.refresh();
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn-primary btn-sm" disabled={busy} onClick={() => decide({ status: 'approved' })}>
        Genehmigen
      </button>
      <button className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => setRejecting(true)}>
        Ablehnen
      </button>
      {err && !rejecting && <span className="text-xs text-red-700">{err}</span>}
      {rejecting && (
        <Sheet title="Antrag ablehnen" subtitle={text} onClose={() => setRejecting(false)}>
          <form
            className="space-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (!reason.trim()) return setErr('Bitte einen Grund angeben.');
              decide({ status: 'rejected', reason });
            }}
          >
            <Field label="Grund (sieht die Person, auch am Tablet)" htmlFor={`reject-${id}`}>
              <input id={`reject-${id}`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required data-focus />
            </Field>
            {err && <p className="text-red-700">{err}</p>}
            <div className="flex gap-2">
              <button className="btn-primary flex-1" disabled={busy}>
                {busy ? <Spinner /> : 'Ablehnen'}
              </button>
              <button type="button" className="btn-ghost" onClick={() => setRejecting(false)} disabled={busy}>
                Abbrechen
              </button>
            </div>
          </form>
        </Sheet>
      )}
    </div>
  );
}

/** Take over a request after seeing what it changes, or turn it down with a reason. */
export const CorrectionDecision = whileOpen(CorrectionDecisionNow);
function CorrectionDecisionNow({ id, text, canApply }: { id: string; text: string; canApply: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [effect, setEffect] = useState<Pick<CorrectionResult, 'months' | 'laterClosed'> | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  async function call(init?: RequestInit) {
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/corrections/${id}`, init).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (res?.ok && data) return data;
    setErr(data?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    return null;
  }
  async function decide(body: Record<string, unknown>) {
    if (!(await call({ method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))) return;
    setEffect(null);
    setRejecting(false);
    router.refresh();
  }
  const close = () => {
    setEffect(null);
    setRejecting(false);
    setErr(null);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canApply && (
        <button className="btn-primary btn-sm" disabled={busy} onClick={async () => setEffect(await call())} data-testid="check-correction">
          {busy && !effect && !rejecting ? <Spinner /> : 'Prüfen'}
        </button>
      )}
      <button className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => setRejecting(true)}>
        Ablehnen
      </button>
      {err && !effect && !rejecting && <span className="text-xs text-red-700">{err}</span>}
      {(effect || rejecting) && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={effect ? 'Korrektur übernehmen' : 'Korrektur ablehnen'}>
          <form
            className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3 text-sm text-left"
            onSubmit={(e) => {
              e.preventDefault();
              decide(effect ? { decision: 'apply' } : { decision: 'reject', reason });
            }}
          >
            <h2 className="font-semibold text-lg">{effect ? 'Korrektur übernehmen' : 'Korrektur ablehnen'}</h2>
            <p className="break-words">{text}</p>
            {effect?.months.map((m) => (
              <div key={`${m.year}-${m.month}`}>
                <p className="font-medium">{fmtMonth(m.year, m.month)}</p>
                <p className="text-muted tabular-nums">{m.differences.length ? m.differences.map(fmtChange).join(' · ') : 'Summen und Saldo bleiben gleich.'}</p>
                {m.weekOnly && <p className="text-muted">Die Woche endet in diesem Monat, deshalb zählen ihre Überstunden hier.</p>}
                {m.newTerms && <p className="text-amber-800">Der Vertrag von damals ist nicht gespeichert. Der ganze Monat wird mit dem heutigen neu berechnet.</p>}
                {m.findings.map((f) => (
                  <p key={f} className="text-amber-800">
                    Neu: {f}
                  </p>
                ))}
                {m.reported && <p className="text-muted">Die Lohnverrechnung hat diesen Monat schon. Der Unterschied steht im nächsten Export unter „Korrekturen“.</p>}
              </div>
            ))}
            {effect && effect.laterClosed.length > 0 && (
              <p className="text-muted">
                {effect.laterClosed.join(', ')} {effect.laterClosed.length > 1 ? 'bleiben' : 'bleibt'} wie freigegeben. Ein anderer Saldo kommt im nächsten offenen Monat als „Korrektur Vormonate“ dazu.
              </p>
            )}
            {rejecting && (
              <Field label="Grund (sieht die Person, auch am Tablet)" htmlFor="c-reject">
                <input id="c-reject" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required autoFocus />
              </Field>
            )}
            {err && <p className="text-red-700">{err}</p>}
            <div className="flex gap-2 pt-1">
              <button className="btn-primary flex-1" disabled={busy}>
                {busy ? <Spinner /> : effect ? 'Übernehmen' : 'Ablehnen'}
              </button>
              <button type="button" className="btn-ghost" onClick={close} disabled={busy}>
                Abbrechen
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
