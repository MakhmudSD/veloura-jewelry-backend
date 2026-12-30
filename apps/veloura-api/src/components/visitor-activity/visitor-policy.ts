import { createHmac, timingSafeEqual } from 'node:crypto';

export const ROUTES = ['home', 'catalog', 'product', 'stores', 'store', 'community', 'article'] as const;
export const REFERRALS = ['direct-or-hidden', 'internal', 'github.com', 'linkedin.com', 'google.com', 'bing.com', 'mail.google.com', 'other-external'] as const;
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const PER_MINUTE = 20;
export const PER_HOUR = 100;
export const PER_DAY = 500;
export type Visit = { route: string; referral: string; country: string | null; network: string | null; timestamp: number };
export function validSecret(value: unknown): value is string { return typeof value === 'string' && value.length >= 32; }
export function validVisit(value: unknown, now: number): value is Visit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Visit;
  if (Object.keys(v).sort().join(',') !== 'country,network,referral,route,timestamp') return false;
  const ipv4 = typeof v.network === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}\.0\/24$/.test(v.network)
    && v.network.split('.').slice(0,3).every(s => Number(s) <= 255 && String(Number(s)) === s);
  const ipv6 = typeof v.network === 'string' && /^[23][0-9a-f]{3}:[0-9a-f]{1,4}:[0-9a-f]{1,4}::\/48$/.test(v.network)
    && !v.network.startsWith('2002:'); // 6to4 embeds the complete IPv4 address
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
export function probeSignature(time: string, secret: string): string {
  return createHmac('sha256',secret).update('veloura-visitor-relay-v1:'+time).digest('hex');
}
export function authorizedProbe(time: unknown, sig: unknown, key: string, now: number) {
  return typeof time === 'string' && /^\d{13}$/.test(time) && Math.abs(now-Number(time)) <= 30_000
    && typeof sig === 'string' && /^[0-9a-f]{64}$/.test(sig)
    && timingSafeEqual(Buffer.from(sig,'hex'),Buffer.from(probeSignature(time,key),'hex'));
}
export class MinuteBudget {
  private minute = -1;
  private count = 0;
  accept(now: number) {
    const minute = Math.floor(now / 60_000);
    if (minute !== this.minute) { this.minute = minute; this.count = 0; }
    return ++this.count <= PER_MINUTE;
  }
}
export function dayBucket(now: number) {
  const day = Math.floor(now / 86_400_000) * 86_400_000;
  const minute = Math.floor((now - day) / 60_000);
  const hour = Math.floor(minute / 60);
  return { id: new Date(day).toISOString(), expiresAt: new Date(day + RETENTION_MS),
    minutePath: 'minutes.m' + minute, hourPath: 'hours.h' + hour };
}
