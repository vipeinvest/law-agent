import { describe, expect, it } from 'vitest';
import { onboardingState, type OnboardingFacts } from '@/domain/onboarding-state';

const NOW = new Date('2026-11-10T12:00:00Z');
const link = (status: string, expiresAt = '2026-11-20T00:00:00Z') => ({ status, expiresAt });
const at = '2026-11-02T08:00:00Z';
const state = (f: Partial<OnboardingFacts>) => onboardingState({ link: null, submittedAt: null, reviewedAt: null, sentToPayrollAt: null, submittedBefore: false, ...f }, NOW);

describe('questionnaire state', () => {
  it('before the first submission', () => {
    expect(state({}).kind).toBe('none');
    expect(state({ link: link('sent') }).kind).toBe('sent');
    expect(state({ link: link('opened') }).kind).toBe('opened');
    expect(state({ link: link('opened', '2026-11-09T00:00:00Z') })).toMatchObject({ kind: 'expired', linkOpen: false, canReopen: false });
    expect(state({ link: link('cancelled') })).toMatchObject({ kind: 'cancelled', canReview: false, canSend: false });
  });
  it('after the submission', () => {
    const s = { submittedBefore: true, submittedAt: at };
    expect(state({ ...s, link: link('submitted') })).toMatchObject({ kind: 'submitted', canReview: true, canReopen: true, canSend: true });
    expect(state({ ...s, link: link('reviewed'), reviewedAt: at })).toMatchObject({ kind: 'reviewed', canReview: false, canSend: true });
    expect(state({ ...s, link: link('reviewed'), reviewedAt: at, sentToPayrollAt: at }).kind).toBe('sent_to_payroll');
    // reopened, nothing changed, link withdrawn
    expect(state({ ...s, link: link('cancelled') })).toMatchObject({ kind: 'submitted', canReview: true });
  });
  it('reopened', () => {
    expect(state({ submittedBefore: true, submittedAt: at, reviewedAt: at, link: link('sent') })).toMatchObject({ kind: 'reopened', canReview: false, canReopen: false, canSend: false });
    for (const l of [link('cancelled'), link('expired'), link('opened', '2026-11-09T00:00:00Z')]) expect(state({ submittedBefore: true, link: l })).toMatchObject({ kind: 'changed', canReview: true, canReopen: true, canSend: false });
    expect(state({ submittedBefore: true, reviewedAt: at, link: link('cancelled') })).toMatchObject({ kind: 'reviewed', canSend: true });
  });
});
