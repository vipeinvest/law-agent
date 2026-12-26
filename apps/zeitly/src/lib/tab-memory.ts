/** Something half finished that has to survive a reload of this tab: many a phone reloads the page while the mail app is open. */
const KEY = 'zt:step:';

export function remember(name: string, value: object): void {
  try {
    sessionStorage.setItem(KEY + name, JSON.stringify({ at: Date.now(), value }));
  } catch {
    // private mode or full: then a reload starts over
  }
}
export function recall<T extends object>(name: string, minutes: number): T | null {
  try {
    const { at, value } = JSON.parse(sessionStorage.getItem(KEY + name) ?? '{}');
    return at > Date.now() - minutes * 60_000 && value ? value : null;
  } catch {
    return null;
  }
}
export function forget(name: string): void {
  try {
    sessionStorage.removeItem(KEY + name);
  } catch {
    // nothing was kept
  }
}
