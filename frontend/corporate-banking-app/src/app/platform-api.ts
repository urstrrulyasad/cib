import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { timeout } from 'rxjs';

export interface PlatformCapabilities {
  product: string;
  phase: number;
  authenticationEnabled: boolean;
  paymentsEnabled: boolean;
  approvalsEnabled: boolean;
  businessAuditEnabled: boolean;
}

/** Public foundation metadata; these flags are never authorization decisions. */
@Injectable({ providedIn: 'root' })
export class PlatformApi {
  private readonly http = inject(HttpClient);

  capabilities() {
    return this.http.get<PlatformCapabilities>('/api/platform/capabilities').pipe(timeout(7000));
  }
}
