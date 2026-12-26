import { tk } from '@/i18n/core';

export const PHONE_HINT = tk('Bitte prüfe die Telefonnummer, z. B. +43 664 1234567.');

/** The number as it is stored; null when it can't be dialled. */
export function readPhone(text: string): string | null {
  const s = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[‐-―]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[ ,/-]*(dw|klappe|kl|durchwahl)\b[ .:]*(?=\d{1,5}$)/i, '-')
    .trim();
  const digits = (x: string) => x.replace(/\D/g, '').length;
  if (!/^\(?\+?[\d ()/.-]+$/.test(s) || digits(s) < 5 || digits(s) > 16 || s.length > 40) return null;
  // two numbers in one field would be dialled as one
  const [first, ...more] = s.split('/');
  return digits(first) >= (/^\(?(\+|00)/.test(s) ? 10 : 6) && digits(more.join('')) >= 5 ? null : s;
}

/** For a link that starts the call: "+43 (0) 664 123-45" is dialled without the zero in brackets. */
export const phoneHref = (phone: string) => `tel:${phone.replace(/^\(?(\+|00)([\d /.)-]*)\(0\)/, '$1$2').replace(/[^\d+]/g, '')}`;
