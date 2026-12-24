import { isIP } from 'node:net';

/**
 * Number of own proxies in front of the app. Each one appends the address it was called from to X-Forwarded-For,
 * so only the last N entries are reliable; everything before them comes from the client.
 * 1 = Traefik alone (docker-compose.yml), 2 = Cloudflare → Traefik with trustedIPs (ops/RUNBOOK.md section 6), 0 = no proxy.
 */
export function trustedProxyCount(value: string | undefined): number {
  return /^\d$/.test(value?.trim() ?? '') ? Number(value) : 1;
}

/** Client address from X-Forwarded-For, or null when there is none that a trusted proxy has written. */
export function forwardedClientIp(header: string | null, proxies: number): string | null {
  if (!header || proxies < 1) return null;
  const chain = header.split(',');
  return cleanIp(chain[Math.max(0, chain.length - proxies)]);
}

function cleanIp(raw: string): string | null {
  let ip = raw.trim();
  const bracket = /^\[([^\]]+)\](:\d+)?$/.exec(ip);
  if (bracket) ip = bracket[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.split(':')[0];
  ip = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  return isIP(ip) ? ip : null;
}

/** Address used for counting: IPv4 as is, IPv6 by its /64 network (one connection owns the whole network). */
export function ipBucket(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
