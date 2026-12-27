import type { MetadataRoute } from 'next';
import { env } from '@/lib/env';
import { searchable } from '@/lib/public-page';

export const dynamic = 'force-dynamic'; // the address is known when the server runs, not when it is built

/** Pages that are not for search engines say so themselves; to read that, a crawler has to be let in. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', disallow: '/api/' }, ...(searchable() ? { sitemap: `${env.appUrl}/sitemap.xml` } : {}) };
}
