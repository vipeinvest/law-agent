import { expect, it } from 'vitest';
import { projectLabel, secondName } from '@/domain/project-label';

it('a job that is only a licence plate is named once', () => {
  expect(projectLabel({ code: '7', name: 'Bremsen Berger' })).toBe('7 – Bremsen Berger');
  expect(projectLabel({ code: 'W-12345A', name: 'W-12345a' })).toBe('W-12345a');
  expect([secondName({ code: '7', name: 'Bremsen' }), secondName({ code: 'HOF', name: 'Hof' })]).toEqual(['7', null]);
});
