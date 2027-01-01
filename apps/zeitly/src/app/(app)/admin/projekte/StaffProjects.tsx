'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAfterTrial } from '@/components/after-trial';
import { Field, Spinner } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { parseEuro } from '@/domain/costs';
import { secondName } from '@/domain/project-label';

interface Unused { id: string; code: string; name: string; customer: string | null; last: string | null }
const DAYS = 60;
const count = (n: number) => (n === 1 ? '1 Auftrag' : `${n} Aufträge`);

async function post(url: string, method: string, body: object) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await res?.json().catch(() => null);
  return res?.ok && d ? { ok: true as const, d } : { ok: false as const, error: (d?.error as string) || 'Keine Verbindung. Bitte nochmals versuchen.' };
}

/** Workshops and trades: many short jobs, entered by whoever works on them, and closed again when they are done. */
export function StaffProjects({ allowed, rate, open }: { allowed: boolean; rate: number | null; open: number }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [on, setOn] = useState(allowed);
  const [price, setPrice] = useState(rate === null ? '' : rate.toFixed(2).replace('.', ',').replace(/,00$/, ''));
  const [days, setDays] = useState(String(DAYS));
  const [list, setList] = useState<Unused[] | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'rule' | 'look' | 'close' | null>(null);
  const [said, setSaid] = useState<{ at: 'rule' | 'unused'; text: string; bad?: boolean } | null>(null);
  if (over) return null;

  async function saveRule() {
    const staffProjectRate = price.trim() ? parseEuro(price) : null;
    if (price.trim() && (staffProjectRate === null || staffProjectRate > 9999)) return setSaid({ at: 'rule', text: 'Bitte den Stundensatz als Betrag angeben, z. B. 98 oder 98,50.', bad: true });
    setBusy('rule');
    const r = await post('/api/admin/org', 'PATCH', { staffProjects: on, staffProjectRate });
    setBusy(null);
    setSaid(r.ok ? { at: 'rule', text: 'Gespeichert.' } : { at: 'rule', text: r.error, bad: true });
    if (r.ok) router.refresh();
  }
  const since = Number(days);
  async function look() {
    if (!Number.isInteger(since) || since < 14 || since > 730) return setSaid({ at: 'unused', text: 'Bitte 14 bis 730 Tage angeben.', bad: true });
    setBusy('look');
    setSaid(null);
    const r = await post('/api/admin/projects/unused', 'POST', { days: since, dryRun: true });
    setBusy(null);
    if (!r.ok) return setSaid({ at: 'unused', text: r.error, bad: true });
    setKeep(new Set());
    setList(r.d.projects.length ? r.d.projects : null);
    if (!r.d.projects.length) setSaid({ at: 'unused', text: 'Da ist nichts aufzuräumen.' });
  }
  const closing = (list ?? []).filter((p) => !keep.has(p.id));
  async function close() {
    setBusy('close');
    const r = await post('/api/admin/projects/unused', 'POST', { days: since, ids: closing.map((p) => p.id) });
    setBusy(null);
    if (!r.ok) return setSaid({ at: 'unused', text: r.error, bad: true });
    setList(null);
    setSaid({ at: 'unused', text: `${count(r.d.closed)} abgeschlossen. Die Stunden bleiben erhalten.` });
    router.refresh();
  }
  const note = (at: 'rule' | 'unused') => said?.at === at && <p role={said.bad ? 'alert' : 'status'} className={said.bad ? 'text-sm text-red-700' : 'text-sm text-emerald-800'}>{said.text}</p>;
  return (
    <section className="card p-4 sm:p-5 mt-4 space-y-4" data-testid="staff-projects">
      <div className="space-y-3">
        <h2 className="font-semibold">Viele kurze Aufträge</h2>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span>Alle dürfen beim Buchen selbst einen neuen Auftrag anlegen, am Handy und an der Stempeluhr. Praktisch, wenn jeden Tag neue dazukommen, etwa in der Werkstatt oder im Service.</span>
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Üblicher Satz pro Stunde, netto (€)" htmlFor="sp-rate">
            <input id="sp-rate" className="input max-w-40" inputMode="decimal" placeholder="z. B. 98" value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
          <button className="btn-primary btn-sm mb-1" disabled={busy !== null} onClick={saveRule}>{busy === 'rule' ? <Spinner /> : 'Übernehmen'}</button>
        </div>
        <p className="text-sm text-muted">Gilt für alle Aufträge, die beim Buchen neu angelegt werden. Deine Leute sehen ihn nicht, und du kannst ihn je Auftrag ändern.</p>
        {note('rule')}
      </div>
      {open > 0 && (
        <div className="space-y-3 border-t border-line pt-4">
          <h3 className="font-semibold text-sm">Erledigte Aufträge abschließen</h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Seit so vielen Tagen ohne Buchung" htmlFor="sp-days">
              <input id="sp-days" className="input max-w-28" inputMode="numeric" value={days} onChange={(e) => (setDays(e.target.value), setList(null))} />
            </Field>
            <button className="btn-secondary btn-sm mb-1" disabled={busy !== null} onClick={look}>{busy === 'look' ? <Spinner /> : 'Ansehen'}</button>
          </div>
          {list && (
            <>
              <p className="text-sm">{count(list.length)} ohne Buchung und ohne geplante Schicht. Was offen bleiben soll, bitte abwählen.</p>
              <ul className="divide-y divide-line border-y border-line text-sm max-h-96 overflow-y-auto">
                {list.map((p) => (
                  <li key={p.id}>
                    <label className="flex items-start gap-3 py-2">
                      <input type="checkbox" className="mt-1" checked={!keep.has(p.id)} onChange={(e) => setKeep(new Set(e.target.checked ? [...keep].filter((x) => x !== p.id) : [...keep, p.id]))} />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className="font-medium">{p.name}</span>
                        <span className="block text-xs text-muted">{[secondName(p), p.customer, p.last ? `zuletzt am ${fmtDate(p.last)}` : 'noch nie gebucht'].filter(Boolean).join(', ')}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <button className="btn-primary btn-sm" disabled={busy !== null || !closing.length} onClick={close}>{busy === 'close' ? <Spinner /> : `${count(closing.length)} abschließen`}</button>
            </>
          )}
          {note('unused')}
        </div>
      )}
    </section>
  );
}
