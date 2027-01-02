import 'server-only';
import { cookies, headers } from 'next/headers';
import { env } from '@/lib/env';
import { browserLang, isLang, LANG_COOKIE, type Lang, type T } from './core';
import { loadT } from './load';

/**
 * What the person has chosen, otherwise the language of this device, otherwise German. The browser is asked only while
 * nobody is signed in: many phones are set to English, and nobody's app shall change by itself.
 */
export function langOf(user?: { lang?: string | null } | null): Lang {
  if (isLang(user?.lang)) return user.lang;
  const chosen = cookies().get(LANG_COOKIE)?.value;
  if (isLang(chosen)) return chosen;
  return (!user && browserLang(headers().get('accept-language'))) || 'de';
}

export const getT = (user?: { lang?: string | null } | null): Promise<T> => loadT(langOf(user));

/** So that the login page speaks the language of whoever was here last. No secret: that page writes it as well. */
export function rememberLang(lang: Lang): void {
  cookies().set(LANG_COOKIE, lang, { sameSite: 'lax', secure: env.appUrl.startsWith('https://'), path: '/', maxAge: 400 * 86400 });
}
