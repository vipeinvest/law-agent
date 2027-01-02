'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { BellRing } from 'lucide-react';
import { whileOpen } from '@/components/after-trial';
import { Field, Spinner } from '@/components/ui';
import { clockEnd, typedBreak, type PlannedStop } from '@/lib/clock';

async function post(url: string, body: object): Promise<string | null> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (!res) return 'Keine Verbindung. Bitte nochmals versuchen.';
  return res.ok ? null : (await res.json().catch(() => ({}))).error || 'Fehler';
}

/** Sends one person a mail with what is open in the month. */
export const RemindButton = whileOpen(RemindButtonNow);
function RemindButtonNow({ userId, year, month }: { userId: string; year: number; month: number }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function run() {
    setBusy(true);
    const error = await post('/api/periods', { action: 'remind', userId, year, month });
    setBusy(false);
    setMsg(error ? { ok: false, text: error } : { ok: true, text: 'Erinnerung gesendet.' });
  }
  if (msg) return <span role="status" className={`text-xs ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</span>;
  return (
    <button className="btn-ghost btn-sm" onClick={run} disabled={busy} title="Per E-Mail an die offenen Tage erinnern">
      {busy ? <Spinner /> : <BellRing className="w-4 h-4" />} Erinnern
    </button>
  );
}

/** The same for several people, one after the other; says who could not be reached. */
export const RemindAll = whileOpen(RemindAllNow);
function RemindAllNow({ people, year, month }: { people: Array<{ id: string; name: string }>; year: number; month: number }) {
  const [at, setAt] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  async function run() {
    setMsg(null);
    const failed: string[] = [];
    for (const [i, p] of people.entries()) {
      setAt(i + 1);
      const error = await post('/api/periods', { action: 'remind', userId: p.id, year, month });
      if (error) failed.push(error.includes(p.name) ? error : `${p.name}: ${error}`);
    }
    setAt(null);
    const sent = people.length - failed.length;
    setMsg([`${sent || 'Keine'} ${sent === 1 ? 'Erinnerung' : 'Erinnerungen'} gesendet.`, ...failed].join(' '));
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
      <button className="btn-secondary btn-sm" onClick={run} disabled={at !== null}>
        {at !== null ? <Spinner /> : <BellRing className="w-4 h-4" />} {at !== null ? `${at} von ${people.length}` : `Alle ${people.length} erinnern`}
      </button>
      <span role="status" className="text-sm text-muted">{msg}</span>
    </div>
  );
}

/** Takes the access from somebody who left. */
export function EndAccess({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!confirm(`Zugang von ${name} jetzt beenden? Die Person kann sich dann nicht mehr anmelden und auch ihre Dokumente nicht mehr öffnen. Alle Aufzeichnungen bleiben erhalten.`)) return;
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/users', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, active: false }) }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.refresh();
    else setError(res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.');
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
      <button className="btn-secondary btn-sm" onClick={run} disabled={busy}>
        {busy ? <Spinner /> : 'Zugang beenden'}
      </button>
    </span>
  );
}

/** Ends the forgotten clock of somebody in the team. */
export function EndClock({ userId, startedAt, timeZone, clocked, planned }: { userId: string; startedAt: string; timeZone: string; /** the person clocked a break */ clocked: boolean; /** end of the shift */ planned?: PlannedStop | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // the plan is only a suggestion, whoever books it gives a reason
  const [end, setEnd] = useState(planned?.end ?? '');
  const [pause, setPause] = useState(planned?.breakMinutes ? String(planned.breakMinutes) : '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(body: object) {
    setBusy(true);
    setError(null);
    const failed = await post('/api/admin/timer', { userId, startedAt, reason, ...body });
    setBusy(false);
    if (failed) return setError(failed);
    router.refresh();
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const breakMinutes = typedBreak(pause);
    if (breakMinutes === null) return setError('Bitte die Pause in Minuten angeben, z. B. 30.');
    send({ action: 'stop', endedAt: clockEnd(startedAt, end, timeZone), breakMinutes: clocked ? 0 : breakMinutes });
  }
  if (!open)
    return (
      <button className="btn-secondary btn-sm" onClick={() => setOpen(true)}>
        Ende eintragen
      </button>
    );
  return (
    <form className="basis-full flex flex-wrap items-end gap-2" onSubmit={submit}>
      <Field label={planned ? 'Arbeitsende (laut Plan)' : 'Arbeitsende'} htmlFor={`end-${userId}`}>
        <input id={`end-${userId}`} type="time" className="input w-32 tabular-nums" value={end} onChange={(e) => setEnd(e.target.value)} required autoFocus />
      </Field>
      {!clocked && (
        <Field label="Pause (min)" htmlFor={`pause-${userId}`}>
          <input id={`pause-${userId}`} inputMode="numeric" className="input w-24 tabular-nums" value={pause} onChange={(e) => setPause(e.target.value)} placeholder="0" />
        </Field>
      )}
      <div className="flex-1 min-w-[12rem]">
        <Field label="Grund (sieht auch die Person)" htmlFor={`why-${userId}`}>
          <input id={`why-${userId}`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={200} placeholder="z. B. laut Rücksprache" required />
        </Field>
      </div>
      <button className="btn-primary" disabled={busy}>
        {busy ? <Spinner /> : 'Buchen'}
      </button>
      <button type="button" className="btn-ghost text-red-700" disabled={busy || reason.trim().length < 3} onClick={() => confirm('Uhr verwerfen? Die Zeit wird dann nicht gebucht.') && send({ action: 'discard' })}>
        Verwerfen
      </button>
      {error && <p className="basis-full text-sm text-red-700">{error}</p>}
    </form>
  );
}
