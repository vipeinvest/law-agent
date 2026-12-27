'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { useAfterTrial, whileOpen } from '@/components/after-trial';
import { HoursInput } from '@/components/HourInputs';
import { Sheet } from '@/components/Sheet';
import { formatHoursInput, parseHours } from '@/domain/hours';
import type { AccountBooking, Settlement } from '@/domain/settlement';
import { fmtH, fmtMonth } from '@/lib/format';
import { newId } from '@/lib/offline-queue';

interface Month {
  userId: string;
  year: number;
  month: number;
}

function useSend() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(body: object, method = 'POST'): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/time-account', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    else router.refresh();
    return !!res?.ok;
  }
  return { busy, error, setError, send };
}

const RULES: Record<Settlement['rule'], string> = { pay: 'auszahlen', time: 'als Zeit gutschreiben', covered: 'mit All-in abgegolten' };

/** Paid or kept as time: the rule decides, and here somebody decides otherwise for one month. */
export const OvertimeDecision = whileOpen(OvertimeDecisionNow);
function OvertimeDecisionNow({ userId, year, month, name, settlement: x, hours, ownChoice }: Month & { name: string; settlement: Settlement; hours: { ot50: number; ot100: number; extra: number }; ownChoice: boolean }) {
  const { busy, error, setError, send } = useSend();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<string>(x.decided ?? 'rule');
  const parts = [
    { key: 'pay50', label: 'Überstunden 50 %', most: hours.ot50, now: x.paid50 },
    { key: 'pay100', label: 'Überstunden 100 %', most: hours.ot100, now: x.paid100 },
    { key: 'payExtra', label: 'Mehrarbeit (Teilzeit)', most: hours.extra, now: x.paidExtra },
  ].filter((p) => p.most > 0);
  const [split, setSplit] = useState<Record<string, string>>(Object.fromEntries(parts.map((p) => [p.key, formatHoursInput(p.now)])));

  async function save(e: FormEvent) {
    e.preventDefault();
    const pays: Record<string, number> = {};
    if (mode === 'split')
      for (const p of parts) {
        const minutes = parseHours(split[p.key]);
        if (minutes === null || minutes > p.most) return setError(`${p.label}: Bitte Stunden zwischen 0 und ${formatHoursInput(p.most)} angeben.`);
        pays[p.key] = minutes;
      }
    if (await send({ action: 'decide', userId, year, month, mode, ...pays })) setOpen(false);
  }

  const overtime = hours.ot50 + hours.ot100 > 0;
  const byRule = overtime && hours.extra > 0 && x.rule !== x.ruleExtra ? `Überstunden ${RULES[x.rule]}, Mehrarbeit ${RULES[x.ruleExtra]}` : RULES[overtime ? x.rule : x.ruleExtra];
  const choices = [
    ['rule', `Nach Regel: ${byRule}`],
    ['pay', 'Alles auszahlen'],
    ['time', 'Alles als Zeit gutschreiben'],
    ['split', 'Aufteilen'],
  ];
  return (
    <>
      <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen(true)} aria-label={`Überstunden von ${name} im ${fmtMonth(year, month)} abrechnen`} data-testid="decide-overtime">
        {x.decided ? 'Entscheidung ändern' : 'Anders entscheiden'}
      </button>
      {open && (
        <Sheet title="Überstunden abrechnen" subtitle={`${name} · ${fmtMonth(year, month)} · ${parts.map((p) => `${p.label.replace(' (Teilzeit)', '')} ${fmtH(p.most)}`).join(', ')}`} onClose={() => setOpen(false)}>
          <form onSubmit={save} className="space-y-3 text-sm">
            <fieldset>
              <legend className="sr-only">Was mit den Stunden geschieht</legend>
              {choices.map(([value, label]) => (
                <label key={value} className="flex items-center gap-3 min-h-[2.75rem]">
                  <input type="radio" name="ot-mode" className="w-5 h-5" checked={mode === value} onChange={() => setMode(value)} /> {label}
                </label>
              ))}
            </fieldset>
            {mode === 'split' && (
              <div className="grid grid-cols-2 gap-3">
                {parts.map((p) => (
                  <Field key={p.key} label={`${p.label} auszahlen`} htmlFor={`ot-${p.key}`} hint={`von ${fmtH(p.most)}, der Rest bleibt Zeit`}>
                    <HoursInput id={`ot-${p.key}`} value={split[p.key]} onChange={(text) => setSplit({ ...split, [p.key]: text })} />
                  </Field>
                ))}
              </div>
            )}
            {ownChoice && <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">In diesem Monat gab es Tage über 10 h oder Wochen über 50 h. Bei den Überstunden darüber entscheidet die Person selbst, ob sie Geld oder Zeitausgleich möchte (§ 10 Abs 4 AZG). Bitte frag vorher nach.</p>}
            {error && (
              <p role="alert" className="text-red-700">
                {error}
              </p>
            )}
            <button className="btn-primary w-full" disabled={busy}>
              {busy ? <Spinner /> : 'Übernehmen'}
            </button>
          </form>
        </Sheet>
      )}
    </>
  );
}

