import type { BrowserContext } from '@playwright/test';

/** Playwright's offline switch does not reach requests that the service worker makes itself, so they are cut there as well. */
export async function setOffline(ctx: BrowserContext, offline: boolean) {
  await ctx.setOffline(offline);
  for (const w of ctx.serviceWorkers())
    await w.evaluate((off) => {
      const g = globalThis as unknown as { fetch: unknown; realFetch?: unknown };
      g.realFetch ??= g.fetch;
      g.fetch = off ? () => Promise.reject(new TypeError('offline')) : g.realFetch;
    }, offline);
}
