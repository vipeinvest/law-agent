'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, Mail } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { MONTHS } from '@/lib/format';
import type { OpenPay } from '@/lib/open-pay';

/** "3 Monate und 2 Zulagen"; months alone are named also when there are none. */
const what = (months: number, items: number) => [months || !items ? `${months} ${months === 1 ? 'Monat' : 'Monate'}` : '', items ? `${items} ${items === 1 ? 'Zulage oder Prämie' : 'Zulagen und Prämien'}` : ''].filter(Boolean).join(' und ');

/** What happened to pay items between the files and the mark. */
export const itemNote = (d: { gone?: number; again?: number }) =>
  `${d.gone ? ` Achtung: ${d.gone === 1 ? 'Eine Zulage oder Prämie aus deinen Dateien wurde' : `${d.gone} Zulagen oder Prämien aus deinen Dateien wurden`} inzwischen entfernt. Bitte die Dateien neu laden.` : ''}${d.again ? ` ${d.again} ${d.again === 1 ? 'Zulage oder Prämie war' : 'Zulagen und Prämien waren'} schon als gemeldet markiert.` : ''}`;

export function ExportPanel({ year, month, payrollEmail, canRemember, approves, program, employees, approvals, items, corrections, undecided }: { /** Allowances, trips and receipts that are in no file yet. */ undecided: OpenPay[]; year: number; month: number; payrollEmail: string | null; canRemember: boolean; approves: boolean; /** The file for the payroll program: there already, and may it be set up by this person? */ program: { set: boolean; may: boolean }; /** Pay items that payroll was not told yet. */ items: string[]; employees: Array<{ id: string; name: string; status: string }>; /** What the files of this page hold and payroll was not told yet */ approvals: Array<{ id: string; approvedAt: string }>; /** Corrected months with a difference */ corrections: string[] }) {
  const router = useRouter();
  const [to, setTo] = useState(payrollEmail ?? '');
  const [opts, setOpts] = useState({ includeJournals: true, includeProjects: false, markExported: true });
  const [message, setMessage] = useState('');
  const [remember, setRemember] = useState(!payrollEmail);
  const other = canRemember && to.trim() !== '' && to.trim() !== (payrollEmail ?? '');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null);
  const [marked, setMarked] = useState<{ ok: boolean; text: string } | null>(null);
  const q = `year=${year}&month=${month}`;
  const month0 = `${year}-${String(month).padStart(2, '0')}`;
  const open = approvals.length + items.length;
  const notApproved = employees.filter((e) => e.status !== 'approved' && e.status !== 'exported').length;

  /** The last chance to notice what is not in the files. */
  const without = undecided.length ? `\n\nNoch nicht eingetragen und deshalb nicht dabei:\n${undecided.map((x) => x.text).join('\n')}` : '';

  async function mark() {
    const extra = corrections.length ? `\n\nDarin sind Korrekturen und Nachträge zu früheren Monaten:\n${corrections.join('\n')}\n\nSie stehen im Excel und in „Korrekturen (CSV)“, nicht in „Lohnarten (CSV)“.` : '';
    if (!confirm(`${what(approvals.length, items.length)} als exportiert markieren?${without}${extra}`)) return;
    setBusy(true);
    setMarked(null);
    const r = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'export', year, month, periods: approvals, items }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok || !d) return setMarked({ ok: false, text: d?.error || 'Keine Verbindung.' });
    setMarked({ ok: !d.skipped && !d.added && !d.gone, text: `${what(d.count, d.items ?? 0)} als exportiert markiert.${d.skipped ? ` ${d.skipped} ${d.skipped === 1 ? 'wurde' : 'wurden'} inzwischen geändert und ${d.skipped === 1 ? 'bleibt' : 'bleiben'} offen. Bitte die Dateien neu herunterladen.` : ''}${itemNote(d)}${d.added ? ` ${d.added} ${d.added === 1 ? 'Freigabe oder Zulage ist' : 'Freigaben oder Zulagen sind'} dazugekommen, seit diese Seite geladen ist. Stehen sie schon in deinen Dateien, markiere sie bitte auch.` : ''}` });
    router.refresh();
  }

  async function send() {
    if (!confirm(`Export für ${MONTHS[month - 1]} ${year} an ${to} senden?${without}`)) return;
    setBusy(true);
    setRes(null);
    const r = await fetch('/api/export/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ year, month, to: to.trim(), ...opts, remember: other && remember, message: message || undefined }) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r) return setRes({ ok: false, text: 'Keine Verbindung. Der Export kann trotzdem gesendet worden sein.' });
    if (!r.ok) return setRes({ ok: false, text: d.error || 'Fehler' });
    setRes({ ok: true, text: `Gesendet an ${d.to} (${d.attachments.join(', ')}).${d.exported || d.items ? ` ${what(d.exported, d.items)} als exportiert markiert.` : ''}${d.preview ? ' (Demo: Mail nur protokolliert)' : ''}` });
    setRemember(false); // the next one typed may be for a copy
    router.refresh();
  }

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <section className="card p-4 sm:p-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="font-semibold">Dateien herunterladen</h2>
          <form className="flex items-center gap-1 min-w-0" action="/admin/export">
            <input type="month" name="m" className="input btn-sm min-w-0" aria-label="Monat" defaultValue={`${year}-${String(month).padStart(2, '0')}`} />
            <button className="btn-ghost btn-sm">Wechseln</button>
          </form>
        </div>
        <ul className="space-y-2 text-sm">
          <li className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">Lohnverrechnung (Excel)</div>
              <div className="text-xs text-muted">Übersicht je Person, Lohnarten-Import, Tage, Buchungen</div>
            </div>
            <a className="btn-secondary btn-sm shrink-0" href={`/api/export/payroll?${q}&format=xlsx`}>
              <Download className="w-4 h-4" /> XLSX
            </a>
          </li>
          <li className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">Lohnarten (CSV)</div>
              <div className="text-xs text-muted">Langformat, Semikolon, für Import in LV-Systeme</div>
            </div>
            <a className="btn-secondary btn-sm shrink-0" href={`/api/export/payroll?${q}&format=csv`}>
              <Download className="w-4 h-4" /> CSV
            </a>
          </li>
          {(program.set || program.may) && (
            <li className="flex items-center justify-between gap-3" data-testid="program-file">
              <div>
                <div className="font-medium">Importdatei fürs Lohnprogramm</div>
                <div className="text-xs text-muted">
                  {program.set ? 'Mit den Spalten, die das Lohnprogramm erwartet' : 'Spalten, Trennzeichen und Lohnart-Nummern so, wie das Lohnprogramm sie erwartet'}
                  {program.set && corrections.length > 0 && ', ohne die Korrekturen zu früheren Monaten'}
                  {program.set && program.may && (
                    <>
                      {' · '}
                      <Link className="underline" href={`/admin/export/importdatei?m=${month0}`}>
                        ändern
                      </Link>
                    </>
                  )}
                </div>
              </div>
              {program.set ? (
                <a className="btn-secondary btn-sm shrink-0" href={`/api/export/payroll?${q}&format=program`}>
                  <Download className="w-4 h-4" /> CSV
                </a>
              ) : (
                <Link className="btn-secondary btn-sm shrink-0" href={`/admin/export/importdatei?m=${month0}`} aria-label="Importdatei einrichten">
                  Einrichten
                </Link>
              )}
            </li>
          )}
          {corrections.length > 0 && (
            <li className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium">Korrekturen (CSV)</div>
                <div className="text-xs text-muted">Nur die Differenzen zu schon gemeldeten Monaten; im Excel ein eigenes Blatt</div>
              </div>
              <a className="btn-secondary btn-sm shrink-0" href={`/api/export/payroll?${q}&format=corrections`}>
                <Download className="w-4 h-4" /> CSV
              </a>
            </li>
          )}
          <li className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">Arbeitszeitnachweise (PDF)</div>
              <div className="text-xs text-muted">Ein PDF, alle Mitarbeiter:innen, § 26 AZG, mit Unterschriftsfeldern</div>
            </div>
            <a className="btn-secondary btn-sm shrink-0" href={`/api/export/journal?${q}&all=1`}>
              <Download className="w-4 h-4" /> PDF
            </a>
          </li>
          <li className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">Prüfmappe</div>
              <div className="text-xs text-muted">Alle Aufzeichnungen für eine Kontrolle durch das Arbeitsinspektorat, mehrere Monate in einem PDF</div>
            </div>
            <Link className="btn-secondary btn-sm shrink-0" href="/admin/export/pruefmappe">
              Öffnen
            </Link>
          </li>
          <li className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">Projekte & Kostenstellen (Excel)</div>
              <div className="text-xs text-muted">Stunden je Projekt, Projekt × Mitarbeiter, Arbeitsorte</div>
            </div>
            <a className="btn-secondary btn-sm shrink-0" href={`/api/export/payroll?${q}&format=projects`}>
              <Download className="w-4 h-4" /> XLSX
            </a>
          </li>
        </ul>
        {(open > 0 || marked) && (
          <div className="mt-4 pt-3 border-t border-line text-sm space-y-2">
            {open > 0 && (
              <>
                <p className="text-muted">Dateien selbst weitergegeben? Dann hier festhalten. Spätere Änderungen an diesen Monaten erscheinen danach als Differenz.</p>
                <button className="btn-secondary btn-sm" onClick={mark} disabled={busy}>
                  Als exportiert markieren ({approvals.length || items.length})
                </button>
              </>
            )}
            {marked && <p className={marked.ok ? 'text-emerald-700' : 'text-red-700'}>{marked.text}</p>}
          </div>
        )}
      </section>
      <section className="card p-4 sm:p-5 min-w-0">
        <h2 className="font-semibold mb-1">An die Lohnverrechnung senden</h2>
        <p className="text-sm text-muted mb-3">Versendet Excel + PDF per E-Mail und markiert freigegebene Monate als exportiert, samt den Korrekturen zu früheren Monaten.</p>
        {notApproved > 0 && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-2 mb-3">{notApproved} {notApproved === 1 ? 'Monat' : 'Monate'} noch nicht freigegeben – Werte können sich noch ändern. {approves ? 'Empfehlung: zuerst unter „Freigaben“ prüfen.' : 'Freigeben kann sie der Betrieb.'}</p>}
        {undecided.length > 0 && (
          <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-2 mb-3" data-testid="undecided">
            Noch nicht eingetragen und deshalb nicht dabei:{' '}
            {undecided.map((x, i) => (
              <span key={x.at}>
                {i > 0 && ', '}
                <a className="underline" href={`#${x.at}`}>
                  {x.text}
                </a>
              </span>
            ))}
            .
          </p>
        )}
        <div className="space-y-3">
          <div>
            <label className="label" htmlFor="x-to">
              Empfänger
            </label>
            <input id="x-to" type="email" className="input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="lohn@steuerberatung.at" />
            {other && (
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Adresse für die nächsten Monate merken
              </label>
            )}
          </div>
          <textarea className="input" placeholder="Nachricht (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className="space-y-1 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={opts.includeJournals} onChange={(e) => setOpts({ ...opts, includeJournals: e.target.checked })} /> PDF-Nachweise beilegen
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={opts.includeProjects} onChange={(e) => setOpts({ ...opts, includeProjects: e.target.checked })} /> Projektauswertung beilegen (Buchhaltung)
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={opts.markExported} onChange={(e) => setOpts({ ...opts, markExported: e.target.checked })} /> Freigegebene Monate und Zulagen als „exportiert“ markieren
            </label>
          </div>
          {res && <p className={`text-sm ${res.ok ? 'text-emerald-700' : 'text-red-700'}`}>{res.text}</p>}
          <button className="btn-primary" onClick={send} disabled={busy || !to}>
            {busy ? <Spinner /> : <Mail className="w-4 h-4" />} Jetzt senden
          </button>
        </div>
      </section>
    </div>
  );
}
