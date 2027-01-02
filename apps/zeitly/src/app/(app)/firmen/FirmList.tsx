'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download } from 'lucide-react';
import { Badge, Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { itemNote } from '../admin/export/ExportPanel';
import type { FirmApprovals, FirmMonth } from '@/lib/firms';
import { deviceQueue } from '@/lib/offline-queue';

export interface Firm {
  account: string;
  name: string;
  role: string;
  current: boolean;
  isNew: boolean;
  /** Payroll access that nobody asked for. */
  canDecline: boolean;
  /** Sees the own team only. */
  team: boolean;
  /** Null for accounts that see no payroll. */
  month: (Omit<FirmMonth, 'approvals' | 'items'> & { items: number }) | null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const GROUPS: Array<{ title: string; hint?: string; has: (f: Firm) => boolean }> = [
  { title: 'Fertig zum Abholen', has: (f) => f.month?.state === 'ready' },
  { title: 'Noch nicht vollständig freigegeben', has: (f) => f.month?.state === 'open' },
  { title: 'Schon übernommen', has: (f) => f.month?.state === 'done' },
  { title: 'Niemand mit Arbeitszeit in diesem Monat', has: (f) => f.month?.state === 'none' },
  { title: tk('Weitere Firmen'), has: (f) => !f.month && !f.isNew },
  { title: tk('Noch nie geöffnet'), hint: tk('Hier hat jemand deine E-Mail-Adresse eingetragen. Öffne die Firma nur, wenn du sie kennst.'), has: (f) => f.isNew },
];

function details({ month: m, team }: Firm): string {
  if (!m || m.state === 'none') return '';
  const parts = [m.people ? `${m.approved} von ${count(m.people, 'Person', 'Personen')}${team ? ' deines Teams' : ''} freigegeben` : ''];
  if (m.state === 'open' && m.submitted) parts.push(`${m.submitted} eingereicht`);
  if (m.corrections) parts.push(count(m.corrections, 'Korrektur zu einem gemeldeten Monat', 'Korrekturen zu gemeldeten Monaten'));
  if (m.items) parts.push(count(m.items, 'neue Zulage oder Prämie', 'neue Zulagen und Prämien'));
  if (m.questions) parts.push(count(m.questions, 'offene Rückfrage', 'offene Rückfragen'));
  if (m.waiting) parts.push(`${count(m.waiting, 'gemeldeter Monat', 'gemeldete Monate')} wieder geöffnet`);
  return parts.filter(Boolean).join(' · ');
}

export function FirmList({ firms, year, month, payroll, userId, max }: { firms: Firm[]; max: number; year: number; month: number; payroll: boolean; userId: string }) {
  // only what employees see too is translated: the payroll part is for the office
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** What the last ZIP holds and nobody has marked yet. */
  const [fetched, setFetched] = useState<{ firms: number; approvals: FirmApprovals[] } | null>(null);
  const marker = useRef<HTMLButtonElement>(null);
  useEffect(() => marker.current?.focus(), [fetched]);
  const [left, setLeft] = useState<string[]>([]);
  const m = `${year}-${String(month).padStart(2, '0')}`;
  const ready = firms.filter((f) => f.month?.state === 'ready');
  const wanted = ready.filter((f) => !left.includes(f.account));
  const chosen = wanted.slice(0, max);

  async function open(f: Firm) {
    const target = f.month ? `/admin/export?m=${m}` : null;
    if (f.current) return router.push(target ?? '/');
    const waiting = deviceQueue().pending(userId).length;
    if (waiting && !confirm(waiting === 1 ? t('Auf diesem Gerät wartet noch 1 Stempelung der jetzigen Firma. Übertragen wird erst, wenn du wieder dorthin wechselst. Trotzdem wechseln?') : t('Auf diesem Gerät warten noch {n} Stempelungen der jetzigen Firma. Übertragen wird erst, wenn du wieder dorthin wechselst. Trotzdem wechseln?', { n: waiting }))) return;
    setBusy(f.account);
    setMessage(null);
    const res = await fetch('/api/auth/switch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: f.account }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (res?.ok && d) return window.location.assign(target ?? d.redirect); // a new page load: nothing of the other company stays
    setBusy(null);
    setMessage({ ok: false, text: t.msg(d?.error || tk('Keine Verbindung.')) });
  }

  async function decline(f: Firm) {
    if (!confirm(`${f.name} aus deiner Liste entfernen? Dein Zugang dort wird beendet.`)) return;
    setBusy(f.account);
    setMessage(null);
    const res = await fetch('/api/firms/decline', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: f.account }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(null);
    setMessage(res?.ok ? { ok: true, text: `${f.name} ist entfernt.` } : { ok: false, text: d?.error || 'Keine Verbindung.' });
    router.refresh();
  }

  async function download() {
    setBusy('zip');
    setMessage(null);
    const res = await fetch(`/api/firms/export?year=${year}&month=${month}&accounts=${chosen.map((f) => f.account).join(',')}`).catch(() => null);
    const body = res?.ok ? await res.formData().catch(() => null) : null;
    const file = body?.get('file');
    setBusy(null);
    if (!body || !(file instanceof Blob)) return setMessage({ ok: false, text: (await res?.json().catch(() => null))?.error || 'Keine Verbindung.' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = `Lohnverrechnung_${m}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    const approvals = JSON.parse(String(body.get('approvals'))) as FirmApprovals[];
    if (approvals.length) return setFetched({ firms: chosen.length, approvals });
    setMessage({ ok: true, text: 'Geladen. Die Monate sind inzwischen schon als übernommen markiert.' });
    router.refresh();
  }

  async function mark() {
    if (!fetched) return;
    setBusy('mark');
    setMessage(null);
    const res = await fetch('/api/firms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ year, month, firms: fetched.approvals }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(null);
    if (!res?.ok || !d) return setMessage({ ok: false, text: d?.error || 'Keine Verbindung.' });
    setFetched(null);
    setMessage({ ok: !d.skipped && !d.gone, text: `${count(d.count, 'Monat', 'Monate')}${d.items ? ` und ${count(d.items, 'Zulage oder Prämie', 'Zulagen und Prämien')}` : ''} als übernommen markiert.${itemNote(d)}${d.skipped ? ` ${count(d.skipped, 'Monat wurde', 'Monate wurden')} inzwischen geändert und ${d.skipped === 1 ? 'bleibt' : 'bleiben'} offen. Bitte die Dateien neu laden.` : ''}` });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {payroll && (
        <form className="flex items-center gap-1" action="/firmen">
          <input type="month" name="m" className="input btn-sm w-auto min-w-0" aria-label="Monat" defaultValue={m} />
          <button className="btn-ghost btn-sm">Wechseln</button>
        </form>
      )}
      {message && (
        <p role="status" className={`text-sm ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      {fetched && (
        <section className="card p-4 sm:p-5 text-sm border-brand" data-testid="fetched">
          <p className="font-medium" role="status">
            Die Dateien von {count(fetched.firms, 'Firma', 'Firmen')} sind geladen.
          </p>
          <p className="text-muted mt-1 mb-3">In die Lohnsoftware übernommen? Dann hier festhalten. Ändert eine Firma danach noch etwas, erscheint es als Korrektur.</p>
          <div className="flex flex-wrap gap-2">
            <button ref={marker} className="btn-primary btn-sm" onClick={mark} disabled={!!busy}>
              {busy === 'mark' && <Spinner />} Als übernommen markieren
            </button>
            <button className="btn-ghost btn-sm" onClick={() => setFetched(null)} disabled={!!busy}>
              Später
            </button>
          </div>
        </section>
      )}
      {GROUPS.map((g) => {
        const list = firms.filter(g.has);
        if (!list.length) return null;
        const pick = g === GROUPS[0];
        return (
          <section key={g.title} className="card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">{payroll || g !== GROUPS[4] ? `${t(g.title)} (${list.length})` : t('Firmen')}</h2>
              {pick && !fetched && (
                <button className="btn-primary btn-sm" onClick={download} disabled={!!busy || !chosen.length}>
                  {busy === 'zip' ? <Spinner /> : <Download className="w-4 h-4" />} {chosen.length === 1 ? '1 Firma laden' : `${chosen.length} Firmen laden`} (ZIP)
                </button>
              )}
            </div>
            {pick && <p className="text-sm text-muted mt-1">Je Firma ein Ordner mit Excel, Lohnarten (CSV), allfälligen Korrekturen und der Importdatei fürs Lohnprogramm, wenn eine eingerichtet ist.{wanted.length > max && ` Auf einmal gehen höchstens ${max} Firmen, die übrigen danach.`}</p>}
            {g.hint && <p className="text-sm text-muted mt-1">{t(g.hint)}</p>}
            <ul className="divide-y divide-line mt-2">
              {list.map((f) => (
                <li key={f.account} className="py-3 flex flex-wrap items-center justify-end gap-3" data-testid="firm">
                  {pick && <input type="checkbox" aria-label={`${f.name} laden`} checked={!left.includes(f.account)} disabled={!!busy || !!fetched} onChange={(e) => setLeft(e.target.checked ? left.filter((x) => x !== f.account) : [...left, f.account])} />}
                  <div className={`min-w-0 text-sm ${f.canDecline ? 'grow basis-full sm:basis-0' : 'flex-1'}`}>
                    <div className="font-medium [overflow-wrap:anywhere]">
                      {f.name} {f.current && <Badge tone="brand">{t('hier angemeldet')}</Badge>}
                    </div>
                    <div className="text-muted">{[details(f), !f.month || !payroll ? f.role : ''].filter(Boolean).join(' · ')}</div>
                  </div>
                  {f.canDecline && (
                    <button className="btn-ghost btn-sm shrink-0" onClick={() => decline(f)} disabled={!!busy} aria-label={`${f.name} ist nicht meine Firma`}>
                      Kenne ich nicht
                    </button>
                  )}
                  <button className="btn-secondary btn-sm shrink-0" onClick={() => open(f)} disabled={!!busy} aria-label={t('{name} öffnen', { name: f.name })}>
                    {busy === f.account ? <Spinner /> : t('Öffnen')}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
