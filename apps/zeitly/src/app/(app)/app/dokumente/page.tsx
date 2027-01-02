import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { documentsFor } from '@/lib/documents';
import { getT } from '@/i18n/server';
import { fmtDateTime } from '@/lib/format';
import { DocumentItem } from '@/components/Documents';
import { Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function MyDocumentsPage() {
  const s = await requireSession();
  const t = await getT(s.user);
  const documents = await documentsFor(await getDb(), s.org.id, s.user.id);
  return (
    <div className="space-y-4">
      <PageHeader title={t('Dokumente')} subtitle={t('Lohnzettel und anderes, das für dich bereitliegt')} />
      <Card>
        {documents.length ? (
          <ul className="divide-y divide-line text-sm" data-testid="my-documents">
            {documents.map((d) => (
              <DocumentItem key={d.id} d={d} date={t('Bereitgestellt am {date}', { date: fmtDateTime(d.createdAt, s.org.time_zone) })} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t('Noch kein Dokument. Sobald eines für dich bereitliegt, siehst du es hier und auf der Startseite.')}</p>
        )}
      </Card>
      {documents.length > 0 && <p className="text-sm text-muted max-w-prose">{t('Speichere dir wichtige Dokumente selbst ab. Nach einem Austritt aus der Firma endet dein Zugang.')}</p>}
    </div>
  );
}
