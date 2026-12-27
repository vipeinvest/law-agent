'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { UserRoundCheck } from 'lucide-react';
import { Sheet } from '@/components/Sheet';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import { fmtRange } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { Deputy, Gap, Leader, Told } from '@/lib/deputies';
import { useAfterTrial } from '@/components/after-trial';

type Answer = { told?: Told; error?: string };
async function call(method: 'POST' | 'DELETE', body: Record<string, unknown>): Promise<Answer> {
  const r = await fetch('/api/admin/deputies', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung.' };
}
const mailed = (told?: Told) => (told === 'sent' ? ' Die E-Mail dazu ist verschickt.' : told === 'failed' ? ' Die E-Mail dazu konnte nicht gesendet werden, bitte selbst Bescheid geben.' : '');
interface Start {
  userId: string;
  from: string;
  to: string;
}

/** Who decides for a team while the person who leads it is away. */
export function Deputies({ me, admin, today, deputies, gaps, leaders }: { me: string; admin: boolean; today: string; deputies: Deputy[]; gaps: Gap[]; leaders: Leader[] }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [open, setOpen] = useState<Start | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function remove(d: Deputy) {
    if (!confirm(`Vertretung für ${d.name} durch ${d.deputy} (${fmtRange(d.from, d.to)}) entfernen?`)) return;
    setBusy(d.id);
    const a = await call('DELETE', { id: d.id });
    setBusy(null);
    setMessage(a.error ? { ok: false, text: `Nicht entfernt: ${a.error}` } : { ok: true, text: `Vertretung durch ${d.deputy} entfernt.${mailed(a.told)}` });
    router.refresh();
  }
  const start = (from: Start) => {
    setMessage(null);
    setOpen(from);
  };

  return (
    <Card title="Vertretung" className="mb-4">
      <p className="text-sm text-muted mb-3">
        {admin ? 'Wer für ein Team entscheidet, während die Führungskraft weg ist.' : 'Wer für dein Team entscheidet, während du weg bist.'} Ohne Vertretung gehen Anträge in dieser Zeit auch an die Admins.
      </p>
      {gaps.map((g) => (
        <div key={`${g.userId} ${g.from}`} className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg bg-amber-50 px-3 py-2 text-sm" data-testid="deputy-gap">
          <span>
            {g.userId === me ? 'Du bist' : `${g.name} ist`} weg: {fmtRange(g.from, g.to)}. Es ist niemand als Vertretung eingetragen.
          </span>
          {!over && (
            <button className="btn-secondary btn-sm" aria-label={`Vertretung für ${g.name}, ${fmtRange(g.from, g.to)} eintragen`} onClick={() => start(g)}>
              Eintragen
            </button>
          )}
        </div>
      ))}
      {deputies.length > 0 && (
        <ul className="divide-y divide-line text-sm mb-3" data-testid="deputies">
          {deputies.map((d) => (
            <li key={d.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">
                  {d.deputy} für {d.name}
                </span>
                <span className="block text-muted">{fmtRange(d.from, d.to)}</span>
                {d.void ? <span className="block text-amber-800">{d.void === 'user' ? `Gilt nicht mehr: ${d.name} führt kein Team mehr oder ist nicht mehr aktiv.` : `Gilt nicht mehr: ${d.deputy} kann nicht mehr vertreten. Bitte jemand anderen eintragen.`}</span> : d.away && <span className="block text-amber-800">{d.deputy} ist in dieser Zeit selbst an einigen Tagen weg.</span>}
              </span>
              <span className="flex items-center gap-2">
                {d.from <= today && !d.void && <Badge tone="green">läuft</Badge>}
                {(admin || d.userId === me) && (
                  <button className="btn-ghost btn-sm" disabled={busy === d.id} aria-label={`Vertretung durch ${d.deputy}, ${fmtRange(d.from, d.to)} entfernen`} onClick={() => remove(d)}>
                    {busy === d.id ? <Spinner /> : 'Entfernen'}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className={message ? `text-sm mb-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}` : 'sr-only'}>
        {message?.text}
      </p>
      {!over && (
        <button className="btn-secondary btn-sm" onClick={() => start({ userId: admin ? '' : me, from: '', to: '' })}>
          <UserRoundCheck className="w-4 h-4" /> Vertretung eintragen
        </button>
      )}
      {open && (
        <EnterSheet
          start={open}
          me={me}
          admin={admin}
          today={today}
          leaders={leaders}
          onClose={() => setOpen(null)}
          onDone={(text, close) => {
            if (close) setOpen(null);
            setMessage({ ok: true, text });
            router.refresh();
          }}
        />
      )}
    </Card>
  );
}

function EnterSheet({ start, me, admin, today, leaders, onClose, onDone }: { start: Start; me: string; admin: boolean; today: string; leaders: Leader[]; onClose: () => void; onDone: (text: string, close: boolean) => void }) {
  const [v, setV] = useState({ userId: start.userId, deputyId: '', from: start.from, to: start.to });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useRef(newId());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const change = (next: Partial<typeof v>) => {
    id.current = newId();
    setV({ ...v, ...next });
  };
  const nameOf = (x: string) => leaders.find((l) => l.id === x)?.name ?? '';

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const d = await call('POST', { id: id.current, ...v });
    setBusy(false);
    if (d.error) return setError(d.error);
    onDone(`${nameOf(v.deputyId)} vertritt ${v.userId === me ? 'dich' : nameOf(v.userId)}: ${fmtRange(v.from, v.to)}.${mailed(d.told)}`, mounted.current);
  }

  return (
    <Sheet title="Vertretung eintragen" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {admin && (
          <Field label="Wer ist weg" htmlFor="dp-user">
            <select id="dp-user" className="input" value={v.userId} onChange={(e) => change({ userId: e.target.value, ...(e.target.value === v.deputyId ? { deputyId: '' } : {}) })} required>
              <option value="">Bitte wählen</option>
              {leaders.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={admin ? 'Wer vertritt' : 'Wer vertritt dich'} htmlFor="dp-deputy">
          <select id="dp-deputy" className="input" value={v.deputyId} onChange={(e) => change({ deputyId: e.target.value })} required>
            <option value="">Bitte wählen</option>
            {leaders
              .filter((l) => l.id !== v.userId)
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Erster Tag" htmlFor="dp-from">
            <input id="dp-from" type="date" className="input" value={v.from} onChange={(e) => change({ from: e.target.value })} required />
          </Field>
          <Field label="Letzter Tag" htmlFor="dp-to">
            <input id="dp-to" type="date" className="input" value={v.to} min={v.from > today ? v.from : today} onChange={(e) => change({ to: e.target.value })} required />
          </Field>
        </div>
        <p className="text-sm text-muted">Die Vertretung sieht und entscheidet in dieser Zeit alles für das Team: Anträge, Zeiten und Dienstplan. Danach endet das von selbst. Zur Wahl stehen Vorgesetzte und Admins.</p>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy}>
          {busy ? <Spinner /> : 'Eintragen'}
        </button>
      </form>
    </Sheet>
  );
}
