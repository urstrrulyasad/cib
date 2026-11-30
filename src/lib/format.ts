import type {
  CorporateFeatureFlag,
  CorporateFeatureKey,
  FxRate,
  RiskLevel,
  SanctionsStatus,
} from './cib-types';

export function isFeatureEnabled(
  flags: CorporateFeatureFlag[] | undefined,
  key: CorporateFeatureKey,
): boolean {
  if (!flags || flags.length === 0) return true;
  const entry = flags.find((f) => f.featureKey === key);
  if (!entry) return true;
  if (!entry.enabled) return false;
  if (entry.parentFeatureKey) {
    const parent = flags.find((f) => f.featureKey === entry.parentFeatureKey);
    if (parent && !parent.enabled) return false;
  }
  return true;
}

export function formatMoney(amount: number, currency = 'USD'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safe);
  } catch {
    return `${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  }
}

export function formatCompactUsd(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(safe);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function toUsd(amount: number, currency: string, fxRates: FxRate[]): number {
  const rate = fxRates.find((r) => r.currency === currency)?.usdPerUnit ?? 1;
  return Math.round(amount * rate * 100) / 100;
}

export function statusClass(status: string): string {
  switch (status) {
    case 'SETTLED':
    case 'APPROVED':
    case 'EXECUTED':
    case 'ISSUED':
    case 'ACTIVE':
    case 'APPLIED':
    case 'VALIDATED':
    case 'CLEAR':
    case 'LOW':
      return 'status-nominal';
    case 'PENDING_APPROVAL':
    case 'SENT_TO_CBA':
    case 'IN_REVIEW':
    case 'MEDIUM':
    case 'WARNING':
    case 'REVIEW':
      return 'status-warning';
    case 'REJECTED':
    case 'FAILED':
    case 'EXPIRED':
    case 'SUSPENDED':
    case 'HIGH':
    case 'CRITICAL':
    case 'HIT':
      return 'status-danger';
    default:
      return 'status-neutral';
  }
}

export function riskLabel(level: RiskLevel, sanctions: SanctionsStatus): string {
  return `${level} · ${sanctions}`;
}
