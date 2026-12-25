'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, FileText } from 'lucide-react';
import type { MyDocument } from '@/lib/documents';
import { Badge, Card } from './ui';

/** Opening takes it off the start page, so the page is read anew once the file had time to load. */
function useOpened() {
  const router = useRouter();
  return () => window.setTimeout(() => {
    navigator.serviceWorker?.controller?.postMessage('renew-start-page');
    router.refresh();
  }, 1500);
}

export function DocumentItem({ d, date }: { d: MyDocument; date?: string }) {
  const opened = useOpened();
  return (
    <li className="flex items-center gap-3 py-2.5">
      <a href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer" onClick={opened} className="flex items-center gap-3 min-w-0 flex-1">
        <FileText className="w-5 h-5 text-muted shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="font-medium underline underline-offset-2">{d.title}</span>
          {date && <span className="block text-xs text-muted">{date}</span>}
        </span>
        {!d.openedAt && <Badge tone="brand">Neu</Badge>}
      </a>
      <a href={`/api/documents/${d.id}?save=1`} onClick={opened} className="btn-ghost btn-sm shrink-0" aria-label={`${d.title} speichern`}>
        <Download className="w-5 h-5" />
      </a>
    </li>
  );
}

/** On the start page until opened. */
export function NewDocuments({ documents }: { documents: MyDocument[] }) {
  if (!documents.length) return null;
  return (
    <Card title={documents.length === 1 ? 'Neues Dokument' : 'Neue Dokumente'}>
      <ul className="divide-y divide-line text-sm" data-testid="new-documents">
        {documents.slice(0, 3).map((d) => (
          <DocumentItem key={d.id} d={d} />
        ))}
      </ul>
      {documents.length > 3 && (
        <Link className="underline text-sm" href="/app/dokumente">
          Alle ansehen
        </Link>
      )}
    </Card>
  );
}
