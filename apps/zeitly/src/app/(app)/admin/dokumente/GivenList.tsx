'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { GivenDocument } from '@/lib/documents';
import { Badge, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

/** Who got a document, listed only when opened: with many people and months the page would get very long. */
export function GivenList({ title, documents }: { title: string; documents: Array<Omit<GivenDocument, 'noMail' | 'openedAt'> & { opened: string | null }> }) {
  const [open, setOpen] = useState(false);
  const opened = documents.filter((d) => d.opened).length;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">
        {opened} von {documents.length} geöffnet
      </summary>
      {open && (
        <>
          <ul className="mt-2 divide-y divide-line">
            {documents.map((d) => (
              <li key={d.id} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex-1 basis-40 min-w-0 [overflow-wrap:anywhere]">{d.name}</span>
                <span className="text-muted tabular-nums">{d.opened ? `geöffnet ${d.opened}` : d.access ? 'noch nicht geöffnet' : <Badge tone="amber">kein Zugang</Badge>}</span>
                <span className="flex gap-1">
                  <a className="btn-ghost btn-sm" href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer" aria-label={`${title} von ${d.name} ansehen`}>
                    Ansehen
                  </a>
                  <Delete ids={[d.id]} label="Löschen" name={`${title} von ${d.name} löschen`} question={`„${title}“ von ${d.name} löschen? ${d.opened ? `Das Dokument wurde schon geöffnet. ${d.name} sieht es danach nicht mehr.` : 'Es wurde noch nicht geöffnet.'}`} />
                </span>
              </li>
            ))}
          </ul>
          {documents.length > 1 && <Delete ids={documents.map((d) => d.id)} label={`Alle ${documents.length} löschen`} name={`Alle ${documents.length} von ${title} löschen`} question={`Alle ${documents.length} Dokumente „${title}“ löschen? ${opened ? `${opened} davon ${opened === 1 ? 'wurde' : 'wurden'} schon geöffnet. ` : ''}Die Empfänger:innen sehen sie danach nicht mehr.`} />}
        </>
      )}
    </details>
  );
}

function DeleteOpen({ ids, label, name, question }: { ids: string[]; label: string; name: string; question: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!confirm(question)) return;
    setBusy(true);
    const r = await fetch('/api/documents', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return alert((await r?.json().catch(() => null))?.error || 'Nicht gelöscht: Keine Verbindung zum Server.');
    router.refresh();
  }
  return (
    <button className="btn-ghost btn-sm" onClick={remove} disabled={busy} aria-label={name}>
      {busy ? <Spinner /> : label}
    </button>
  );
}
const Delete = whileOpen(DeleteOpen);
