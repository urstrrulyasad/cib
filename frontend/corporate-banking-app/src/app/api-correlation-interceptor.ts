import { HttpInterceptorFn } from '@angular/common/http';
import { createRequestIdentity } from './request-identity';

/** Diagnostic metadata only. Never attach credentials or identity claims to a request. */
export const apiCorrelationInterceptor: HttpInterceptorFn = (request, next) => {
  if (!request.url.startsWith('/api/') || request.headers.has('X-Correlation-ID')) {
    return next(request);
  }
  // The server generates an ID if browser cryptographic randomness is unavailable.
  const correlation = createRequestIdentity();
  return next(
    correlation ? request.clone({ setHeaders: { 'X-Correlation-ID': correlation } }) : request,
  );
};
