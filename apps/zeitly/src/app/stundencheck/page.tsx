import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { signupOpen } from '@/lib/env';
import { publicPage } from '@/lib/public-page';
import { TRIAL } from '@/lib/trial';
import { PublicFrame } from '@/components/landing/PublicFrame';
import { Checker } from './Checker';

export const generateMetadata = (): Metadata => ({
  title: 'Stundenliste prüfen',
  ...publicPage('/stundencheck', 'Hält deine Stundenliste dem Arbeitszeitgesetz stand?', 'Excel-Datei auswählen oder Liste einfügen und sofort sehen, wo Pausen fehlen, Ruhezeiten zu kurz oder Tage zu lang sind. Kostenlos, ohne Anmeldung, und die Liste bleibt in deinem Browser.'),
});
export const dynamic = 'force-dynamic';

export default function TimesheetCheckPage() {
  if (!signupOpen()) notFound();
  return (
    <PublicFrame loginHref="/login">
      <Checker trialDays={TRIAL.days} />
    </PublicFrame>
  );
}
