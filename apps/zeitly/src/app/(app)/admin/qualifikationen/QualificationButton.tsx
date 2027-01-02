'use client';
import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import type { Qualification } from '@/domain/qualifications';
import { Sheet } from '@/components/Sheet';
import { Field, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

interface Props {
  people: Array<{ id: string; name: string }>;
  /** Who has it, until when (null: without end). */
  held: Record<string, string | null>;
  /** the one to change; without it a new one is added */
  edit?: Qualification;
  isAdmin: boolean;
  primary?: boolean;
}

function QualificationButtonOpen(props: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // until the page shows what was saved, the sheet would open with the old values
  const [loading, startLoading] = useTransition();
  function saved() {
    setOpen(false);
    startLoading(() => router.refresh());
  }
  return (
    <>
      <button className={props.edit ? 'btn-ghost btn-sm shrink-0' : `${props.primary ? 'btn-primary' : 'btn-secondary'} btn-sm`} onClick={() => setOpen(true)} disabled={loading} aria-label={props.edit ? `${props.edit.name} bearbeiten` : undefined}>
        {props.edit ? 'Bearbeiten' : '+ Qualifikation anlegen'}
      </button>
      {open && <QualificationSheet {...props} onClose={() => setOpen(false)} onSaved={saved} />}
    </>
  );
}

function QualificationSheet({ people, held, edit, isAdmin, onClose, onSaved }: Props & { onClose: () => void; onSaved: () => void }) {
  /** What this sheet was opened with; only the difference is saved. */
  const [before] = useState(held);
  const [name, setName] = useState(edit?.name ?? '');
  const [now, setNow] = useState(held);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(method: 'POST' | 'DELETE', body: object) {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/qualifications', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r?.ok) return setError(d?.error || 'Nicht gespeichert: Keine Verbindung zum Server.');
    onSaved();
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!name.trim()) return setError('Bitte einen Namen angeben.');
    // half a date reads as none, and none means without end
    const half = Array.from(e.currentTarget.querySelectorAll<HTMLInputElement>('input[type=date]')).find((x) => x.validity.badInput);
    if (half) {
      setSearch('');
      return setError(`Bitte das Datum vollständig angeben oder ganz leeren: ${half.dataset.name}`);
    }
    void send('POST', {
      id: edit?.id,
      ...(name.trim() !== edit?.name && { name: name.trim() }),
      set: Object.entries(now).filter(([id, until]) => !(id in before) || before[id] !== until).map(([userId, validUntil]) => ({ userId, validUntil })),
      unset: Object.keys(before).filter((id) => !(id in now)),
    });
  }
  const isShown = (p: { name: string }) => p.name.toLowerCase().includes(search.trim().toLowerCase());

  return (
    <Sheet title={edit ? edit.name : 'Neue Qualifikation'} onClose={onClose}>
      <form onSubmit={save} noValidate className="space-y-3">
        {(!edit || isAdmin) && (
          <Field label="Name" htmlFor="q-name">
            <input id="q-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required placeholder="z. B. Staplerschein" />
          </Field>
        )}
        <fieldset>
          <legend className="label">Wer hat sie, und bis wann gilt sie?</legend>
          {people.length > 12 && <input type="search" className="input mb-2" placeholder="Name suchen" aria-label="Name suchen" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />}
          <ul className="max-h-[45dvh] overflow-auto border border-line rounded-lg divide-y divide-line">
            {people.map((p) => {
              const has = p.id in now;
              return (
                <li key={p.id} className={clsx('flex flex-wrap items-center justify-between gap-x-3 px-3', !isShown(p) && 'hidden')}>
                  <label className="flex flex-1 basis-40 items-center gap-3 py-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={has}
                      onChange={(e) => {
                        const { [p.id]: gone, ...rest } = now;
                        setNow(e.target.checked ? { ...now, [p.id]: before[p.id] ?? null } : rest);
                      }}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                  </label>
                  {has && (
                    <span className="flex items-center gap-2 text-sm text-muted my-1">
                      bis
                      <input type="date" className="input w-auto text-sm" data-name={p.name} aria-label={`${p.name}: gültig bis`} value={now[p.id] ?? ''} onChange={(e) => setNow({ ...now, [p.id]: e.target.value || null })} />
                    </span>
                  )}
                </li>
              );
            })}
            {!people.some(isShown) && <li className="px-3 py-2.5 text-sm text-muted">Niemand gefunden</li>}
          </ul>
          <p className="text-xs text-muted mt-1">Ohne Datum gilt sie unbegrenzt. Trag nur ein, was für die Einteilung nötig ist, keine Angaben zur Gesundheit.</p>
        </fieldset>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button className="btn-primary" disabled={busy || !name.trim()}>
            {busy ? <Spinner /> : 'Speichern'}
          </button>
          {edit && isAdmin && (
            <button type="button" className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => confirm(`„${edit.name}“ löschen? Die Einträge aller Personen gehen verloren, und Schichten brauchen sie nicht mehr.`) && void send('DELETE', { id: edit.id })}>
              Löschen
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}

export const QualificationButton = whileOpen(QualificationButtonOpen);
