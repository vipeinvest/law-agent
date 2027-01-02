'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useT } from '@/i18n/client';

/** A window over the page, on phones at the bottom edge. Escape closes it, and the page behind cannot be reached. */
export function Sheet({ title, subtitle, children, onClose }: { title: string; subtitle?: ReactNode; children: ReactNode; onClose: () => void }) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    if (!dialog.current?.open) dialog.current?.showModal();
    // opening moves the focus to the first button, whatever had it before
    dialog.current?.querySelector<HTMLElement>('[data-focus]')?.focus();
    // taken away without being closed, the browser leaves the focus nowhere
    return () => {
      if (document.activeElement === document.body && before instanceof HTMLElement) before.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} aria-label={title} onClose={onClose} className="card p-5 text-left w-full sm:max-w-lg max-w-full fixed inset-0 mx-auto !mt-auto !mb-0 sm:!mb-auto rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] backdrop:bg-black/40">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h2 className="font-semibold text-lg">{title}</h2>
          {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
        </div>
        <button className="btn-ghost btn-sm" onClick={() => dialog.current?.close()} aria-label={t('Schließen')}>
          <X className="w-5 h-5" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
