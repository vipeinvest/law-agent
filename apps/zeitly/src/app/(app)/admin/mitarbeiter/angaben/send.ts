/** null when it worked, otherwise what to tell. */
export async function send(method: string, url: string, body: object): Promise<string | null> {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (!res) return 'Keine Verbindung. Bitte nochmals versuchen.';
  return res.ok ? null : ((await res.json().catch(() => null))?.error ?? 'Nicht gespeichert.');
}
