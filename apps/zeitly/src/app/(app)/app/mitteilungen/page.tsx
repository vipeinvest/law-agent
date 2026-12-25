import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { noticesFor } from '@/lib/notices';
import { NoticeItem } from '@/components/Notices';
import { Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function NoticesPage() {
  const s = await requireSession();
  const notices = await noticesFor(await getDb(), s.org, s.user.id);
  return (
    <div className="max-w-2xl">
      <PageHeader title="Mitteilungen" subtitle="Was dein Betrieb dir geschrieben hat" />
      <Card>
        {notices.length ? (
          <ul className="divide-y divide-line">
            {notices.map((n) => (
              <NoticeItem key={n.id} n={n} timeZone={s.org.time_zone} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Derzeit gibt es keine Mitteilungen.</p>
        )}
      </Card>
      <p className="text-sm text-muted mt-3">Wer eine Mitteilung geschrieben hat und die Admins sehen, wann du sie als gelesen bestätigt hast.</p>
    </div>
  );
}
