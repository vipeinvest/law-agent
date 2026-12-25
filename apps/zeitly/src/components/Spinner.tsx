'use client';
import clsx from 'clsx';
import { useT } from '@/i18n/client';

export function Spinner({ className }: { className?: string }) {
  const t = useT();
  return <span className={clsx('inline-block w-4 h-4 border-2 border-current border-r-transparent rounded-full animate-spin', className)} aria-label={t('Lädt')} />;
}
