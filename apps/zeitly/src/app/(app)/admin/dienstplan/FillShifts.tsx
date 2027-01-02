'use client';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/ui';
import { Sheet } from '@/components/Sheet';
import { fmtH } from '@/lib/format';

type Why = 'asked' | 'over' | 'ask' | 'days' | 'hours' | 'nobody';
export interface FillResult {
  given: Array<{ id: string; userId: string; departmentId: string | null }>;
  left: Partial<Record<Why, number>> | null;
}
interface Person {
  userId: string;
  name: string;
  left: number;
  chosen: boolean;
}

const WHY: Record<Why, string> = { ask: 'geht nur mit Bedenken, tipp sie an', days: 'nur an einem freien Wochentag, tipp sie an', nobody: 'niemand kann', hours: 'keine Vertragsstunden mehr frei', asked: 'schon angefragt', over: 'schon vorbei' };
export function leftText(left: NonNullable<FillResult['left']>): string {
  const all = (Object.keys(WHY) as Why[]).filter((k) => left[k]);
  const n = all.reduce((sum, k) => sum + left[k]!, 0);
  return `${n === 1 ? 'Eine bleibt' : `${n} bleiben`} offen: ${all.map((k) => `${all.length > 1 ? `${left[k]}-mal ` : ''}${WHY[k]}`).join(', ')}.`;
}

/** Open shifts are given out one after the other; whoever plans says who comes into question. */
export function FillShifts({ monday, shifts, of, onDone, onClose }: { monday: string; shifts: Array<{ id: string; date: string; start: string; needs: string[] }>; /** only these people; null: all */ of: string[] | null; onDone: (r: FillResult) => void; onClose: () => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function send(body: object) {
    const r = await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    return r?.ok ? { d } : { error: r ? (d?.error as string) || 'Das hat nicht funktioniert. Bitte noch einmal versuchen.' : 'Keine Verbindung. Bitte noch einmal versuchen.', gone: r?.status === 404 };
  }
  useEffect(() => {
    void send({ action: 'fill_who', monday }).then(({ d, error }) => {
      if (error) return setError(error);
      const all = (d.people as Person[]).filter((p) => !of || of.includes(p.userId));
      setPeople(all);
      setChosen(new Set(all.filter((p) => p.chosen && p.left > 0).map((p) => p.userId)));
    });
    // once, when the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function fill() {
    setError(null);
    const given: FillResult['given'] = [];
    const left: Partial<Record<Why, number>> = {};
    // what only some can do comes first, before their hours are gone
    const order = [...shifts].sort((a, b) => Number(!a.needs.length) - Number(!b.needs.length) || (a.date + a.start).localeCompare(b.date + b.start));
    for (const [i, x] of order.entries()) {
      setDone(i);
      const { d, error, gone } = await send({ action: 'fill', id: x.id, userIds: [...chosen] });
      if (gone) continue; // somebody else was quicker
      if (error) {
        setDone(null);
        // what is given out already stays, and can be taken back on the page
        if (given.length) return onDone({ given, left: null });
        return setError(error);
      }
      if (d.userId) given.push({ id: x.id, userId: d.userId, departmentId: d.departmentId });
      else left[d.why as Why] = (left[d.why as Why] ?? 0) + 1;
    }
    onDone({ given, left: Object.keys(left).length ? left : null });
  }
  const running = done !== null;
  return (
    <Sheet title="Offene Schichten besetzen" subtitle="Nach Gesetz, Vertragsstunden, Abwesenheiten, Qualifikationen und Wünschen. Alles bleibt ein Entwurf, bis du die Woche veröffentlichst." onClose={() => !running && onClose()}>
      {error && <p role="alert" className="text-sm text-red-700 mb-3">{error}</p>}
      {!people && !error && <Spinner />}
      {people && (
        <>
          {people.length === 0 ? (
            <p className="text-sm text-muted">Hier ist niemand mit vereinbarten Wochenstunden. Tipp eine offene Schicht an, um jemanden einzuteilen.</p>
          ) : (
            <fieldset disabled={running} data-testid="fill-people">
              <legend className="label">Wer darf eingeteilt werden?</legend>
              <ul className="divide-y divide-line">
                {people.map((p) => (
                  <li key={p.userId}>
                    <label className="flex items-center gap-3 py-2.5 text-sm cursor-pointer">
                      <input type="checkbox" className="w-5 h-5 shrink-0 accent-brand" checked={chosen.has(p.userId)} onChange={(e) => setChosen((was) => new Set(e.target.checked ? [...was, p.userId] : [...was].filter((x) => x !== p.userId)))} />
                      <span className="min-w-0 mr-auto [overflow-wrap:anywhere]">{p.name}</span>
                      <span className="text-muted tabular-nums whitespace-nowrap">{p.left ? `${fmtH(p.left)} frei` : 'voll verplant'}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          <p className="text-xs text-muted mt-3">Wer keine festen Wochenstunden hat, steht nicht in der Liste. Solche Aushilfen teilst du selbst ein oder fragst sie an.</p>
          <button className="btn-primary w-full mt-4" onClick={fill} disabled={running || !chosen.size}>
            {running ? <span aria-live="polite">{`Schicht ${done + 1} von ${shifts.length} …`}</span> : shifts.length === 1 ? 'Eine Schicht besetzen' : `${shifts.length} Schichten besetzen`}
          </button>
        </>
      )}
    </Sheet>
  );
}
