import type { T } from '@/i18n/core';
import { dutyBlocks } from '@/domain/oncall';
import { dutyText, fmtDate } from '@/lib/format';
import type { OwnDuty } from '@/lib/oncall';
import { Badge, Card } from '@/components/ui';
import { BookDuties } from './BookDuties';

/** The own days on call: each with its hours (`daily`), or as stretches; those that are over can be taken over. */
export function DutyCard({ duties, daily, t }: { duties: OwnDuty[]; daily?: boolean; t: T }) {
  const due = duties.filter((d) => d.state === 'due').map((d) => d.date);
  if (!duties.length) return null;
  const lines = daily ? duties.map((d) => ({ days: [d], text: d.start === d.end ? dutyText(dutyBlocks([d])[0], t) : `${fmtDate(d.date, { weekday: true, year: false }, t)} ${d.start}–${d.end}` })) : dutyBlocks(duties).map((b) => ({ days: b.days, text: dutyText(b, t) }));
  return (
    <Card title={t('Rufbereitschaft')} className="mb-4">
      <ul className="text-sm space-y-1" data-testid="duties">
        {lines.map(({ days, text }) => (
          <li key={days[0].date} className="flex items-center justify-between gap-3">
            <span className="tabular-nums">{text}</span>
            {days.every((d) => d.state === 'booked') ? <Badge tone="green">{t('gebucht')}</Badge> : days.every((d) => d.state === 'off') ? <Badge>{t('abwesend')}</Badge> : null}
          </li>
        ))}
      </ul>
      {due.length > 0 && (
        <div className="mt-3 space-y-2">
          <BookDuties dates={due} />
          <p className="text-xs text-muted">{t('Einsätze in dieser Zeit trägst du zusätzlich als Arbeit ein.')}</p>
        </div>
      )}
    </Card>
  );
}
