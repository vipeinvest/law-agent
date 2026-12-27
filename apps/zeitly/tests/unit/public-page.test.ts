import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import { metadata } from '@/app/layout';
import { generateMetadata as register } from '@/app/registrieren/page';
import { env } from '@/lib/env';
import { publicPage } from '@/lib/public-page';

const before = { ...env };
afterEach(() => void Object.assign(env, before));
const live = { appUrl: 'https://fairhours.example', signup: true, demo: false, signupTermsUrl: 'https://x.at/a', signupDpaUrl: 'https://x.at/b', signupTermsVersion: '1' };

it('search engines get the public pages only where a company can register', () => {
  Object.assign(env, live);
  expect(sitemap().map((p) => p.url)).toEqual(['https://fairhours.example', 'https://fairhours.example/stundencheck', 'https://fairhours.example/stundenliste-vorlage', 'https://fairhours.example/nachtzuschlag-gastgewerbe', 'https://fairhours.example/all-in-rechner', 'https://fairhours.example/lohnverrechnung', 'https://fairhours.example/registrieren']);
  expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/api/' }, sitemap: 'https://fairhours.example/sitemap.xml' });
  expect(publicPage('/', 'T', 'D').robots).toEqual({ index: true, follow: true });
  for (const off of [{ signup: false }, { demo: true }]) {
    Object.assign(env, live, off);
    expect(sitemap()).toEqual([]);
    expect(robots()).not.toHaveProperty('sitemap');
    expect(publicPage('/', 'T', 'D').robots).toEqual({ index: false, follow: false });
  }
});

it('everything else, and the personal link of a payroll office, stays out of the search', () => {
  Object.assign(env, live);
  expect(metadata.robots).toEqual({ index: false, follow: false });
  expect(register({ searchParams: {} }).robots).toEqual({ index: true, follow: true });
  expect(register({ searchParams: { lohn: 'abc' } })).toMatchObject({ robots: { index: false, follow: false }, alternates: { canonical: '/registrieren' } });
});

it('a shared link has a picture of the size it names, small enough for every messenger', () => {
  const [image] = publicPage('/', 'T', 'D').openGraph!.images as Array<{ url: string; width: number; height: number }>;
  const png = readFileSync(`public${image.url}`);
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([image.width, image.height]);
  expect(png.length).toBeLessThan(300_000);
  Object.assign(env, { appUrl: 'fairhours.example' });
  expect(publicPage('/', 'T', 'D').metadataBase).toBeNull();
});
