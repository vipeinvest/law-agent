/** Whether this window shows a stored page because the server did not answer; found out in components/pwa.tsx. */
let stored = false;
export const CHECK = 'zt:check-server';

export const markStored = (on: boolean) => void (stored = on);

/** A stored page is left only once the server can bring a new one: a refresh that fails would take the clock away. */
export function refreshPage(router: { refresh: () => void }): void {
  if (stored) window.dispatchEvent(new Event(CHECK));
  else router.refresh();
}

/** Asks for the page itself, because it can fail while the rest of the app answers. */
export const pageIsBack = (): Promise<boolean> =>
  fetch(window.location.pathname + window.location.search, { redirect: 'manual', cache: 'no-store' }).then((r) => r.ok || r.type === 'opaqueredirect', () => false);
