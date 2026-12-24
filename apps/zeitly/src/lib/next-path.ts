/** The page to open after signing in: a path of this app, never another address. */
export function nextPath(next: string | null | undefined): string | null {
  if (!next?.startsWith('/')) return null;
  const base = 'http://app.invalid';
  try {
    const u = new URL(next, base);
    return u.origin === base ? u.pathname + u.search + u.hash : null;
  } catch {
    return null;
  }
}
