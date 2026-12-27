import type { T } from '@/i18n/core';
import { dutyBlocks } from '@/domain/oncall';
import { dutyText } from '@/lib/format';
import type { OwnDuty } from '@/lib/oncall';
import { Badge, Card } from '@/components/ui';
import { BookDuties } from './BookDuties';

/** The own days on call: each with its hours (`daily`), or as stretches; those that are over can be taken over. */
export function DutyCard({ duties, daily, over, t }: { duties: OwnDuty[]; daily?: boolean; /** After the trial: only to be read. */ over?: boolean; t: T }) {
  const due = duties.filter((d) => d.state === 'due').map((d) => d.date);
  if (!duties.length) return null;
  const lines = (daily ? duties.map((d) => [d]) : dutyBlocks(duties).map((b) => b.days)).map((days) => ({ days, text: dutyText(days, t) }));
  const closed = duties.filter((d) => d.state === 'closed').length;
  return (
    <Card title={t('Rufbereitschaft')} className="mb-4">
      <ul className="text-sm space-y-1" data-testid="duties">
        {lines.map(({ days, text }) => (
          <li key={days[0].date} className="flex items-center justify-between gap-3">
            <span className="tabular-nums">{text}</span>
            {days.every((d) => d.state === 'booked') ? <Badge tone="green">{t('gebucht')}</Badge> : days.every((d) => d.state === 'off') ? <Badge>{t('abwesend')}</Badge> : days.every((d) => d.state === 'closed') ? <Badge tone="amber">{t('nicht eingetragen')}</Badge> : null}
          </li>
        ))}
      </ul>
      {closed > 0 && !over && <p className="text-xs text-muted mt-3">{t('Der Monat ist eingereicht. Eine fehlende Rufbereitschaft kannst du unter „Monat“ beim Tag als Korrektur beantragen.')}</p>}
      {due.length > 0 && !over && (
        <div className="mt-3 space-y-2">
          <BookDuties dates={due} />
          <p className="text-xs text-muted">{t('Einsätze in dieser Zeit trägst du zusätzlich als Arbeit ein.')}</p>
        </div>
      )}
    </Card>
  );
}
