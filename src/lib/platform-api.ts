import { fetchApiJson } from './api-error';

export interface PlatformCapabilities {
  product: string;
  phase: number;
  authenticationEnabled: boolean;
  paymentsEnabled: boolean;
  approvalsEnabled: boolean;
  businessAuditEnabled: boolean;
}

/** Public foundation metadata; these flags are never authorization decisions. */
export function fetchPlatformCapabilities(): Promise<PlatformCapabilities> {
  return fetchApiJson<PlatformCapabilities>('/api/platform/capabilities');
}
