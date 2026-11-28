import { HttpErrorResponse } from '@angular/common/http';
import { TimeoutError } from 'rxjs';
import { RequestIdentityUnavailableError } from './request-identity';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Render only safe Problem Details text, never HTML, raw response bodies or exception messages. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof RequestIdentityUnavailableError) {
    return 'No payment was sent. Secure request identity is unavailable; use a supported browser on localhost or HTTPS.';
  }
  if (error instanceof TimeoutError) return `${fallback} The request timed out.`;
  if (!(error instanceof HttpErrorResponse)) return fallback;

  const body: unknown = error.error;
  const problem: Record<string, unknown> =
    body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const detail = problem['detail'];
  const message =
    error.status >= 400 && error.status < 500 && typeof detail === 'string' && detail.length <= 300
      ? detail.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || fallback
      : fallback;
  const reference = error.headers.get('X-Correlation-ID') ?? problem['correlationId'];
  return typeof reference === 'string' && UUID.test(reference)
    ? `${message} Reference: ${reference}`
    : message;
}
