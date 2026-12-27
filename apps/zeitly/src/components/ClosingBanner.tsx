import Link from 'next/link';
import { toISODate } from '@/domain/time';
import type { Translate } from '@/i18n/core';
import { fmtDate } from '@/lib/format';
import type { OrgRow, UserRow } from '@/lib/org';

/** Everybody hears that their records will be gone, not only whoever had the company deleted. */
export function ClosingBanner({ org, user, t }: { org: OrgRow; user: UserRow; t: Translate }) {
  if (!org.closes_at) return null;
  return (
    <div role="status" data-testid="closing-banner" className="mb-4 rounded-xl px-4 py-3 text-sm bg-red-50 text-red-900">
      {t('{firm} wird am {day} mit allen Daten aus Fairhours gelöscht.', { firm: org.name, day: fmtDate(toISODate(org.closes_at, org.time_zone)) })}{' '}
      {user.role === 'owner' ? (
        <Link className="underline font-medium" href="/admin/einstellungen#firma-loeschen">
          {org.closing_by === 'operator' ? 'Vorher herunterladen' : 'Herunterladen oder zurücknehmen'}
        </Link>
      ) : (
        t('Lade vorher herunter, was du brauchst.')
      )}
    </div>
  );
}
