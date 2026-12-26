import { expect, it } from 'vitest';
import { linkParts } from '@/components/Notices';

it.each([
  ['Mehr: https://example.com/zeiten.', ['Mehr: ', 'https://example.com/zeiten', '.']],
  ['„https://example.com/zeiten“ lesen', ['„', 'https://example.com/zeiten', '“ lesen']],
  ['(siehe https://example.com/a).', ['(siehe ', 'https://example.com/a', ').']],
  ['https://de.wikipedia.org/wiki/Wien_(Stadt), dann Https://b.at!', ['', 'https://de.wikipedia.org/wiki/Wien_(Stadt)', ', dann ', 'Https://b.at', '!']],
  ['javascript:alert(1) und kein Link', ['javascript:alert(1) und kein Link']],
])('links in %s', (text, parts) => {
  expect(linkParts(text)).toEqual(parts);
  expect(linkParts(text).join('')).toBe(text);
});
