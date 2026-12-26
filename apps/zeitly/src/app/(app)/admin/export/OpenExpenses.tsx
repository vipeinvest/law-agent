'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Sheet } from '@/components/Sheet';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import { EXPENSE_KINDS, totalOfExpenses } from '@/domain/expenses';
import { fmtAmount } from '@/domain/pay-items';
import type { OpenExpense, OpenExpenses as Person } from '@/lib/expenses';
import { fmtDate, fmtMonth } from '@/lib/format';
import type { LateItems } from '@/lib/pay-items';
import { lateText } from './late';

const euro = (n: number) => fmtAmount(n, 'eur');

/** Expenses of the month that nobody has decided on yet: looked at with their receipt, paid, or turned down one by one. */
export function OpenExpenses({ year, month, people, settled, refused, earlier, log, canEdit }: { year: number; month: number; people: Person[]; settled: Array<{ id: string; name: string; purpose: string; amount: number; on: string }>; refused: Array<{ id: string; name: string; purpose: string; amount: number; reason: string }>; earlier: string[]; log: { month: boolean; year: boolean }; canEdit: boolean }) {
  const router = useRouter();
  // what needs a look first is not picked by itself; a choice counts for the expenses that were there
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [refusing, setRefusing] = useState<{ expense: OpenExpense; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keyOf = (p: Person) => [p.userId, ...p.expenses.map((x) => x.version)].join(' ');
  const picked = people.filter((p) => chosen[keyOf(p)] ?? (p.contract && !p.typed && p.expenses.every((x) => x.receipt && !x.twice)));
  const withWage = picked.filter((p) => p.contract);

  async function call(body: object): Promise<{ count?: number; late?: LateItems; told?: boolean; error?: string }> {
    setBusy(true);
    setMessage(null);
    setError(null);
    const r = await fetch('/api/admin/expenses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (r) router.refresh();
    return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' };
  }
  async function pay(how: 'wage' | 'direct') {
    const list = how === 'wage' ? withWage : picked;
    const sum = euro(totalOfExpenses(list.flatMap((p) => p.expenses)));
    if (how === 'direct' && !confirm(`Auslagen von ${list.length === 1 ? list[0].name : `${list.length} Personen`} über ${sum} als schon ausbezahlt vermerken? Die Lohnverrechnung bekommt dann nichts dazu.`)) return;
    const d = await call({ action: 'pay', how, year, month, picks: list.map((p) => ({ userId: p.userId, expenses: p.expenses.map((x) => ({ id: x.id, version: x.version })) })) });
    if (d.error) return setMessage({ ok: false, text: d.error });
    const who = `Auslagen von ${d.count} ${d.count === 1 ? 'Person' : 'Personen'}`;
    setMessage({ ok: true, text: how === 'wage' ? `${who} übernommen. Der Betrag steht unter „Zulagen und Prämien“.${lateText(d.late)}` : `${who} als ausbezahlt vermerkt.` });
  }
  async function reopen(x: { id: string; name: string }) {
    const d = await call({ action: 'reopen', id: x.id });
    setMessage(d.error ? { ok: false, text: d.error } : { ok: true, text: `Auslage von ${x.name} ist wieder offen.` });
  }
  async function refuse(e: FormEvent) {
    e.preventDefault();
    if (!refusing) return;
    if (!reason.trim()) return setError('Bitte einen Grund angeben, damit die Person die Auslage richtigstellen kann.');
    const d = await call({ action: 'refuse', id: refusing.expense.id, version: refusing.expense.version, reason });
    if (d.error) return setError(d.error);
    setMessage({ ok: true, text: `Auslage von ${refusing.name} zurückgegeben. ${d.told ? 'Die Person weiß Bescheid.' : 'Es ging keine E-Mail hinaus, bitte sag es der Person selbst.'}` });
    setRefusing(null);
  }

  return (
    <Card title="Auslagen" className="mt-4">
      <p className="text-sm text-muted mb-3">Was Mitarbeiter:innen für die Firma bezahlt haben und noch nicht zurückbekommen haben.{canEdit && ' „Mit dem Lohn“ gibt den Betrag zu den Zulagen und Prämien und damit in die Dateien. „Schon ausbezahlt“ ist für bar oder überwiesen, dann bekommt die Lohnverrechnung nichts dazu.'}</p>
      {people.length === 0 && <p className="text-sm">Im {fmtMonth(year, month)} ist nichts offen.</p>}
      <ul className="divide-y divide-line text-sm" data-testid="open-expenses">
        {people.map((p) => {
          const missing = p.expenses.filter((x) => !x.receipt).length;
          return (
            <li key={p.userId} className="py-2">
              <div className="flex items-start gap-2">
                {canEdit && <input type="checkbox" className="mt-1" aria-label={`Auslagen von ${p.name} auswählen`} checked={picked.includes(p)} onChange={(e) => setChosen((c) => ({ ...c, [keyOf(p)]: e.target.checked }))} />}
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer">
                    <span className="font-medium [overflow-wrap:anywhere]">{p.name}</span>{' '}
                    <span className="tabular-nums">
                      {euro(p.amount)} <span className="text-muted">· {p.expenses.length === 1 ? '1 Auslage' : `${p.expenses.length} Auslagen`}</span>
                    </span>
                  </summary>
                  <ul className="mt-2 divide-y divide-line">
                    {p.expenses.map((x) => (
                      <li key={x.id} className="py-2">
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0 [overflow-wrap:anywhere]">{x.purpose}</span>
                          <span className="tabular-nums shrink-0">{euro(x.amount)}</span>
                        </div>
                        <div className="text-muted">
                          <span className="tabular-nums">{fmtDate(x.date)}</span> · {EXPENSE_KINDS[x.kind]}
                        </div>
                        {!x.receipt && <Badge tone="amber">Beleg fehlt</Badge>} {x.twice && <Badge tone="amber">vielleicht doppelt</Badge>}
                        <div className="flex flex-wrap gap-1 -ml-3">
                          {x.receipt && (
                            <a className="btn-ghost btn-sm" href={`/api/expenses/${x.id}`} target="_blank" rel="noopener" aria-label={`Beleg über ${euro(x.amount)} von ${p.name} ansehen`}>
                              Beleg ansehen
                            </a>
                          )}
                          {canEdit && (
                            <button
                              className="btn-ghost btn-sm"
                              disabled={busy}
                              aria-label={`Auslage über ${euro(x.amount)} von ${p.name} zurückgeben`}
                              onClick={() => {
                                setReason('');
                                setError(null);
                                setRefusing({ expense: x, name: p.name });
                              }}
                            >
                              Zurückgeben
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
              {!p.contract && (
                <p className="text-amber-800 mt-1">
                  Für diesen Monat ist kein Vertrag eingetragen, mit dem Lohn geht es hier nicht.{' '}
                  {canEdit && (
                    <a className="underline" href={`/admin/mitarbeiter/${p.userId}?tab=stammdaten`}>
                      Eintritt und Austritt prüfen
                    </a>
                  )}
                </p>
              )}
              {missing > 0 && <p className="text-amber-800 mt-1">{missing === 1 ? 'Bei einer Auslage fehlt der Beleg.' : `Bei ${missing} Auslagen fehlt der Beleg.`}</p>}
              {p.typed && <p className="text-amber-800 mt-1">Unter „Zulagen und Prämien“ steht für diesen Monat schon etwas für Auslagen ({p.typed}). Bitte prüfen, ob es dieselben sind.</p>}
              {p.expenses.some((x) => x.twice) && <p className="text-amber-800 mt-1">Derselbe Beleg, oder derselbe Tag und Betrag, steht noch ein zweites Mal da. Bitte ansehen.</p>}
            </li>
          );
        })}
      </ul>
      {message && (
        <p role="status" className={`text-sm mt-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 mt-3">
        {canEdit && people.length > 0 && (
          <>
            <button className="btn-primary btn-sm" onClick={() => pay('wage')} disabled={busy || !withWage.length}>
              {busy ? <Spinner /> : `${euro(totalOfExpenses(withWage.flatMap((p) => p.expenses)))} mit dem Lohn`}
            </button>
            <button className="btn-secondary btn-sm" onClick={() => pay('direct')} disabled={busy || !picked.length}>
              {euro(totalOfExpenses(picked.flatMap((p) => p.expenses)))} schon ausbezahlt
            </button>
          </>
        )}
        {log.month && (
          <a className="btn-secondary btn-sm" href={`/api/export/expenses?year=${year}&month=${month}&all=1`}>
            Belege {fmtMonth(year, month)}
          </a>
        )}
        {log.year && (
          <a className="btn-secondary btn-sm" href={`/api/export/expenses?year=${year}&all=1`}>
            {log.month ? `Ganzes Jahr ${year}` : `Belege ${year}`}
          </a>
        )}
      </div>
      {(log.month || log.year) && <p className="text-xs text-muted mt-2">Belege kommen als ZIP mit einer Excel-Liste für die Buchhaltung.</p>}
      {settled.length > 0 && (
        <details className="text-sm mt-3">
          <summary className="cursor-pointer">Direkt ausbezahlt: {euro(totalOfExpenses(settled))}</summary>
          <ul className="mt-2 divide-y divide-line" data-testid="settled-expenses">
            {settled.map((x) => (
              <li key={x.id} className="py-2 flex items-start justify-between gap-3">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {x.name}: {x.purpose}
                  <span className="block text-muted tabular-nums">
                    {euro(x.amount)}, vermerkt am {fmtDate(x.on)}
                  </span>
                </span>
                {canEdit && (
                  <button className="btn-ghost btn-sm shrink-0" disabled={busy} onClick={() => reopen(x)} aria-label={`Auslage über ${euro(x.amount)} von ${x.name} wieder öffnen`}>
                    Wieder öffnen
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {refused.length > 0 && (
        <details className="text-sm mt-3">
          <summary className="cursor-pointer">{refused.length === 1 ? '1 Auslage ist' : `${refused.length} Auslagen sind`} zurückgegeben</summary>
          <ul className="mt-2 divide-y divide-line" data-testid="refused-expenses">
            {refused.map((x) => (
              <li key={x.id} className="py-2 flex items-start justify-between gap-3">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {x.name}: {x.purpose}, <span className="tabular-nums">{euro(x.amount)}</span>
                  <span className="block text-muted">Grund: {x.reason}</span>
                </span>
                {canEdit && (
                  <button className="btn-ghost btn-sm shrink-0" disabled={busy} onClick={() => reopen(x)} aria-label={`Auslage über ${euro(x.amount)} von ${x.name} wieder öffnen`}>
                    Wieder öffnen
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {earlier.length > 0 && (
        <p className="text-sm text-amber-800 mt-3" data-testid="earlier-expenses">
          Offen sind auch Auslagen aus{' '}
          {earlier.slice(-6).map((m, i) => (
            <span key={m}>
              {i > 0 && ', '}
              <a className="underline" href={`/admin/export?m=${m}`}>
                {fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5, 7)))}
              </a>
            </span>
          ))}
          .
        </p>
      )}
      {refusing && (
        <Sheet title="Auslage zurückgeben" subtitle={`${refusing.name}, ${fmtDate(refusing.expense.date)}: ${refusing.expense.purpose}, ${euro(refusing.expense.amount)}`} onClose={() => setRefusing(null)}>
          <form onSubmit={refuse} className="space-y-3" noValidate>
            <Field label="Grund" htmlFor="expense-reason" hint="Die Person bekommt ihn per E-Mail und kann die Auslage ändern. Danach steht sie wieder hier.">
              <textarea id="expense-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-focus />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            <button className="btn-primary w-full" disabled={busy}>
              {busy ? <Spinner /> : 'Zurückgeben'}
            </button>
          </form>
        </Sheet>
      )}
    </Card>
  );
}
