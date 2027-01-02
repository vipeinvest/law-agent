'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Sheet } from '@/components/Sheet';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import { parseEuro } from '@/domain/costs';
import { totalOf, type Worth } from '@/domain/journeys';
import { fmtAmount } from '@/domain/pay-items';
import { fmtDate, fmtMonth } from '@/lib/format';
import type { OpenJourney, OpenJourneys as Person } from '@/lib/journeys';
import type { LateItems, Returned as Item } from '@/lib/pay-items';
import { lateText } from './late';
import { Returned } from './Returned';

const euro = (n: number) => fmtAmount(n, 'eur');
const spanOf = (j: OpenJourney) => (j.fromDate === j.toDate ? `${fmtDate(j.fromDate)}, ${j.fromTime} – ${j.toTime}` : `${fmtDate(j.fromDate)}, ${j.fromTime} – ${fmtDate(j.toDate)}, ${j.toTime}`);

/** Journeys of the month that are not with payroll yet: looked at, taken over, or turned down one by one. */
export function OpenJourneys({ year, month, people, returned, earlier, log, canEdit }: { year: number; month: number; people: Person[]; returned: Item[]; earlier: string[]; log: { month: boolean; year: boolean }; canEdit: boolean }) {
  const router = useRouter();
  // what needs a look first is not picked by itself; a choice counts for the journeys that were there
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  // for journeys abroad the office looks up the rates, again when the journey was changed
  const [typed, setTyped] = useState<Record<string, { day: string; night: string }>>({});
  const [refusing, setRefusing] = useState<{ journey: OpenJourney; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const idOf = (j: OpenJourney) => `${j.id} ${j.version}`;
  const keyOf = (p: Person) => [p.userId, ...p.journeys.map((j) => j.version)].join(' ');
  const worth = (j: OpenJourney): Worth | null => {
    if (j.worth) return j.worth;
    const x = typed[idOf(j)];
    const day = parseEuro(x?.day ?? '');
    const night = j.nights ? parseEuro(x?.night ?? '') : 0;
    return day === null || night === null ? null : { day, night };
  };
  const list = people.map((p) => ({ ...p, missing: p.journeys.filter((j) => !worth(j)).length, amount: Math.round(p.journeys.reduce((n, j) => n + totalOf(worth(j)) * 100, 0)) / 100, look: !!p.typed || p.journeys.some((j) => !j.worth || j.shared || j.absent) }));
  const picked = list.filter((p) => p.contract && !p.missing && (chosen[keyOf(p)] ?? !p.look));

  async function call(body: object): Promise<{ count?: number; items?: number; late?: LateItems; told?: boolean; error?: string }> {
    setBusy(true);
    setMessage(null);
    setError(null);
    const r = await fetch('/api/admin/journeys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (r) router.refresh();
    return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' };
  }
  async function pay() {
    const d = await call({ action: 'pay', year, month, picks: picked.map((p) => ({ userId: p.userId, journeys: p.journeys.map((j) => ({ id: j.id, version: j.version, ...worth(j)! })) })) });
    setMessage(d.error ? { ok: false, text: d.error } : { ok: true, text: `Dienstreisen von ${d.count} ${d.count === 1 ? 'Person' : 'Personen'} ${d.items ? `übernommen. Taggeld und Nächtigungsgeld stehen unter „Zulagen und Prämien“.${lateText(d.late)}` : 'abgeschlossen, es ist nichts zu zahlen.'}` });
  }
  async function reopen(x: Item) {
    const d = await call({ action: 'reopen', id: x.id, refused: x.refused });
    setMessage(d.error ? { ok: false, text: d.error } : { ok: true, text: `${x.text}: ist wieder offen.` });
    setTimeout(() => status.current?.focus()); // the button that was pressed is gone
  }
  async function refuse(e: FormEvent) {
    e.preventDefault();
    if (!refusing) return;
    if (!reason.trim()) return setError('Bitte einen Grund angeben, damit die Person die Dienstreise richtigstellen kann.');
    const d = await call({ action: 'refuse', id: refusing.journey.id, version: refusing.journey.version, reason });
    if (d.error) return setError(d.error);
    setMessage({ ok: true, text: `Dienstreise von ${refusing.name} zurückgegeben. ${d.told ? 'Die Person weiß Bescheid.' : 'Es ging keine E-Mail hinaus, bitte sag es der Person selbst.'}` });
    setRefusing(null);
  }

  return (
    <Card id="dienstreisen" title="Dienstreisen" className="mt-4 scroll-mt-20">
      <p className="text-sm text-muted mb-3">Taggeld und Nächtigungsgeld, die noch nicht übernommen sind. Eine Dienstreise zählt zu dem Monat, in dem sie endet.{canEdit && ' Mit „Übernehmen“ kommen die Beträge zu den Zulagen und Prämien und damit in die Dateien.'}</p>
      {people.length === 0 && <p className="text-sm">Im {fmtMonth(year, month)} ist nichts offen.</p>}
      <ul className="divide-y divide-line text-sm" data-testid="open-journeys">
        {list.map((p) => (
          <li key={p.userId} className="py-2">
            <div className="flex items-start gap-2">
              {canEdit && <input type="checkbox" className="mt-1" aria-label={`Dienstreisen von ${p.name} übernehmen`} checked={picked.includes(p)} disabled={!p.contract || p.missing > 0} onChange={(e) => setChosen((c) => ({ ...c, [keyOf(p)]: e.target.checked }))} />}
              <details className="min-w-0 flex-1" open={p.journeys.some((j) => !j.worth) || undefined}>
                <summary className="cursor-pointer">
                  <span className="font-medium [overflow-wrap:anywhere]">{p.name}</span>{' '}
                  <span className="tabular-nums">
                    {euro(p.amount)} <span className="text-muted">· {p.journeys.length === 1 ? '1 Dienstreise' : `${p.journeys.length} Dienstreisen`}</span>
                  </span>
                </summary>
                <ul className="mt-2 divide-y divide-line">
                  {p.journeys.map((j) => {
                    const w = worth(j);
                    const meals = Object.values(j.meals).reduce((n, m) => n + m, 0);
                    return (
                      <li key={j.id} className="py-2">
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            {j.destination}
                            {j.country && `, ${j.country}`}
                          </span>
                          {w && <span className="tabular-nums shrink-0">{euro(totalOf(w))}</span>}
                        </div>
                        <div className="tabular-nums">{spanOf(j)}</div>
                        <div className="text-muted [overflow-wrap:anywhere]">
                          {j.purpose}
                          {j.worth && ` · Taggeld ${euro(j.worth.day)}`}
                          {j.nights > 0 && ` · ${j.nights === 1 ? '1 Nacht' : `${j.nights} Nächte`} pauschal${j.worth ? ` ${euro(j.worth.night)}` : ''}`}
                          {meals > 0 && ` · bezahlte Essen: ${meals}`}
                        </div>
                        {j.shared && <Badge tone="amber">zwei Dienstreisen an einem Tag</Badge>}
                        {j.absent && <Badge tone="amber">{j.absent}</Badge>}
                        {!j.worth && canEdit && (
                          <div className="mt-2">
                            <div className="flex flex-wrap gap-3">
                              {(j.nights > 0 ? (['day', 'night'] as const) : (['day'] as const)).map((k) => (
                                <div key={k} className="w-32">
                                  <Field label={k === 'day' ? 'Taggeld €' : 'Nächtigung €'} htmlFor={`${k}-${j.id}`}>
                                    <input id={`${k}-${j.id}`} className="input" inputMode="decimal" aria-label={`${k === 'day' ? 'Taggeld €' : 'Nächtigung €'}, ${j.destination} am ${fmtDate(j.fromDate)}`} value={typed[idOf(j)]?.[k] ?? ''} onChange={(e) => setTyped((x) => ({ ...x, [idOf(j)]: { ...(x[idOf(j)] ?? { day: '', night: '' }), [k]: e.target.value } }))} />
                                  </Field>
                                </div>
                              ))}
                            </div>
                            <p className="text-muted mt-1">Für das Ausland gelten eigene Sätze je Land. Bitte den Betrag für die ganze Dienstreise eintragen, 0 wenn nichts zusteht.</p>
                          </div>
                        )}
                        {canEdit && (
                          <button
                            className="btn-ghost btn-sm -ml-3 block"
                            disabled={busy}
                            aria-label={`Dienstreise vom ${fmtDate(j.fromDate)} von ${p.name} zurückgeben`}
                            onClick={() => {
                              setReason('');
                              setError(null);
                              setRefusing({ journey: j, name: p.name });
                            }}
                          >
                            Zurückgeben
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </details>
            </div>
            {!p.contract && (
              <p className="text-red-700 mt-1">
                Für diesen Monat ist kein Vertrag eingetragen.{' '}
                {canEdit && (
                  <a className="underline" href={`/admin/mitarbeiter/${p.userId}?tab=stammdaten`}>
                    Eintritt und Austritt prüfen
                  </a>
                )}
              </p>
            )}
            {p.missing > 0 && <p className="text-amber-800 mt-1">Es fehlt noch ein Betrag für das Ausland.</p>}
            {p.typed && <p className="text-amber-800 mt-1">Unter „Zulagen und Prämien“ steht für diesen Monat schon Taggeld oder Nächtigungsgeld ({p.typed}). Bitte prüfen, ob es für dieselben Dienstreisen ist.</p>}
            {p.journeys.some((j) => j.shared) && <p className="text-amber-800 mt-1">An einem Tag stehen zwei Dienstreisen. Zusammen können sie mehr als ein volles Taggeld ergeben, bitte ansehen.</p>}
            {p.journeys.some((j) => j.absent) && <p className="text-amber-800 mt-1">In der Zeit einer Dienstreise ist eine Abwesenheit eingetragen. Bitte ansehen, was stimmt.</p>}
          </li>
        ))}
      </ul>
      {message && (
        <p ref={status} tabIndex={-1} role="status" className={`text-sm mt-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 mt-3">
        {canEdit && people.length > 0 && (
          <button className="btn-primary btn-sm" onClick={pay} disabled={busy || !picked.length}>
            {busy ? <Spinner /> : `${euro(Math.round(picked.reduce((n, p) => n + p.amount * 100, 0)) / 100)} übernehmen`}
          </button>
        )}
        {log.month && (
          <a className="btn-secondary btn-sm" href={`/api/export/journeys?year=${year}&month=${month}&all=1`}>
            Dienstreisen {fmtMonth(year, month)}
          </a>
        )}
        {log.year && (
          <a className="btn-secondary btn-sm" href={`/api/export/journeys?year=${year}&all=1`}>
            {log.month ? `Ganzes Jahr ${year}` : `Dienstreisen ${year}`}
          </a>
        )}
      </div>
      <Returned title={returned.length === 1 ? '1 Dienstreise ist zurückgegeben oder ohne Taggeld abgeschlossen' : `${returned.length} Dienstreisen sind zurückgegeben oder ohne Taggeld abgeschlossen`} items={returned} onReopen={canEdit ? reopen : null} busy={busy} testId="returned" />
      {earlier.length > 0 && (
        <p className="text-sm text-amber-800 mt-3" data-testid="earlier-journeys">
          Offen sind auch Dienstreisen aus{' '}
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
        <Sheet title="Dienstreise zurückgeben" subtitle={`${refusing.name}, ${fmtDate(refusing.journey.fromDate)}: ${refusing.journey.destination}`} onClose={() => setRefusing(null)}>
          <form onSubmit={refuse} className="space-y-3" noValidate>
            <Field label="Grund" htmlFor="journey-reason" hint="Die Person bekommt ihn per E-Mail und kann die Dienstreise ändern. Danach steht sie wieder hier.">
              <textarea id="journey-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-focus />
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
