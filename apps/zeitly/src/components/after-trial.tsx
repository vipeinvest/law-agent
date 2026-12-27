'use client';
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
