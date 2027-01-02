import { BlockList, isIP } from 'node:net';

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

/** Cloudflare networks (https://www.cloudflare.com/ips/). Many customers share one such address. */
const CLOUDFLARE = new BlockList();
for (const net of '173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32'.split(' ')) {
  const [address, prefix] = net.split('/');
  CLOUDFLARE.addSubnet(address, Number(prefix), address.includes(':') ? 'ipv6' : 'ipv4');
}
export function isCloudflare(ip: string): boolean {
  return CLOUDFLARE.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

type Global = typeof globalThis & { __zeitlyEdgeSeenAt?: number };
/** Remembers that the recognised client address belongs to Cloudflare, i.e. the proxy setting does not fit. */
export function noteClientIp(ip: string | null): void {
  if (ip && isCloudflare(ip)) (globalThis as Global).__zeitlyEdgeSeenAt = Date.now();
}
/** Seen within the last hour? For the health check. */
export function proxyWarning(): string | null {
  const at = (globalThis as Global).__zeitlyEdgeSeenAt;
  return at && Date.now() - at < 3_600_000 ? 'Client address is a Cloudflare address: set trustedIPs in Traefik and TRUSTED_PROXY_COUNT=2 (ops/RUNBOOK.md section 6)' : null;
}
export function resetProxyWarning(): void {
  delete (globalThis as Global).__zeitlyEdgeSeenAt;
}
