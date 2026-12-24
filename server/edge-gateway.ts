import crypto from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_SEGMENT_REGEX = /\/(apr|pay|swp|trd|vam|acc|pol|aud)-[a-zA-Z0-9_-]+/g;
const UUID_SEGMENT_REGEX = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export const GATEWAY_PAYLOAD_CAPS = {
  STANDARD_COMMAND_BYTES: 4096,
  BULK_OR_COPILOT_BYTES: 65_536,
  AI_INVOICE_MULTIPART_BYTES: 5 * 1024 * 1024,
} as const;

const STANDARD_LIMIT_PER_MIN = 180;
const AI_LIMIT_PER_MIN = 40;
const rateBuckets = new Map<string, { minuteEpoch: number; count: number }>();

const STATUS_TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export function sendProblemDetails(
  res: Response,
  status: number,
  detail: string,
  correlationId: string,
): void {
  if (res.headersSent) return;
  res
    .status(status)
    .set('Content-Type', 'application/problem+json')
    .json({
      type: 'about:blank',
      title: STATUS_TITLES[status] ?? 'Error',
      status,
      detail,
      correlationId,
    });
}

function resolveSingleCorrelationId(req: Request): string {
  const raw = req.headers['x-correlation-id'];
  if (typeof raw === 'string' && UUID_REGEX.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

function sanitizeRouteTemplate(rawPath: string): string {
  const pathOnly = rawPath.split('?')[0] ?? '/';
  return pathOnly
    .replace(UUID_SEGMENT_REGEX, '/{id}')
    .replace(ID_SEGMENT_REGEX, '/{id}')
    .replace(/\/specs\/[^/]+$/, '/specs/{slug}');
}

export function resolvePayloadLimitForPath(path: string): number {
  if (path.startsWith('/cib/v1/ai/parse-payment') || ['/pilot/v1/reconcile','/pilot/v1/cash-plan','/pilot/v1/erp-preview'].includes(path)) {
    return GATEWAY_PAYLOAD_CAPS.BULK_OR_COPILOT_BYTES;
  }
  if (
    path.startsWith('/cib/v1/ai/') ||
    path.includes('/bulk') ||
    path.includes('/payroll')
  ) {
    return GATEWAY_PAYLOAD_CAPS.BULK_OR_COPILOT_BYTES;
  }
  return GATEWAY_PAYLOAD_CAPS.STANDARD_COMMAND_BYTES;
}

/**
 * REQ-P1-001, REQ-P1-007, REQ-P1-009, REQ-P1-010:
 * Single-edge ingress filter enforcing UUID correlation IDs, security headers,
 * internal trust header stripping, rate limiting, and zero-PII JSON logging.
 */
export function edgeGatewayIngress(req: Request, res: Response, next: NextFunction): void {
  const startedAt = process.hrtime.bigint();
  const correlationId = resolveSingleCorrelationId(req);
  res.locals.correlationId = correlationId;

  // Strip spoofable internal trust or upstream override headers at the edge
  delete req.headers['x-internal-subject'];
  delete req.headers['x-internal-roles'];
  delete req.headers['x-upstream-override'];

  // REQ-P1-007 + REQ-P1-009 Security headers on API responses
  res.setHeader('X-Correlation-ID', correlationId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");

  // REQ-P1-010 Zero-PII structured diagnostic log on response finish
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const entry = {
      event: 'http_request',
      method: req.method,
      routeTemplate: sanitizeRouteTemplate(req.originalUrl || req.path),
      status: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      correlationId,
    };
    console.info(JSON.stringify(entry));
  });

  // REQ-P1-001 Edge sliding-window rate limiter
  const isAi = req.path.startsWith('/cib/v1/ai/');
  const limit = isAi ? AI_LIMIT_PER_MIN : STANDARD_LIMIT_PER_MIN;
  const clientIp = req.ip || 'unknown';
  const bucketKey = `${clientIp}:${isAi ? 'ai' : 'std'}`;
  const currentMinute = Math.floor(Date.now() / 60_000);
  const existing = rateBuckets.get(bucketKey);

  if (!existing || existing.minuteEpoch !== currentMinute) {
    rateBuckets.set(bucketKey, { minuteEpoch: currentMinute, count: 1 });
  } else {
    existing.count += 1;
    if (existing.count > limit) {
      res.setHeader('Retry-After', '60');
      sendProblemDetails(
        res,
        429,
        'Edge gateway rate limit exceeded; retry after cooldown',
        correlationId,
      );
      return;
    }
  }

  // Periodically prune stale buckets
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.minuteEpoch !== currentMinute) rateBuckets.delete(k);
    }
  }

  next();
}

/**
 * REQ-P1-006: Route-tiered JSON body parser enforcing pre-parse byte caps
 * (4096 bytes standard, 65536 bytes AI/bulk, 5 MB multipart invoice parser).
 */
export function tieredBoundedJsonParser(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  const maxBytes = resolvePayloadLimitForPath(req.path);
  const contentLengthRaw = req.headers['content-length'];
  const contentLength = typeof contentLengthRaw === 'string' ? Number(contentLengthRaw) : NaN;
  const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();

  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    sendProblemDetails(
      res,
      413,
      `Request payload exceeds route byte limit (${maxBytes} bytes)`,
      correlationId,
    );
    return;
  }

  express.json({ limit: maxBytes })(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
      sendProblemDetails(
        res,
        413,
        `Request payload exceeds route byte limit (${maxBytes} bytes)`,
        correlationId,
      );
      return;
    }
    if (err instanceof SyntaxError) {
      sendProblemDetails(res, 400, 'Malformed JSON request body', correlationId);
      return;
    }
    next(err);
  });
}
