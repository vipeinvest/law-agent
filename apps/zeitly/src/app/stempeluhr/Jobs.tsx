'use client';
import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { projectLabel } from '@/components/ProjectSelect';
import { useT } from '@/i18n/client';
import type { TabletView } from '@/lib/tablet';
import { Back } from './parts';

/** What to book on: one from the list, a new one, or nothing. */
export type Job = { id: string; name: string } | { name: string } | null;

/** As many as fit without scrolling; the search finds the others. */
const SHOWN = 8;

export function Jobs({ view, current, title, onPick, onBack }: { view: Pick<TabletView, 'projects' | 'recent' | 'mayAdd'>; current: string | null; title: string; onPick: (job: Job) => void; onBack: () => void }) {
  const t = useT();
  const [find, setFind] = useState('');
  const text = find.trim().replace(/\s+/g, ' ');
  const words = text.toLowerCase().split(' ').filter(Boolean);
  const place = (id: string) => (view.recent.includes(id) ? view.recent.indexOf(id) : view.recent.length);
  const others = view.projects.filter((p) => p.id !== current).sort((a, b) => place(a.id) - place(b.id));
  const found = others.filter((p) => words.every((w) => projectLabel(p).toLowerCase().includes(w)));
  const known = view.projects.some((p) => [p.code, p.name].some((x) => x.toLowerCase() === text.toLowerCase()));
  const row = 'btn-secondary w-full !min-h-[60px] !justify-start text-left text-lg [overflow-wrap:anywhere]';
  return (
    <div className="max-w-2xl mx-auto" data-testid="tablet-jobs">
      <Back onClick={onBack}>{t('Zurück')}</Back>
      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      {(view.mayAdd || others.length > SHOWN) && (
        <div className="relative mt-4">
          <Search aria-hidden className="absolute left-4 top-1/2 -translate-y-1/2 w-6 h-6 text-muted" />
          <input className="input !min-h-[60px] !pl-14 text-xl" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('Name, Nummer oder Kennzeichen')} aria-label={t('Name, Nummer oder Kennzeichen')} maxLength={120} autoComplete="off" autoCapitalize="characters" />
        </div>
      )}
      <ul className="mt-4 space-y-2">
        {view.mayAdd && text && !known && (
          <li>
            <button type="button" className="btn-primary w-full !min-h-[60px] !justify-start text-left text-lg [overflow-wrap:anywhere]" onClick={() => onPick({ name: text })}>
              <Plus className="w-6 h-6 shrink-0" /> {t('„{name}“ neu anlegen', { name: text })}
            </button>
          </li>
        )}
        {found.slice(0, SHOWN).map((p) => (
          <li key={p.id}>
            <button type="button" className={row} onClick={() => onPick({ id: p.id, name: projectLabel(p) })}>{projectLabel(p)}</button>
          </li>
        ))}
        {current && !text && (
          <li>
            <button type="button" className={row} onClick={() => onPick(null)}>{t('Kein Projekt')}</button>
          </li>
        )}
      </ul>
      {found.length > SHOWN && <p className="mt-3 text-lg text-muted">{t('Weitere findest du über die Suche.')}</p>}
      {text && !found.length && !known && !view.mayAdd && <p className="mt-3 text-lg text-muted">{t('Nichts gefunden.')}</p>}
    </div>
  );
}
