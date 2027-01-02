'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CallLink } from '@/components/CallLink';
import { Sheet } from '@/components/Sheet';
import { Badge, Spinner } from '@/components/ui';
import { whereOf } from '@/domain/places';
import { fmtDateLong, fmtH } from '@/lib/format';
import type { AskResult, AssignResult, Candidate, OtherCandidate, Replacement as Data } from '@/lib/replacement';

async function post<T>(body: unknown): Promise<{ data?: T; error?: string }> {
  const r = await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok && d ? { data: d as T } : { error: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' };
}

/** So many are asked with one request. */
const AT_ONCE = 50;
/** Of other teams the most suitable come first; a big company has hundreds. */
const FIRST = 10;

/** Who can take a shift: give it to one person, or ask several at once. */
export function Replacement({ shiftId, onClose }: { shiftId: string; onClose: (done?: string) => void }) {
  const router = useRouter();
  const [data, setData] = useState<Data | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [openNo, setShowNo] = useState<boolean | null>(null);
  /** Also looking in other teams. */
  const wide = useRef(false);
  const found = useRef<HTMLHeadingElement>(null);
  const [allOthers, setAllOthers] = useState(false);
  const load = useCallback(async () => {
    const r = await post<Data>({ action: 'candidates', id: shiftId, others: wide.current });
    if (r.data) setData(r.data);
    else setMsg({ ok: false, text: r.error! });
  }, [shiftId]);
  useEffect(() => {
    load();
  }, [load]);

  async function assign(c: Candidate) {
    if (data?.shift.known && !confirm(`${c.self ? 'Dich' : c.name} für diese Schicht einteilen? Der Plan ändert sich sofort, und alle Beteiligten bekommen eine E-Mail.`)) return;
    setBusy(c.userId);
    setMsg(null);
    const r = await post<AssignResult>({ action: 'assign', seen: data?.seen, id: shiftId, userId: c.userId });
    if (!r.data) {
      // the shift or the person has changed since the list was made
      setMsg({ ok: false, text: r.error! });
      await load();
      return setBusy(null);
    }
    setBusy(null);
    const { told, notSent, noAddress } = r.data;
    const reach = [notSent.length ? `Die E-Mail an ${notSent.join(', ')} konnte nicht gesendet werden, bitte selbst Bescheid geben.` : '', noAddress.length ? `Ohne E-Mail-Adresse, bitte Bescheid geben: ${noAddress.join(', ')}.` : ''].filter(Boolean).join(' ');
    router.refresh();
    onClose(`${c.name} übernimmt die Schicht.${told ? ` Der Plan ist für alle Beteiligten aktuell${reach ? '.' : ', sie haben eine E-Mail bekommen.'}` : ' Sie bleibt ein Entwurf, bis du die Woche veröffentlichst.'}${reach && ` ${reach}`}`);
  }
  // not sent by the version before, which can still answer while an update runs
  const same = data?.shift.same ?? 1;
  async function ask() {
    setBusy('ask');
    setMsg(null);
    const [asked, left]: [string[], string[]] = [[], []];
    let error: string | null = null;
    for (let i = 0; i < chosen.length && !error; i += AT_ONCE) {
      const r = await post<AskResult>({ action: 'ask', seen: data?.seen, id: shiftId, userIds: chosen.slice(i, i + AT_ONCE) });
      asked.push(...(r.data?.asked ?? []));
      left.push(...(r.data?.left ?? []));
      error = r.error ?? null;
    }
    if (error) left.push(error.replace(/\.$/, ''));
    if (!error || asked.length) {
      setMsg({ ok: !left.length, text: [asked.length ? `Gefragt: ${asked.join(', ')}. ${same > 1 ? 'Wer zusagt, bekommt die nächste freie Schicht, und du bekommst jedes Mal eine E-Mail.' : 'Wer zuerst zusagt, bekommt die Schicht, und du bekommst eine E-Mail.'}` : '', ...left.map((l) => `${l}.`)].filter(Boolean).join(' ') || 'Diese Personen sind schon gefragt.' });
      setChosen([]);
      await load();
      router.refresh();
    } else {
      setMsg({ ok: false, text: error });
      setChosen([]);
      await load();
    }
    setBusy(null);
  }
  async function unask() {
    setBusy('unask');
    const r = await post<{ count: number; others: number }>({ action: 'unask', id: shiftId });
    const others = r.data?.others ? 'Die übrigen Anfragen gehören zu einer gleichen Schicht, die jemand anderer plant. Nur dort lassen sie sich beenden.' : '';
    setMsg(r.error ? { ok: false, text: r.error } : { ok: !others || !!r.data!.count, text: [(r.data!.count || !others) && 'Die offenen Anfragen sind beendet.', others].filter(Boolean).join(' ') });
    await load();
    setBusy(null);
    router.refresh();
  }

  const sh = data?.shift;
  const possible = data?.candidates.filter((c) => c.fit !== 'no') ?? [];
  const not = data?.candidates.filter((c) => c.fit === 'no') ?? [];
  // when nobody can, the reasons are what matters
  const showNo = openNo ?? !possible.length;
  // whoever has said no is only asked again on purpose
  const askable = possible.filter((c) => !c.self && c.hasEmail && c.offer !== 'declined' && (c.offer !== 'open' || c.fromWish)).map((c) => c.userId);
  const all = askable.every((id) => chosen.includes(id));
  const others = data?.others;
  const open = [...possible, ...(others ?? [])].filter((c) => c.offer === 'open').length;
  const canAsk = !!sh && !sh.started;
  async function search() {
    setBusy('others');
    wide.current = true;
    await load();
    setBusy(null);
  }
  const searched = !!others;
  // the button that was pressed is gone
  useEffect(() => {
    if (searched) found.current?.focus();
  }, [searched]);
  const other = (c: OtherCandidate) => (
    <li key={c.userId} className="py-2.5 flex items-start gap-3" data-testid="other-candidate">
      <input type="checkbox" className="mt-1" aria-label={`${c.name} fragen`} disabled={busy !== null || !c.hasEmail || c.offer === 'open'} checked={chosen.includes(c.userId)} onChange={(e) => setChosen(e.target.checked ? [...chosen, c.userId] : chosen.filter((x) => x !== c.userId))} />
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{c.name}</span>
          {c.offer === 'open' && <Badge tone="blue">gefragt</Badge>}
          {c.offer === 'declined' && <Badge tone="gray">hat abgesagt</Badge>}
        </div>
        <div className="text-xs text-muted [overflow-wrap:anywhere]">
          {[!!c.shares?.length && `kann auch ${c.shares.join(', ')}`, c.department, c.lead && `Team von ${c.lead}`, c.fit === 'ask' && 'nur mit Rücksprache', !c.hasEmail && `ohne E-Mail, bitte über ${c.lead ?? 'einen Admin'} fragen`].filter(Boolean).join(' · ')}
        </div>
      </div>
    </li>
  );
  const row = (c: Candidate) => (
    <li key={c.userId} className="py-2.5 flex items-start gap-3" data-testid="candidate">
      {canAsk && c.fit !== 'no' && !c.self && (
        <input type="checkbox" className="mt-1" aria-label={`${c.name} fragen`} disabled={busy !== null || !c.hasEmail || (c.offer === 'open' && !c.fromWish)} checked={chosen.includes(c.userId)} onChange={(e) => setChosen(e.target.checked ? [...chosen, c.userId] : chosen.filter((x) => x !== c.userId))} />
      )}
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{c.name}{c.self && ' (du)'}</span>
          {c.wants && c.fit !== 'no' && <Badge tone="green">arbeitet gern</Badge>}
          {c.offer === 'open' && <Badge tone="blue">{c.fromWish ? 'automatisch gefragt' : 'gefragt'}</Badge>}
          {c.offer === 'declined' && <Badge tone="gray">hat abgesagt</Badge>}
        </div>
        {c.fit !== 'no' && (
          <div className={c.contractMinutes > 0 && c.weekMinutes > c.contractMinutes ? 'text-xs text-amber-700' : 'text-xs text-muted'}>
            Woche dann <span className="whitespace-nowrap">{fmtH(c.weekMinutes)}</span>, {c.contractMinutes > 0 ? <>Vertrag <span className="whitespace-nowrap">{fmtH(c.contractMinutes)}</span></> : 'kommt nach Bedarf'}
            {c.otherDepartment && ` · Abteilung ${c.otherDepartment}`}
            {!!c.shares?.length && ` · kann auch ${c.shares.join(', ')}`}
            {c.knowsPlace && ' · kennt den Ort'}
            {c.worksAnyway && ' · arbeitet laut Vertrag an diesem Tag'}
            {canAsk && !c.hasEmail && ' · ohne E-Mail, bitte anrufen'}
          </div>
        )}
        {/* not sent by the version before, which can still answer while an update runs */}
        {c.phone && !c.self && (
          <div className="text-xs">
            <CallLink phone={c.phone} name={c.name} />
          </div>
        )}
        {c.reasons.map((r) => (
          <div key={r} className="text-xs text-muted [overflow-wrap:anywhere]">
            {r}
          </div>
        ))}
      </div>
      {c.fit !== 'no' && (
        <button className="btn-secondary btn-sm shrink-0" onClick={() => assign(c)} disabled={busy !== null} aria-label={`${c.name} einteilen`}>
          {busy === c.userId ? <Spinner /> : 'Einteilen'}
        </button>
      )}
    </li>
  );

  return (
    <Sheet
      title={sh && !sh.person ? 'Wer übernimmt die Schicht?' : 'Ersatz finden'}
      onClose={() => onClose()}
      subtitle={
        sh && (
          <>
            {fmtDateLong(sh.date)}, {sh.start}–{sh.end} · {whereOf(sh.location, sh.project)}
            {/* not sent by the version before, which can still answer while an update runs */}
            {!!sh.needs?.length && ` · braucht ${sh.needs.join(', ')}`}
            <br />
            {sh.person ? `bisher ${sh.person}${sh.away ? ` (${sh.away})` : sh.wish ? ' (möchte abgeben)' : ''}` : 'noch niemand eingeteilt'}
          </>
        )
      }
    >
        {!data && !msg && <Spinner />}
        {msg && (
          <p role="status" className={`text-sm rounded-lg px-3 py-2 mb-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
            {msg.text}
          </p>
        )}
        {sh?.over ? (
          <p className="text-sm">Diese Schicht ist schon vorbei.</p>
        ) : (
          data && (
            <>
              {sh!.problems.length > 0 && (
                <div className="text-sm rounded-lg bg-amber-50 text-amber-900 px-3 py-2 mb-2">
                  Zu dieser Schicht selbst, egal wer sie übernimmt: {sh!.problems.join('; ')}
                </div>
              )}
              {canAsk && same > 1 && (
                <p className="text-sm rounded-lg bg-blue-50 text-blue-900 px-3 py-2 mb-2" data-testid="same-shifts">
                  Diese Schicht ist noch {same}-mal frei.{!open && ' Frag alle auf einmal: Wer zusagt, bekommt die nächste.'}
                </p>
              )}
              {canAsk && askable.length > 2 && (
                <button className="btn-ghost btn-sm" onClick={() => setChosen(all ? chosen.filter((id) => !askable.includes(id)) : [...new Set([...chosen, ...askable])])} disabled={busy !== null}>
                  {all ? 'Niemanden auswählen' : `Alle ${askable.length} auswählen`}
                </button>
              )}
              {!!sh!.skills?.length && possible.length > 0 && !possible.some((c) => c.shares?.length) && !others?.some((c) => c.shares?.length) && (
                <p className="text-sm rounded-lg bg-amber-50 text-amber-900 px-3 py-2 mb-2" data-testid="nobody-shares">
                  {sh!.person} hat „{sh!.skills.join('“, „')}“ hinterlegt, sonst niemand{data.teams && !others ? ' in deinem Plan' : ''}, der Zeit hätte. Braucht die Schicht das?
                </p>
              )}
              {possible.length ? <ul className="divide-y divide-line">{possible.map(row)}</ul> : <p className="text-sm py-2">Von den Personen in deinem Plan kann niemand diese Schicht übernehmen.</p>}
              {canAsk && data.teams && !others && (
                <button className="btn-ghost btn-sm border border-line mt-2" onClick={search} disabled={busy !== null}>
                  {busy === 'others' ? <Spinner /> : 'Auch in anderen Teams suchen'}
                </button>
              )}
              {canAsk && others && (
                <section className="mt-4" aria-labelledby="others-title">
                  <h3 id="others-title" ref={found} tabIndex={-1} className="font-semibold text-sm">
                    Aus anderen Teams{others.length > 0 && ` (${others.length})`}
                  </h3>
                  {others.length ? (
                    <>
                      <p className="text-xs text-muted">Hier kannst du nur fragen. Wer zusagt, hat die Schicht, und die eigene Führungskraft bekommt eine E-Mail.</p>
                      <ul className="divide-y divide-line">{(allOthers ? others : others.slice(0, FIRST)).map(other)}</ul>
                      {!allOthers && others.length > FIRST && (
                        <button className="btn-ghost btn-sm" onClick={() => setAllOthers(true)}>
                          Alle {others.length} zeigen
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="text-sm py-2">Auch dort ist zu dieser Zeit niemand frei.</p>
                  )}
                </section>
              )}
              {canAsk && (possible.length > 0 || !!others?.length) && (
                <div className="flex flex-wrap items-center gap-2 mt-3">
                  <button className="btn-primary" onClick={ask} disabled={busy !== null || !chosen.length}>
                    {busy === 'ask' ? <Spinner /> : chosen.length === 1 ? '1 Person fragen' : chosen.length ? `${chosen.length} Personen fragen` : 'Ausgewählte fragen'}
                  </button>
                  {open > 0 && (
                    <button className="btn-ghost btn-sm" onClick={unask} disabled={busy !== null}>
                      Offene Anfragen beenden
                    </button>
                  )}
                </div>
              )}
              {not.length > 0 && (
                <div className="mt-3">
                  <button className="text-sm underline text-muted" onClick={() => setShowNo(!showNo)} aria-expanded={showNo}>
                    {not.length} {not.length === 1 ? 'Person' : 'Personen'} nicht möglich
                  </button>
                  {showNo && <ul className="divide-y divide-line">{not.map(row)}</ul>}
                </div>
              )}
              <p className="text-xs text-muted mt-3">
                Geprüft sind die Höchstarbeitszeit am Tag und in der Woche, Pausen und Ruhezeiten, nicht aber der Durchschnitt über 17 Wochen und Sonderregeln wie Kollektivvertrag oder Mutterschutz. Innerhalb von zwei Wochen vor der Schicht braucht eine Änderung in der Regel das Einverständnis der Person (§ 19c AZG).
                {!sh!.known && ' Die Schicht ist noch nicht veröffentlicht. „Einteilen“ ändert nur den Entwurf. Wer auf eine Anfrage zusagt, hat sie sofort im Plan.'}
              </p>
            </>
          )
        )}
    </Sheet>
  );
}
