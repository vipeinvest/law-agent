import type { Metadata } from 'next';
import { env, signupOpen } from './env';

/** Search engines get the pages for new customers, and only where these can register. Everything else says noindex (app/layout.tsx). */
export const searchable = () => signupOpen() && !env.demo;

/** What a search engine and the preview of a shared link show of a public page. */
export function publicPage(path: string, title: string, description: string, index = true): Metadata {
  return {
    metadataBase: URL.canParse(env.appUrl) ? new URL(env.appUrl) : null,
    description,
    alternates: { canonical: path },
    robots: index && searchable() ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: { type: 'website', siteName: 'Fairhours', locale: 'de_AT', url: path, title, description, images: [{ url: '/vorschau.png', width: 1200, height: 630, alt: 'Fairhours: Die Arbeitszeiten deiner Leute, fertig für die Lohnverrechnung' }] },
    twitter: { card: 'summary_large_image' },
  };
}
