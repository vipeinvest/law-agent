import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Fairhours', template: '%s · Fairhours' },
  description: 'Arbeitszeiterfassung für Österreich – einfach, gesetzeskonform, bereit für die Lohnverrechnung.',
  robots: { index: false, follow: false }, // the public pages say otherwise: lib/public-page.ts
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Fairhours' },
  icons: { icon: '/icons/icon.svg', apple: '/icons/apple-touch-icon.png' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#1f5f5b',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // the pages in other languages set their own (see HtmlLang), before the browser compares it with this one
    <html lang="de-AT" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
