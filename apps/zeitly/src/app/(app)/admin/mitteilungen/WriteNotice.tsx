'use client';
import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Sheet } from '@/components/Sheet';
import { Field, Spinner } from '@/components/ui';
import { newId } from '@/lib/offline-queue';
import { whileOpen } from '@/components/after-trial';

interface Props {
  /** Somebody for payroll exists, who gets no notices. */
  payroll: boolean;
  everybody: string;
  people: Array<{ id: string; name: string }>;
  departments: Array<{ id: string; name: string; count: number }>;
  today: string;
}

function WriteNoticeOpen(props: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  return (
    <div className="text-right">
      <button className="btn-primary btn-sm" disabled={loading} onClick={() => (setNotice(null), setOpen(true))}>
        Mitteilung schreiben
      </button>
      {notice && (
        <p role="status" className="text-sm text-muted mt-1 max-w-sm">
          {notice}
        </p>
      )}
      {open && (
        <NoticeSheet
          {...props}
          onClose={() => setOpen(false)}
          onSent={(text) => {
            setOpen(false);
            setNotice(text);
            startLoading(() => router.refresh());
          }}
        />
      )}
    </div>
  );
}

function NoticeSheet({ payroll, everybody, people, departments, today, onClose, onSent }: Props & { onClose: () => void; onSent: (text: string) => void }) {
  const [id] = useState(newId);
  const [v, setV] = useState({ title: '', body: '', to: 'all', until: '', mail: false });
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (v.to === 'people' && !chosen.length) return setError('Bitte mindestens eine Person auswählen.');
    setBusy(true);
    setError(null);
    const to = v.to === 'all' ? { kind: 'all' } : v.to === 'people' ? { kind: 'people', ids: chosen } : { kind: 'department', id: v.to };
    const r = await fetch('/api/notices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, title: v.title, body: v.body, showUntil: v.until || null, to, mail: v.mail }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(d?.error || 'Keine Antwort vom Server. Du kannst nochmals auf „Senden“ tippen, die Mitteilung kommt trotzdem nur einmal an.');
    onSent(`Gesendet an ${d.count} ${d.count === 1 ? 'Person' : 'Personen'}.${v.mail ? ' Die E-Mails gehen gerade hinaus.' : ''}`);
  }

  return (
    <Sheet title="Mitteilung schreiben" onClose={onClose}>
      <form onSubmit={send} className="space-y-3 text-left">
        <Field label="An" htmlFor="n-to" hint={payroll && v.to !== 'people' ? 'Zugänge für die Lohnverrechnung bekommen keine Mitteilungen.' : undefined}>
          <select id="n-to" className="input" value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })}>
            <option value="all">
              {everybody} ({people.length})
            </option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.count})
              </option>
            ))}
            <option value="people">Einzelne Personen auswählen</option>
          </select>
        </Field>
        {v.to === 'people' && (
          <ul className="max-h-48 overflow-auto border border-line rounded-lg divide-y divide-line">
            {people.map((p) => (
              <li key={p.id}>
                <label className="flex items-center gap-3 px-3 py-2.5 text-sm">
                  <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id))} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <Field label="Betreff" htmlFor="n-title">
          <input id="n-title" className="input" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={100} required placeholder="z. B. Neue Öffnungszeiten ab Jänner" />
        </Field>
        <Field label="Text" htmlFor="n-body" hint="Erscheint auch am gemeinsamen Tablet. Bitte nichts Vertrauliches über einzelne Personen schreiben.">
          <textarea id="n-body" className="input min-h-32" value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} maxLength={3000} required />
        </Field>
        <Field label="Sichtbar bis (optional)" htmlFor="n-until">
          <input id="n-until" type="date" className="input" min={today} value={v.until} onChange={(e) => setV({ ...v, until: e.target.value })} />
        </Field>
        <label className="flex items-center gap-3 text-sm py-1">
          <input type="checkbox" checked={v.mail} onChange={(e) => setV({ ...v, mail: e.target.checked })} />
          Zusätzlich per E-Mail senden
        </label>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy || !v.title.trim() || !v.body.trim()}>
          {busy ? <Spinner /> : 'Senden'}
        </button>
      </form>
    </Sheet>
  );
}

export function WithdrawButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function withdraw() {
    if (!confirm(`„${title}“ beenden? Die Mitteilung verschwindet bei allen. Wer sie gelesen hat, bleibt hier sichtbar.`)) return;
    setBusy(true);
    const r = await fetch('/api/notices', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return alert((await r?.json().catch(() => null))?.error || 'Nicht beendet: Keine Verbindung zum Server.');
    router.refresh();
  }
  return (
    <button className="btn-ghost btn-sm shrink-0" onClick={withdraw} disabled={busy} aria-label={`${title} beenden`}>
      {busy ? <Spinner /> : 'Beenden'}
    </button>
  );
}

export const WriteNotice = whileOpen(WriteNoticeOpen);
