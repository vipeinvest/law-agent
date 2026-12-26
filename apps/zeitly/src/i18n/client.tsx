'use client';
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { de, HTML_LANG, makeT, tk, type Dict, type Lang, type T } from './core';

const Language = createContext<T>(de);

/** Texts for client components; German outside of a provider, for example on the onboarding pages. */
export const useT = (): T => useContext(Language);

/** Sets the language that browsers and screen readers go by. The root layout cannot know it: it also serves static pages. */
export function HtmlLang({ lang }: { lang: Lang }) {
  useEffect(() => {
    document.documentElement.lang = HTML_LANG[lang];
  }, [lang]);
  // before the page is painted, so that a browser does not offer to translate it
  return <script dangerouslySetInnerHTML={{ __html: `document.documentElement.lang=${JSON.stringify(HTML_LANG[lang])}` }} />;
}

/**
 * The dictionary comes with the page, so a page from the cache speaks the right language without a connection.
 * Admin pages stay German; the layout is not loaded again on the way there, so the address decides.
 */
export function I18nProvider({ lang, dict, office = false, children }: { lang: Lang; dict: Dict; office?: boolean; children: ReactNode }) {
  const path = usePathname() ?? '';
  const german = path.startsWith('/admin') || (office && path.startsWith('/firmen'));
  const t = useMemo(() => (german ? de : makeT(lang, dict)), [german, lang, dict]);
  return (
    <Language.Provider value={t}>
      <HtmlLang lang={t.lang} />
      {children}
    </Language.Provider>
  );
}

/** For a part of a page in another language, such as the person at the shared tablet. */
export const LanguageOf = ({ t, children }: { t: T; children: ReactNode }) => <Language.Provider value={t}>{children}</Language.Provider>;

const SEVERITY = { error: tk('Verstoß'), warn: tk('Hinweis'), info: tk('Info') };
export const SeverityText = ({ severity }: { severity: keyof typeof SEVERITY }) => <>{useT()(SEVERITY[severity])}</>;
