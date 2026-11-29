import { RequestIdentityUnavailableError } from './request-identity';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ApiHttpError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly correlationIdHeader: string | null;

  constructor(status: number, body: unknown, correlationIdHeader: string | null) {
    super(`HTTP ${status}`);
    this.name = 'ApiHttpError';
    this.status = status;
    this.body = body;
    this.correlationIdHeader = correlationIdHeader;
  }
}

export class RequestTimeoutError extends Error {
  constructor() {
    super('Request timed out');
    this.name = 'RequestTimeoutError';
  }
}

export async function fetchApiJson<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = 7000,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (url.startsWith('/api/') && !headers.has('X-Correlation-ID')) {
    const { createRequestIdentity } = await import('./request-identity');
    const correlation = createRequestIdentity();
    if (correlation) {
      headers.set('X-Correlation-ID', correlation);
    }
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      headers,
      signal: controller.signal,
    });

    const correlationHeader = response.headers.get('X-Correlation-ID');
    let parsed: unknown = null;
    const text = await response.text();
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      throw new ApiHttpError(response.status, parsed, correlationHeader);
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new RequestTimeoutError();
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Render only safe Problem Details text, never HTML, raw response bodies or exception messages. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof RequestIdentityUnavailableError) {
    return 'No payment was sent. Secure request identity is unavailable; use a supported browser on localhost or HTTPS.';
  }
  if (error instanceof RequestTimeoutError) {
    return `${fallback} The request timed out.`;
  }
  if (!(error instanceof ApiHttpError)) {
    return fallback;
  }

  const body: unknown = error.body;
  const problem: Record<string, unknown> =
    body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const detail = problem['detail'];
  const message =
    ((error.status >= 400 && error.status < 500) || error.status === 503) &&
    typeof detail === 'string' &&
    detail.length <= 300
      ? detail.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || fallback
      : fallback;
  const reference = error.correlationIdHeader ?? problem['correlationId'];
  return typeof reference === 'string' && UUID.test(reference)
    ? `${message} Reference: ${reference}`
    : message;
}
