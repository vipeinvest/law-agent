import { expect, it } from 'vitest';
import { isFree, isKind, isMarginal } from '@/domain/employment-kind';

it('knows how somebody is employed, in the words of lists', () => {
  for (const text of ['geringfügig', 'geringf.', 'GFB', 'gfg.', 'GfG', 'geringfügig beschäftigt']) expect([text, isMarginal(text), isFree(text)]).toEqual([text, true, false]);
  for (const text of ['freier Dienstnehmer', 'Freie Dienstnehmerin', 'fr. DN', 'FDV', 'freier Dienstvertrag', 'Honorar', 'auf Honorarbasis', 'Werkvertrag', 'freie Mitarbeiterin']) expect([text, isFree(text), isKind(text)]).toEqual([text, true, true]);
  for (const text of ['frei', 'Mitarbeiter', 'Freitag', 'Honorarberater', 'Dienstnehmer', 'Werkstatt']) expect([text, isFree(text), isMarginal(text)]).toEqual([text, false, false]);
  for (const text of ['Angestellt', 'Angestellte', 'Arbeiterin', 'TZ']) expect([text, isKind(text)]).toEqual([text, true]);
  expect(isKind('Angestellte im Verkauf')).toBe(false);
});
