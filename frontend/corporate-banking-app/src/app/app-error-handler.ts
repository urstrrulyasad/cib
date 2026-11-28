import { ErrorHandler, Injectable } from '@angular/core';

/** Browser diagnostics only; never serialize an Error, HTTP body, user input or credentials. */
export function logApplicationFailure(event: 'bootstrap_failed' | 'unhandled_error'): void {
  console.error('[CIB]', { level: 'error', event, timestamp: new Date().toISOString() });
}

@Injectable()
export class AppErrorHandler implements ErrorHandler {
  handleError(_error: unknown): void {
    logApplicationFailure('unhandled_error');
  }
}
