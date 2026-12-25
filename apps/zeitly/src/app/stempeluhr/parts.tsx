'use client';
import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

export interface Person {
  id: string;
  name: string;
}

export function Back({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="btn-ghost -ml-4 mb-2 !min-h-[52px] text-lg" onClick={onClick} disabled={disabled}>
      <ArrowLeft className="w-5 h-5" /> {children}
    </button>
  );
}
