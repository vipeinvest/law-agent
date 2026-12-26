import { tk } from '@/i18n/core';

/** Why a time is wrong, to tap instead of typing. The person reads it in the own language, whoever decides in German. */
export const REASONS = {
  forgot_in: tk('Einstempeln vergessen'),
  forgot_out: tk('Ausstempeln vergessen'),
  break: tk('Pause stimmt nicht'),
  away: tk('War nicht beim Tablet'),
  twice: tk('Doppelt gestempelt'),
  other: tk('Anderer Grund'),
} as const;
export type Reason = keyof typeof REASONS;
export const REASON_KEYS = Object.keys(REASONS) as [Reason, ...Reason[]];

/** Which ones fit what is asked for. */
export const REASONS_FOR: Record<'add' | 'change' | 'remove', Reason[]> = {
  add: ['forgot_in', 'away', 'other'],
  change: ['forgot_in', 'forgot_out', 'break', 'other'],
  remove: ['twice', 'other'],
};
