'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, X } from 'lucide-react';
import { DurationInput, durationToBook } from '@/components/HourInputs';
import { Spinner } from '@/components/ui';
import { parseDuration } from '@/domain/hours';
import { tk } from '@/i18n/core';
import { useT } from '@/i18n/client';
import { fmtH } from '@/lib/format';

interface Part {
  key: number;
  projectId: string;
  time: string;
  note: string;
}

/** Gives some hours of a booking to other projects. Only those are typed: what is left stays where it is, so nothing has to add up. */
export function SplitForm({ id, minutes, projectId, projects, onDone, onBack }: { id: string; /** Work in the booking. */ minutes: number; projectId: string | null; projects: Array<{ id: string; code: string; name: string }>; onDone: () => void; onBack: () => void }) {
  const t = useT();
  const router = useRouter();
  const [parts, setParts] = useState<Part[]>([{ key: 0, projectId: '', time: '', note: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (key: number, more: Partial<Part>) => {
    setError(null);
    setParts(parts.map((p) => (p.key === key ? { ...p, ...more } : p)));
  };
  const given = parts.reduce((n, p) => n + ((d) => (d.kind === 'ok' ? d.minutes : 0))(parseDuration(p.time)), 0);
  const left = minutes - given;
  const own = projects.find((p) => p.id === projectId);
  const TOO_MUCH = tk('Das ist mehr, als in der Buchung steht.');

  async function submit(e: FormEvent) {
    e.preventDefault();
    const list: Array<{ projectId: string | null; minutes: number; note: string | null }> = [];
    for (const p of parts.filter((x) => x.time.trim() || x.projectId || x.note.trim())) {
      const d = durationToBook(p.time, t);
      if ('error' in d) return setError(d.error);
      list.push({ projectId: p.projectId || null, minutes: d.minutes, note: p.note.trim() || null });
    }
    if (!list.length) return setError(t('Bitte Projekt und Dauer eintragen.'));
    if (left < 0) return setError(t(TOO_MUCH));
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/entries/${id}/split`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parts: list }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError(t('Nicht gespeichert: Keine Verbindung.'));
    if (!res.ok) return setError(t.msg((await res.json().catch(() => ({}))).error || tk('Speichern fehlgeschlagen.')));
    router.refresh();
    onDone();
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm text-muted">{t('Trage ein, was zu anderen Projekten gehört. Der Rest bleibt, wo er ist.')}</p>
      <div className="rounded-lg bg-paper px-3 py-2 text-sm flex items-baseline justify-between gap-3" data-testid="split-left" aria-live="polite">
        <span className="min-w-0 [overflow-wrap:anywhere]">{own ? t('Bleibt bei {project}', { project: `${own.code} – ${own.name}` }) : t('Bleibt ohne Projekt')}</span>
        <span className={`font-semibold tabular-nums shrink-0 ${left < 0 ? 'text-red-700' : ''}`}>{left < 0 ? `−${fmtH(-left)}` : fmtH(left)}</span>
      </div>
      <ul className="space-y-3">
        {parts.map((p, i) => (
          <li key={p.key} className="border border-line rounded-lg p-3 space-y-2" data-testid="split-part">
            <div className="flex gap-2">
              <select className="input flex-1 min-w-0" aria-label={t('Projekt')} value={p.projectId} autoFocus={i > 0} onChange={(e) => change(p.key, { projectId: e.target.value })}>
                <option value="">{t('Kein Projekt')}</option>
                {projects.filter((x) => x.id !== projectId).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.code} – {x.name}
                  </option>
                ))}
              </select>
              {parts.length > 1 && (
                <button type="button" className="btn-ghost" aria-label={t('Projekt entfernen')} onClick={() => setParts(parts.filter((x) => x.key !== p.key))}>
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="grid grid-cols-[7rem_1fr] gap-x-2">
              <DurationInput id={`split-${p.key}`} label={t('Dauer (h:mm)')} value={p.time} onChange={(time) => change(p.key, { time })} />
              <input className="input min-w-0" aria-label={t('Notiz')} placeholder={t('Notiz')} maxLength={500} value={p.note} onChange={(e) => change(p.key, { note: e.target.value })} />
            </div>
          </li>
        ))}
      </ul>
      {parts.length < 20 && (
        <button type="button" className="btn-ghost btn-sm" onClick={() => setParts([...parts, { key: Math.max(...parts.map((p) => p.key)) + 1, projectId: '', time: '', note: '' }])}>
          <Plus className="w-4 h-4" /> {t('Weiteres Projekt')}
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex gap-2 pt-1">
        <button className="btn-primary flex-1" disabled={busy}>
          {busy ? <Spinner /> : t('Aufteilen')}
        </button>
        <button type="button" className="btn-ghost" onClick={onBack} disabled={busy}>
          {t('Abbrechen')}
        </button>
      </div>
    </form>
  );
}
