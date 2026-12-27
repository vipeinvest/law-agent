'use client';
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BellRing } from 'lucide-react';
import { Card, Spinner } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtDays, fmtNumber } from '@/lib/format';
import { reminderState } from '@/lib/reminder-state';
import type { OldVacation as Person } from '@/lib/vacation-reminders';
import { useAfterTrial } from '@/components/after-trial';

/** Vacation that can lapse with the end of the year: who has some, and who was told. */
export function OldVacation({ people, year, byApp, left, sample, timeZone }: { people: Person[]; year: number; byApp: string[]; left: string[]; sample: { title: string; text: string }; timeZone: string }) {
  const router = useRouter();
  const over = useAfterTrial();
  /** Ticked or unticked by hand; otherwise everybody left to the managers who still can take all days, and has none that may have lapsed. */
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const isIn = (p: Person) => p.reachable && (chosen[p.id] ?? (left.includes(p.id) && !p.lapsed && !(p.workdays !== null && p.workdays < p.old)));
  const picked = people.filter(isIn);

  async function send(userIds: string[], written = false) {
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/admin/vacation-reminders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userIds, written }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setMsg({ ok: false, text: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' });
    setChosen({});
    setMsg({ ok: true, text: [d.told.length && `${written ? 'Vermerkt' : 'Hinweis gesendet'}: ${d.told.join(', ')}.`, d.skipped.length && `Nicht mehr nötig oder nicht erreichbar: ${d.skipped.join(', ')}.`].filter(Boolean).join(' ') });
    router.refresh();
  }

  return (
    <div id="alter-urlaub" className="scroll-mt-20">
      <Card title={`Urlaub aus ${year - 2} oder früher`} className="mb-4">
        <p className="text-sm text-muted mb-3">
          Diese Tage können verjähren: frühestens mit Ende {year}, und in der Regel nur, wenn die Person rechtzeitig aufgefordert und auf die Verjährung hingewiesen wurde (OGH 8 ObA 23/23z). Der Hinweis kommt in die App und per E-Mail; wann er gesendet und gelesen wurde, steht 7 Jahre beim Urlaubskonto der Person.
        </p>
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void send(picked.map((p) => p.id));
          }}
        >
          <ul className="divide-y divide-line text-sm" data-testid="old-vacation">
            {people.map((p) => (
              <li key={p.id}>
                <label className="flex items-start gap-3 py-2 min-h-[2.75rem]">
                  {!over && <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0" checked={isIn(p)} disabled={!p.reachable || busy} onChange={(e) => setChosen({ ...chosen, [p.id]: e.target.checked })} />}
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="font-medium">{p.name}</span> <span className="tabular-nums">{fmtDays(p.old)}</span>
                    <span className="block text-muted">
                      {p.last ? reminderState(p.last, timeZone) : 'Noch kein Hinweis'}
                      {p.readBefore && `, ein früherer gelesen am ${fmtDateTime(p.readBefore, timeZone)}`}
                      {p.last && !p.told && `. Er galt für ${fmtDays(p.last.days)}`}
                    </span>
                    {!over && !p.told && byApp.includes(p.id) && <span className="block text-muted">Bekommt den Hinweis automatisch am nächsten Arbeitstag, frühestens im Februar.</span>}
                    {!over && !p.reachable && left.includes(p.id) && <span className="block text-amber-800">Sieht in der App keine Mitteilungen. Bitte schriftlich auffordern, eine Kopie aufheben und hier vermerken.</span>}
                    {p.workdays !== null && p.workdays < p.old && (
                      <span className="block text-amber-800">
                        Bis {fmtDate(`${year}-12-31`)} {p.workdays === 1 ? 'bleibt nur 1 freier Arbeitstag' : p.workdays ? `bleiben nur ${fmtNumber(p.workdays)} freie Arbeitstage` : 'bleibt kein freier Arbeitstag'}. Vereinbare die Tage direkt, und lass stehen, was sich nicht mehr ausgeht.
                      </span>
                    )}
                  </span>
                </label>
                {p.lapsed > 0 && (
                  <p className="text-amber-800 pl-8 pb-2">
                    {fmtDays(p.lapsed)} davon aus {year - 3} oder früher: Darauf wurde schon in einem früheren Jahr hingewiesen, sie können verjährt sein. Ein neuer Hinweis nennt sie wieder als offen. Kläre das zuerst im{' '}
                    <Link href={`/admin/mitarbeiter/${p.id}?tab=urlaub`} className="underline">
                      Urlaubskonto
                    </Link>
                    .
                  </p>
                )}
                {!over && !p.reachable && left.includes(p.id) && (
                  <button type="button" className="btn-ghost btn-sm border border-line ml-8 mb-2" disabled={busy} aria-label={`Vermerken: ${p.name} schriftlich aufgefordert`} onClick={() => confirm(`Vermerken, dass ${p.name} schriftlich aufgefordert wurde, ${fmtDays(p.old)} alten Urlaub zu nehmen, und dass auf die Verjährung hingewiesen wurde?`) && void send([p.id], true)}>
                    Schriftlich erledigt
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!over && <details className="text-sm my-3">
            <summary className="cursor-pointer text-muted">Diesen Text bekommt jede Person</summary>
            <div className="mt-2 rounded-lg border border-line p-3">
              <p className="font-medium">{sample.title}</p>
              <p className="whitespace-pre-line text-muted mt-1">{sample.text}</p>
            </div>
            <p className="text-xs text-muted mt-2">Mit den eigenen Tagen. Wer eine andere Sprache eingestellt hat, bekommt ihn in dieser Sprache und auf Deutsch.</p>
          </details>}
          {msg && (
            <p role="status" className={`text-sm rounded-lg px-3 py-2 mb-3 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
              {msg.text}
            </p>
          )}
          {!over && <button className="btn-secondary btn-sm" disabled={busy || !picked.length}>
            {busy ? <Spinner /> : <BellRing className="w-4 h-4" />} {picked.length > 1 ? `${picked.length} Personen hinweisen` : picked.length ? `${picked[0].name} hinweisen` : 'Hinweisen'}
          </button>}
        </form>
      </Card>
    </div>
  );
}
