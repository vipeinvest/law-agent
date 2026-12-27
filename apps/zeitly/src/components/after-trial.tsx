'use client';
import Link from 'next/link';
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';

const Over = createContext(false);

/** After the trial records are only read: what would be refused is not offered. Set once by the layout. */
export function AfterTrial({ over, children }: { over: boolean; children: ReactNode }) {
  return <Over.Provider value={over}>{children}</Over.Provider>;
}
export const useAfterTrial = () => useContext(Over);

/** A button or form that goes away after the trial. */
export function whileOpen<P extends object>(Inner: ComponentType<P>) {
  function WhileOpen(props: P) {
    return useAfterTrial() ? null : <Inner {...props} />;
  }
  return WhileOpen;
}

/** Settings and master data stay to be read after the trial, but nothing in them can be changed. */
export function ReadAfterTrial({ children }: { children: ReactNode }) {
  return (
    <fieldset disabled={useAfterTrial()} className="contents">
      {children}
    </fieldset>
  );
}

/** A link to a page that is only there to enter something. */
export const EnterLink = whileOpen(Link);
