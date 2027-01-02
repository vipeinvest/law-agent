import type { MetadataRoute } from 'next';
import { env } from '@/lib/env';
import { searchable } from '@/lib/public-page';

export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  return searchable() ? ['', '/stundencheck', '/stundenliste-vorlage', '/nachtzuschlag-gastgewerbe', '/all-in-rechner', '/lohnverrechnung', '/registrieren'].map((path) => ({ url: `${env.appUrl}${path}` })) : [];
}
