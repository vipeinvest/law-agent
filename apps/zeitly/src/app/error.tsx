'use client';
import { ErrorPage } from '@/components/ErrorPage';

/** Also when the layout of the app cannot load, for example without the database. */
export default function RootError({ error }: { error: Error & { digest?: string } }) {
  return (
    <main className="min-h-dvh bg-paper flex items-center justify-center p-4">
      <ErrorPage error={error} />
    </main>
  );
}
