'use client';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useAfterTrial } from '@/components/after-trial';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

interface Project { id: string; code: string; name: string }
/** "7 – Bremsen Berger"; a job that is only a number or a licence plate is not said twice. */
export const projectLabel = (p: Pick<Project, 'code' | 'name'>) => (p.code.toLowerCase() === p.name.toLowerCase() ? p.name : `${p.code} – ${p.name}`);

const Choice = createContext<{ mayAdd: boolean; recent: string[] }>({ mayAdd: false, recent: [] });
/** What the person booked on lately, and whether a new one may be entered. Set once by the layout. */
export function ProjectChoice({ mayAdd, recent, children }: { mayAdd: boolean; recent: string[]; children: ReactNode }) {
  return <Choice.Provider value={{ mayAdd, recent }}>{children}</Choice.Provider>;
}

/** A short list is seen at a glance. */
const LONG = 8;
const NEW = 'new';

export function ProjectSelect({ projects, value, onChange, id, label, className = 'input', autoFocus }: { projects: Project[]; value: string | null; onChange: (id: string | null) => void; id?: string; /** Without a visible one. */ label?: string; className?: string; autoFocus?: boolean }) {
  const t = useT();
  const { mayAdd, recent } = useContext(Choice);
  const closed = useAfterTrial();
  const [adding, setAdding] = useState(false);
  /** Entered here, until the page knows them. */
  const [added, setAdded] = useState<Project[]>([]);
  const all = [...projects, ...added.filter((a) => !projects.some((p) => p.id === a.id))];
  const lately = all.length > LONG ? recent.flatMap((r) => all.filter((p) => p.id === r)) : [];
  const option = (p: Project) => (
    <option key={p.id} value={p.id}>
      {projectLabel(p)}
    </option>
  );
  return (
    <div className="min-w-0 flex-1">
      <select id={id} className={className} value={value ?? ''} aria-label={label} autoFocus={autoFocus} onChange={(e) => (e.target.value === NEW ? setAdding(true) : (setAdding(false), onChange(e.target.value || null)))}>
        <option value="">{t('Kein Projekt')}</option>
        {mayAdd && !closed && <option value={NEW}>{t('+ Neuer Auftrag')}</option>}
        {lately.length > 0 ? (
          <>
            <optgroup label={t('Zuletzt gebucht')}>{lately.map(option)}</optgroup>
            <optgroup label={t('Weitere Projekte')}>{all.filter((p) => !lately.includes(p)).map(option)}</optgroup>
          </>
        ) : all.map(option)}
      </select>
      {adding && (
        <NewProject
          onDone={(p) => {
            setAdding(false);
            if (!p) return;
            setAdded([...added, p]);
            onChange(p.id);
          }}
        />
      )}
    </div>
  );
}

/** Inside the form that books the time, so it is no form of its own. */
function NewProject({ onDone }: { onDone: (p: Project | null) => void }) {
  const t = useT();
  const router = useRouter();
  const [name, setName] = useState('');
  const [customer, setCustomer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    const res = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, customer: customer || null }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !d?.project) return setError(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.'));
    onDone(d.project);
    router.refresh();
  }
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onDone(null);
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    save();
  };
  return (
    <div className="mt-2 rounded-lg border border-line p-3 space-y-2" role="group" aria-label={t('Neuer Auftrag')} data-testid="new-project">
      <input className="input" placeholder={t('Name, Nummer oder Kennzeichen')} aria-label={t('Name, Nummer oder Kennzeichen')} value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={keys} />
      <input className="input" placeholder={t('Auftraggeber (optional)')} aria-label={t('Auftraggeber (optional)')} value={customer} maxLength={120} onChange={(e) => setCustomer(e.target.value)} onKeyDown={keys} />
      {error && <p role="alert" className="text-sm text-red-700">{t.msg(error)}</p>}
      <div className="flex gap-2">
        <button type="button" className="btn-secondary btn-sm" disabled={busy || !name.trim()} onClick={save}>{busy ? <Spinner /> : t('Auftrag anlegen')}</button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => onDone(null)}>{t('Abbrechen')}</button>
      </div>
    </div>
  );
}
