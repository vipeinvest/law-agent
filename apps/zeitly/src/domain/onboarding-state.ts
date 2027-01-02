/** Where a questionnaire stands and what the admin can do with it. Pure, shared by list, detail page and API. */
export type OnboardingKind = 'none' | 'sent' | 'opened' | 'reopened' | 'changed' | 'submitted' | 'reviewed' | 'sent_to_payroll' | 'expired' | 'cancelled';

export interface OnboardingFacts {
  /** Latest link */
  link: { status: string; expiresAt: string } | null;
  /** The data as they are now were submitted at … (null: never, or changed since then) */
  submittedAt: string | null;
  reviewedAt: string | null;
  sentToPayrollAt: string | null;
  /** The person has submitted the questionnaire at least once */
  submittedBefore: boolean;
}
export interface OnboardingState {
  kind: OnboardingKind;
  linkOpen: boolean;
  submittedBefore: boolean;
  canReview: boolean;
  canReopen: boolean;
  /** Only submitted or reviewed data may go to payroll, and only while nobody can change them. */
  canSend: boolean;
}

export function onboardingState(f: OnboardingFacts, now = new Date()): OnboardingState {
  const pending = f.link?.status === 'sent' || f.link?.status === 'opened';
  const linkOpen = pending && new Date(f.link!.expiresAt) > now;
  const kind = ((): OnboardingKind => {
    if (linkOpen) return f.submittedBefore ? 'reopened' : (f.link!.status as 'sent' | 'opened');
    if (f.sentToPayrollAt) return 'sent_to_payroll';
    if (f.reviewedAt) return 'reviewed';
    if (f.submittedAt) return 'submitted';
    if (f.submittedBefore) return 'changed';
    if (!f.link) return 'none';
    return f.link.status === 'cancelled' ? 'cancelled' : 'expired';
  })();
  return {
    kind,
    linkOpen,
    submittedBefore: f.submittedBefore,
    canReview: !linkOpen && f.submittedBefore && !f.reviewedAt,
    canReopen: !linkOpen && f.submittedBefore,
    canSend: !linkOpen && (!!f.submittedAt || !!f.reviewedAt),
  };
}

export const ONBOARDING_LABELS: Record<OnboardingKind, { text: string; tone: 'gray' | 'amber' | 'blue' | 'green' | 'red' }> = {
  none: { text: 'nicht gestartet', tone: 'gray' },
  sent: { text: 'Link gesendet', tone: 'amber' },
  opened: { text: 'in Bearbeitung', tone: 'amber' },
  reopened: { text: 'wieder geöffnet', tone: 'amber' },
  changed: { text: 'geändert', tone: 'red' },
  submitted: { text: 'eingereicht', tone: 'blue' },
  reviewed: { text: 'geprüft', tone: 'green' },
  sent_to_payroll: { text: 'an LV gesendet', tone: 'green' },
  expired: { text: 'Link abgelaufen', tone: 'red' },
  cancelled: { text: 'Link gesperrt', tone: 'gray' },
};
