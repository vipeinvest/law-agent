import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { canDistribute, givenDocuments } from '@/lib/documents';
import { fmtDateTime } from '@/lib/format';
import { Card, PageHeader } from '@/components/ui';
import { GivenList } from './GivenList';
import { EnterLink } from '@/components/after-trial';

export const dynamic = 'force-dynamic';

export default async function DocumentsPage({ searchParams }: { searchParams: { verteilt?: string; schon?: string; alle?: string } }) {
  const s = await requireSession();
  if (!canDistribute(s.user)) redirect('/admin');
  const { groups, more } = await givenDocuments(await getDb(), s, searchParams.alle ? 1000 : 24);
  const [given, already] = [Number(searchParams.verteilt), Number(searchParams.schon) || 0];
  return (
    <div className="space-y-4">
      <PageHeader
        title="Dokumente"
        subtitle="Lohnzettel verteilen und sehen, wer sie geöffnet hat"
        action={
          <EnterLink className="btn-primary btn-sm" href="/admin/dokumente/neu">
            Dokumente verteilen
          </EnterLink>
        }
      />
      {searchParams.verteilt && Number.isFinite(given) && (
        <p role="status" className="text-sm bg-brand-soft rounded-lg px-3 py-2">
          {given === 1 ? '1 Dokument' : `${given} Dokumente`} verteilt.{already > 0 && ` ${already} ${already === 1 ? 'war' : 'waren'} schon da und ${already === 1 ? 'wurde' : 'wurden'} nicht nochmals verteilt.`}
        </p>
      )}
      {!groups.length && (
        <Card>
          <p className="text-sm text-muted max-w-prose">Noch nichts verteilt. Lade die Lohnzettel als eine Sammel-PDF oder als einzelne PDFs hoch: Jede Seite wird der richtigen Person zugeordnet, du prüfst und verteilst. Jede:r sieht nur die eigenen.</p>
        </Card>
      )}
      {groups.map((g) => {
        const print = [...new Set(g.documents.filter((d) => !d.access && !d.openedAt).map((d) => d.name))];
        const noMail = [...new Set(g.documents.filter((d) => d.noMail && d.access && !d.openedAt).map((d) => d.name))];
        return (
          <Card key={`${g.kind} ${g.month} ${g.title}`}>
            <section data-testid="given-documents" className="text-sm space-y-2">
              <h2 className="font-semibold text-base [overflow-wrap:anywhere]">{g.title}</h2>
              <GivenList title={g.title} documents={g.documents.map((d) => ({ id: d.id, name: d.name, access: d.access, opened: d.openedAt && fmtDateTime(d.openedAt, s.org.time_zone) }))} />
              {print.length > 0 && <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 [overflow-wrap:anywhere]">Ohne Zugang zur App, bitte ausdrucken oder selbst schicken: {print.join(', ')}</p>}
              {noMail.length > 0 && <p className="text-muted [overflow-wrap:anywhere]">Keine E-Mail ging an: {noMail.join(', ')}. Das Dokument steht in der App.</p>}
              {g.without.length > 0 && <p className="text-muted [overflow-wrap:anywhere]">Noch ohne: {g.without.join(', ')}</p>}
            </section>
          </Card>
        );
      })}
      {more && (
        <Link className="btn-ghost btn-sm border border-line" href="/admin/dokumente?alle=1">
          Ältere anzeigen
        </Link>
      )}
    </div>
  );
}
