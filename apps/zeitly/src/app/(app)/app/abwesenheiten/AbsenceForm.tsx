'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { sendCorrection } from '@/components/CorrectionList';
import { Field, Spinner } from '@/components/ui';
import { ABSENCE_LABELS, fmtDays, fmtMonth } from '@/lib/format';

export function AbsenceForm({ today, from, to, userId, onDone }: { today: string; from?: string; to?: string; userId?: string; onDone?: () => void }) {
  const router = useRouter();
  const [v, setV] = useState({ dateFrom: from ?? today, dateTo: to ?? from ?? today, type: 'vacation', halfDay: false, note: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [closed, setClosed] = useState(false);
  const [reason, setReason] = useState('');
  const halfDay = v.halfDay && v.dateFrom === v.dateTo;
  const change = (x: Partial<typeof v>) => {
    setV({ ...v, ...x });
    setClosed(false);
  };
  const values = () => ({ ...v, halfDay, note: v.note || null });
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    if (closed) {
      const failed = await sendCorrection({ action: 'absence_create', absence: values(), reason, ...(userId ? { userId } : {}) });
      setBusy(false);
      if (failed) return setMsg({ ok: false, text: failed });
      setMsg({ ok: true, text: 'Korrektur beantragt. Sie gilt, sobald sie übernommen wurde.' });
      setClosed(false);
      setReason('');
      return router.refresh();
    }
    const res = await fetch('/api/absences', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...values(), ...(userId ? { userId } : {}) }) });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      const months: Array<{ year: number; month: number }> | undefined = res.status === 409 ? d.details?.months : undefined;
      setClosed(!!months);
      return setMsg({ ok: false, text: months ? `${months.map((m) => fmtMonth(m.year, m.month)).join(', ')} ${months.length > 1 ? 'sind' : 'ist'} schon abgeschlossen. Die Abwesenheit braucht deshalb einen Korrekturantrag.` : d.error || 'Fehler' });
    }
    setMsg({ ok: true, text: `${d.absence?.status === 'approved' ? 'Eingetragen' : 'Antrag gesendet'}: ${fmtDays(d.days)}${d.left === null ? '' : `, danach ${d.left < 0 ? `fehlen ${fmtDays(-d.left)} Urlaub` : `bleiben ${fmtDays(d.left)} Urlaub`}`}.${d.absence?.status === 'approved' ? (d.unfilled ? (d.told ? ' Deine Führungskraft hat eine E-Mail mit deinen unbesetzten Schichten bekommen.' : ' Du bist in diesen Tagen eingeteilt, und deine Führungskraft konnte nicht per E-Mail informiert werden. Bitte ruf an.') : '') : ' Deine Führungskraft wurde informiert.'}` });
    setV({ ...v, halfDay: false, note: '' });
    router.refresh();
    onDone?.();
  }
  return (
    <form onSubmit={submit} className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
      <Field label="Art" htmlFor="a-type">
        <select id="a-type" className="input" value={v.type} onChange={(e) => change({ type: e.target.value })}>
          {Object.entries(ABSENCE_LABELS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Von" htmlFor="a-from">
        <input id="a-from" type="date" className="input" value={v.dateFrom} onChange={(e) => change({ dateFrom: e.target.value, dateTo: e.target.value > v.dateTo ? e.target.value : v.dateTo })} required />
      </Field>
      <Field label="Bis" htmlFor="a-to">
        <input id="a-to" type="date" className="input" value={v.dateTo} min={v.dateFrom} onChange={(e) => change({ dateTo: e.target.value })} required />
      </Field>
      <Field label="Notiz" htmlFor="a-note">
        <input id="a-note" className="input" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="optional" maxLength={500} />
      </Field>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm whitespace-nowrap">
          <input type="checkbox" checked={halfDay} disabled={v.dateFrom !== v.dateTo} onChange={(e) => setV({ ...v, halfDay: e.target.checked })} /> ½ Tag
        </label>
        <button className={closed ? 'hidden' : 'btn-primary flex-1'} disabled={busy || closed}>
          {busy ? <Spinner /> : userId ? 'Eintragen' : v.type === 'sick' ? 'Melden' : 'Beantragen'}
        </button>
      </div>
      {v.type === 'sick' && <p className="sm:col-span-2 lg:col-span-5 text-xs text-muted">Krankenstand wird nur als Tatsache und Dauer erfasst – bitte keine Diagnose in die Notiz schreiben. Die Krankmeldung an den Arbeitgeber und die ärztliche Bestätigung laufen wie bisher.</p>}
      {msg && <p className={`sm:col-span-2 lg:col-span-5 text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</p>}
      {closed && (
        <div className="sm:col-span-2 lg:col-span-5 flex flex-wrap items-end gap-3 rounded-lg bg-gray-50 border border-line p-3">
          <div className="flex-1 min-w-[12rem]">
            <Field label="Grund der Korrektur" htmlFor="a-reason">
              <input id="a-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required placeholder="z. B. Krankmeldung kam später" />
            </Field>
          </div>
          <button className="btn-primary" disabled={busy}>
            {busy ? <Spinner /> : 'Als Korrektur beantragen'}
          </button>
        </div>
      )}
    </form>
  );
}

/** Taking out an approved absence that the person may not remove alone. */
export function AskRemoval({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const failed = await sendCorrection({ action: 'absence_delete', targetId: id, reason });
    setBusy(false);
    setErr(failed);
    if (failed) return;
    setOpen(false);
    router.refresh();
  }
  return (
    <>
      <button className="btn-ghost btn-sm" onClick={() => setOpen(true)}>
        Stornieren
      </button>
      {open && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Stornierung beantragen">
          <form onSubmit={submit} className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3 text-sm">
            <h2 className="font-semibold text-lg">Stornierung beantragen</h2>
            <p>{title}</p>
            <Field label="Grund" htmlFor="ar-reason">
              <input id="ar-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required autoFocus />
            </Field>
            <p className="text-muted">Bis zur Entscheidung bleibt die Abwesenheit eingetragen.</p>
            {err && <p className="text-red-700">{err}</p>}
            <div className="flex gap-2 pt-1">
              <button className="btn-primary flex-1" disabled={busy}>
                {busy ? <Spinner /> : 'Beantragen'}
              </button>
              <button type="button" className="btn-ghost" onClick={() => setOpen(false)} disabled={busy}>
                Abbrechen
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

export function AbsenceRowActions({ id, requested }: { id: string; requested: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      {err && <span className="text-xs text-red-700">{err}</span>}
      <button
        className="btn-ghost btn-sm text-red-700"
        disabled={busy}
        onClick={async () => {
          if (!confirm(requested ? 'Antrag zurückziehen?' : 'Abwesenheit entfernen? Die Tage zählen dann wieder als normale Arbeitstage.')) return;
          setBusy(true);
          setErr(null);
          const res = await fetch(`/api/absences/${id}`, { method: 'DELETE' });
          setBusy(false);
          if (!res.ok) return setErr((await res.json().catch(() => ({}))).error || 'Fehler');
          router.refresh();
        }}
      >
        {requested ? 'Zurückziehen' : 'Entfernen'}
      </button>
    </span>
  );
}
