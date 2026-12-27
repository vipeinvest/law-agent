import type { Metadata } from 'next';
import { NotFoundPage } from '@/components/ErrorPage';

export const metadata: Metadata = { title: 'Seite nicht gefunden' };

export default function NotFound() {
  return (
    <main className="min-h-dvh bg-paper flex items-center justify-center p-4">
      <NotFoundPage />
    </main>
  );
}