const KINDS: Record<AccountBooking['kind'], string> = { correction: 'Korrektur', payout: 'Guthaben ausbezahlt, ohne Zuschlag', payout50: 'Guthaben ausbezahlt, mit 50 % Zuschlag' };

/** Changes of the time account by hand, for admins. */
export function AccountBookings({ userId, year, month, bookings, settling, closed }: Month & { bookings: AccountBooking[]; settling: boolean; closed: boolean }) {
  const over = useAfterTrial();
  const { busy, error, setError, send } = useSend();
  const [kind, setKind] = useState<AccountBooking['kind']>('correction');
  const [v, setV] = useState({ hours: '', reason: '' });
  const [request, setRequest] = useState(newId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minutes = parseHours(v.hours, { signed: kind === 'correction' });
    if (!minutes) return setError(kind === 'correction' ? 'Bitte Stunden mit + oder − angeben, z. B. -12,5 oder 3:30.' : 'Bitte angeben, wie viele Stunden ausbezahlt werden, z. B. 12,5.');
    if (kind === 'correction' && !v.reason.trim()) return setError('Bitte einen Grund angeben. Die Person sieht ihn bei ihrem Monat.');
    if (await send({ action: 'book', userId, year, month, kind, minutes, reason: v.reason, request })) {
      setV({ hours: '', reason: '' });
      setRequest(newId());
    }
  }

  return (
    <div className="text-sm">
      {bookings.length > 0 && (
        <ul className="divide-y divide-line mb-2" data-testid="account-bookings">
          {bookings.map((b) => (
            <li key={b.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium tabular-nums">{fmtH(b.minutes, true)}</span> {KINDS[b.kind]}
                {b.reason && <span className="text-muted">: {b.reason}</span>}
              </span>
              {!closed && !over && (
                <button type="button" className="btn-ghost btn-sm" disabled={busy} aria-label={`${KINDS[b.kind]} ${fmtH(b.minutes, true)} entfernen`} onClick={() => confirm('Diesen Eintrag entfernen? Das Zeitkonto wird neu berechnet.') && send({ id: b.id }, 'DELETE')}>
                  Entfernen
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {over ? null : closed ? (
        <p className="text-muted">Der Monat ist freigegeben. Korrekturen trägst du im nächsten offenen Monat ein.</p>
      ) : (
        <details>
          <summary className="cursor-pointer py-2 font-medium">Zeitkonto korrigieren{settling && ' oder Guthaben auszahlen'}</summary>
          <form onSubmit={submit} noValidate className="space-y-3 pt-2">
            {settling && (
              <Field label="Art" htmlFor="tb-kind">
                <select id="tb-kind" className="input" value={kind} onChange={(e) => setKind(e.target.value as AccountBooking['kind'])}>
                  <option value="correction">Korrektur (+ oder −)</option>
                  <option value="payout">Guthaben auszahlen, Zuschlag ist schon enthalten</option>
                  <option value="payout50">Guthaben auszahlen, mit 50 % Zuschlag</option>
                </select>
              </Field>
            )}
            <div className="grid sm:grid-cols-2 gap-3 items-start">
              <Field label={kind === 'correction' ? 'Stunden (+ oder −)' : 'Stunden, die ausbezahlt werden'} htmlFor="tb-hours">
                <HoursInput id="tb-hours" signed={kind === 'correction'} value={v.hours} onChange={(hours) => setV({ ...v, hours })} />
              </Field>
              <Field label={kind === 'correction' ? 'Grund' : 'Grund (optional)'} htmlFor="tb-reason" hint="Die Person sieht ihn bei ihrem Monat.">
                <input id="tb-reason" className="input" maxLength={200} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />
              </Field>
            </div>
            {kind !== 'correction' && <p className="text-muted">{kind === 'payout' ? 'Für Stunden, deren Zuschlag schon als Zeit gutgeschrieben wurde.' : 'Zum Beispiel für Gleitzeitguthaben, das über die Periode hinaus nicht übertragen werden kann.'} Die Stunden gehen mit diesem Monat an die Lohnverrechnung und werden vom Zeitkonto abgezogen.</p>}
            <button className="btn-secondary btn-sm" disabled={busy}>
              {busy ? <Spinner /> : 'Am Zeitkonto eintragen'}
            </button>
          </form>
        </details>
      )}
      {error && (
        <p role="alert" className="text-red-700 mt-2">
          {error}
        </p>
      )}
    </div>
  );
}
