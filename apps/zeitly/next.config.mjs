/** @type {import('next').NextConfig} */
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  },
];
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    serverComponentsExternalPackages: ['@electric-sql/pglite', 'pg', 'exceljs', 'pdf-lib'],
    // Node 22 loads these files ("module-sync"), but the tracing of the standalone build does not know them
    outputFileTracingIncludes: {
      '/**': ['async', 'generator'].map((x) => `./node_modules/.pnpm/${x}-function@*/node_modules/${x}-function/require.mjs`),
      // runs in a process of its own and is loaded by path: src/lib/pdf-pages.ts
      '/api/documents': ['./src/lib/pdf-worker.ts', './node_modules/unpdf/package.json', './node_modules/unpdf/dist/**/*'],
    },
  },
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};
export default nextConfig;
