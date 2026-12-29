import { createHmac, timingSafeEqual } from 'node:crypto';

export const ROUTES = ['home', 'catalog', 'product', 'stores', 'store', 'community', 'article'] as const;
export const REFERRALS = ['direct-or-hidden', 'internal', 'github.com', 'linkedin.com', 'google.com', 'bing.com', 'mail.google.com', 'other-external'] as const;
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const PER_HOUR = 100;
export type Visit = { route: string; referral: string; country: string | null; network: string | null; timestamp: number };
export function validSecret(value: unknown): value is string { return typeof value === 'string' && value.length >= 32; }
export function validVisit(value: unknown, now: number): value is Visit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Visit;
  if (Object.keys(v).sort().join(',') !== 'country,network,referral,route,timestamp') return false;
  const ipv4 = typeof v.network === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}\.0\/24$/.test(v.network)
    && v.network.split('.').slice(0,3).every(s => Number(s) <= 255 && String(Number(s)) === s);
  const ipv6 = typeof v.network === 'string' && /^[0-9a-f]{1,4}:[0-9a-f]{1,4}:[0-9a-f]{1,4}::\/48$/.test(v.network);
  return ROUTES.includes(v.route as never) && REFERRALS.includes(v.referral as never)
    && (v.country === null || (typeof v.country === 'string' && /^[A-Z]{2}$/.test(v.country)))
    && (v.network === null || ipv4 || ipv6)
    && Number.isSafeInteger(v.timestamp) && Math.abs(now - v.timestamp) <= 30_000;
}
export function signature(visit: Visit, secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify([visit.route, visit.referral, visit.country, visit.network, visit.timestamp])).digest('hex');
}
export function authorizedVisit(value: unknown, rawSignature: unknown, secret: unknown, now: number): value is Visit {
  if (!validSecret(secret) || !validVisit(value, now) || typeof rawSignature !== 'string' || !/^[0-9a-f]{64}$/.test(rawSignature)) return false;
  return timingSafeEqual(Buffer.from(rawSignature,'hex'), Buffer.from(signature(value,secret),'hex'));
}
export class MinuteBudget {
  private minute = -1;
  private count = 0;
  accept(now: number) {
    const minute = Math.floor(now / 60_000);
    if (minute !== this.minute) { this.minute = minute; this.count = 0; }
    return ++this.count <= 20;
  }
}
export function hourBucket(now: number) {
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  return { id: new Date(hour).toISOString(), expiresAt: new Date(hour + RETENTION_MS) };
}
