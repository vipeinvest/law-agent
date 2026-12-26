import { describe, expect, it } from 'vitest';
import { forwardedClientIp, ipBucket, isCloudflare, trustedProxyCount } from '@/lib/client-ip';

describe('client address from the proxy chain', () => {
  it('one proxy (Traefik): only the entry added by the proxy counts', () => {
    expect(forwardedClientIp('81.10.1.1', 1)).toBe('81.10.1.1');
    expect(forwardedClientIp('1.2.3.4, 81.10.1.1', 1)).toBe('81.10.1.1');
  });
  it('two proxies (Cloudflare → Traefik): second entry from the right', () => {
    expect(forwardedClientIp('81.10.1.1, 172.70.1.1', 2)).toBe('81.10.1.1');
    expect(forwardedClientIp('1.2.3.4, 81.10.1.1, 172.70.1.1', 2)).toBe('81.10.1.1');
    expect(forwardedClientIp('172.70.1.1', 2)).toBe('172.70.1.1'); // Traefik does not pass the outer entry on
  });
  it('no proxy: the header is never used', () => {
    expect(forwardedClientIp('1.2.3.4', 0)).toBeNull();
  });
  it('returns only real addresses', () => {
    expect(forwardedClientIp(null, 1)).toBeNull();
    expect(forwardedClientIp('', 1)).toBeNull();
    expect(forwardedClientIp('1.2.3.4, unknown', 1)).toBeNull();
    expect(forwardedClientIp('::ffff:81.10.1.1', 1)).toBe('81.10.1.1');
    expect(forwardedClientIp('81.10.1.1:51234', 1)).toBe('81.10.1.1');
    expect(forwardedClientIp('[2001:db8::1]:443', 1)).toBe('2001:db8::1');
  });
  it('counts an IPv6 connection by its /64 network', () => {
    expect(ipBucket('81.10.1.1')).toBe('81.10.1.1');
    expect(ipBucket('2001:db8:1:2:aaaa::1')).toBe(ipBucket('2001:0DB8:1:2::ffff'));
    expect(ipBucket('2001:db8:1:3::1')).not.toBe(ipBucket('2001:db8:1:2::1'));
    expect(ipBucket('::1')).toBe('0:0:0:0::/64');
  });
  it('TRUSTED_PROXY_COUNT: default 1, invalid values fall back to 1', () => {
    expect(trustedProxyCount(undefined)).toBe(1);
    expect(trustedProxyCount('')).toBe(1);
    expect(trustedProxyCount('abc')).toBe(1);
    expect(trustedProxyCount('-1')).toBe(1);
    expect(trustedProxyCount('0')).toBe(0);
    expect(trustedProxyCount('2')).toBe(2);
  });
});

describe('Cloudflare networks', () => {
  it('are recognised, other addresses are not', () => {
    for (const ip of ['172.70.1.1', '104.16.0.1', '162.159.255.255', '2606:4700::1', '2a06:98c7:ffff::1']) expect(isCloudflare(ip), ip).toBe(true);
    for (const ip of ['81.10.1.1', '172.72.0.1', '104.28.0.1', '10.0.0.1', '2a02:8388::1']) expect(isCloudflare(ip), ip).toBe(false);
  });
});
