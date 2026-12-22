import { RequestHandler } from 'express';
import type { VerifyClientCallbackAsync } from 'ws';

type OriginEnv = NodeJS.ProcessEnv;
const STOREFRONT = 'https://veloura-next-bay.vercel.app';
// Scope generated deployment/branch URLs to this project's owner-controlled
// Vercel namespace; never accept arbitrary vercel.app applications.
const STOREFRONT_DEPLOYMENT_HOST = /^veloura-next-(?:[a-z0-9]{9}|git-[a-z0-9-]{1,100})-makhmudsds-projects\.vercel\.app$/;
const MAX_GRAPHQL_URL_BYTES = 32 * 1024;
const MAX_GRAPHQL_JSON_BYTES = 128 * 1024;
const MAX_GRAPHQL_MULTIPART_BYTES = 155 * 1024 * 1024;

function canonicalOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function createOriginPolicy(env: OriginEnv) {
  const configured = env.CORS_ORIGINS ?? (env.NODE_ENV === 'production' ? '' : 'http://localhost:3000');
  const allowed = new Set(configured.split(',').map(item => canonicalOrigin(item.trim())).filter(Boolean));
  return (origin: unknown): boolean => {
    // Server-to-server calls, health checks and native clients provide no Origin.
    if (origin === undefined) return true;
    if (typeof origin !== 'string' || canonicalOrigin(origin) !== origin) return false;
    if (allowed.has(origin)) return true;
    if (!allowed.has(STOREFRONT)) return false;
    const url = new URL(origin);
    return url.protocol === 'https:' && !url.port && STOREFRONT_DEPLOYMENT_HOST.test(url.hostname);
  };
}

function deny(res: Parameters<RequestHandler>[1], status: number, code: string, message: string) {
  res.status(status).json({ errors: [{ message, code, extensions: { code } }] });
}

// CORS headers alone do not stop an untrusted website's simple POST from
// reaching a resolver. Enforce the browser origin before GraphQL upload/body
// parsing, retaining bearer-only and nonbrowser support. Mount on Express's
// same /graphql prefix as the upload handler so route case/path matching agrees.
export function graphqlRequestGate(allowsOrigin: (origin: unknown) => boolean): RequestHandler {
  return (req, res, next) => {
    if (!allowsOrigin(req.headers.origin)) return deny(res, 403, 'FORBIDDEN', 'Origin is not allowed');
    if (Buffer.byteLength(req.originalUrl ?? req.url) > MAX_GRAPHQL_URL_BYTES) {
      return deny(res, 414, 'BAD_REQUEST', 'Request URL is too long');
    }
    const multipart = typeof req.headers['content-type'] === 'string'
      && /^multipart\/form-data(?:;|$)/i.test(req.headers['content-type']);
    const length = Number(req.headers['content-length']);
    if (Number.isFinite(length) && length > (multipart ? MAX_GRAPHQL_MULTIPART_BYTES : MAX_GRAPHQL_JSON_BYTES)) {
      return deny(res, 413, 'BAD_REQUEST', 'Request body is too large');
    }
    return next();
  };
}

// ws ignores HTTP CORS headers; require the same trusted Origin for browser
// upgrades before the first-frame JWT exchange.
export const verifyWebSocketOrigin: VerifyClientCallbackAsync = (info, done) => {
  const allowed = createOriginPolicy(process.env)(info.req.headers.origin);
  done(allowed, allowed ? undefined : 403, allowed ? undefined : 'Origin is not allowed');
};
