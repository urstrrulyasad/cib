import crypto from 'node:crypto';
import {
  accounts,
  approvalRequests,
  corporates,
  FX_RATES,
  members,
  payments,
  toUsdEquivalent,
  virtualAccounts,
} from './store.ts';
import type { CorporateMember } from './types.ts';

/**
 * REQ-P1-004: Fixed Origin Allowlisting.
 * Upstream service origins are frozen at startup from env defaults; caller-supplied URLs are prohibited.
 */
export const UPSTREAM_ALLOWLIST = Object.freeze({
  accounts: process.env.CIB_ACCOUNTS_BASE_URL?.trim() || 'http://127.0.0.1:8085',
  approvals: process.env.CIB_APPROVALS_BASE_URL?.trim() || 'http://127.0.0.1:8084',
  payments: process.env.CIB_PAYMENTS_BASE_URL?.trim() || 'http://127.0.0.1:8086',
  liquidity: process.env.CIB_LIQUIDITY_BASE_URL?.trim() || 'http://127.0.0.1:8087',
  ai: process.env.CIB_AI_BASE_URL?.trim() || 'http://127.0.0.1:8089',
});

export function isAllowlistedUpstreamKey(service: string): service is keyof typeof UPSTREAM_ALLOWLIST {
  return Object.prototype.hasOwnProperty.call(UPSTREAM_ALLOWLIST, service);
}

/**
 * REQ-P1-003: Opaque Session / Token Relay.
 * Signing key comes from env or ephemeral CSPRNG secret (never committed/hardcoded).
 */
const SESSION_SECRET: Buffer = process.env.SESSION_SECRET?.trim()
  ? Buffer.from(process.env.SESSION_SECRET.trim(), 'utf8')
  : crypto.randomBytes(32);

const SESSION_TTL_MS = 60 * 60 * 1000;

export interface OpaqueBffSession {
  sessionId: string;
  method: 'demo' | 'oidc';
  authTimeMs: number;
  corporateId: string;
  actorId: string;
  role: CorporateMember['role'];
  issuedAt: string;
  expiresAt: string;
  expiresAtMs: number;
}

const sessionStore = new Map<string, OpaqueBffSession>();

function signSessionId(sessionId: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(sessionId).digest('base64url');
}

export function issueBffSession(
  corporateId: string,
  actorId: string,
  method: 'demo' | 'oidc' = 'demo',
  tokenExpiresAtMs = Infinity,
  authTimeMs = Date.now(),
): {
  sessionToken: string;
  corporateId: string;
  actorId: string;
  role: CorporateMember['role'];
  expiresAt: string;
} | null {
  const corporate = corporates.find((c) => c.id === corporateId && c.status === 'ACTIVE');
  if (!corporate) return null;

  const actor = members.find(
    (m) => m.id === actorId && m.corporateId === corporate.id && m.status === 'ACTIVE',
  );
  if (!actor) return null;

  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAtMs = Math.min(now + (method === 'oidc' ? 15 * 60 * 1000 : SESSION_TTL_MS), tokenExpiresAtMs);
  if (expiresAtMs <= now) return null;
  for (const [id, session] of sessionStore) if (session.expiresAtMs <= now) sessionStore.delete(id);
  if (sessionStore.size >= 2000) return null;
  const expiresAt = new Date(expiresAtMs).toISOString();

  sessionStore.set(sessionId, {
    sessionId,
    method,
    authTimeMs,
    corporateId: corporate.id,
    actorId: actor.id,
    role: actor.role,
    issuedAt: new Date(now).toISOString(),
    expiresAt,
    expiresAtMs,
  });

  if (sessionStore.size > 2000) {
    for (const [id, entry] of sessionStore.entries()) {
      if (entry.expiresAtMs <= now) sessionStore.delete(id);
    }
  }

  return {
    sessionToken: `${sessionId}.${signSessionId(sessionId)}`,
    corporateId: corporate.id,
    actorId: actor.id,
    role: actor.role,
    expiresAt,
  };
}

export function verifyBffSession(rawToken: string, method: 'demo' | 'oidc' = 'demo'): OpaqueBffSession | null {
  if (rawToken.length > 128) return null;
  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0) return null;
  const sessionId = rawToken.slice(0, dotIdx);
  const sig = rawToken.slice(dotIdx + 1);
  const expectedSig = signSessionId(sessionId);

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  const session = sessionStore.get(sessionId);
  if (!session || session.method !== method) return null;
  if (Date.now() > session.expiresAtMs) {
    sessionStore.delete(sessionId);
    return null;
  }
  return session;
}

export function revokeBffSession(rawToken: string): void {
  const session = verifyBffSession(rawToken, 'demo') ?? verifyBffSession(rawToken, 'oidc');
  if (session) sessionStore.delete(session.sessionId);
}

export function revokeBffSessionsForActor(actorId: string): number {
  let count = 0;
  for (const [id, session] of sessionStore.entries()) {
    if (session.actorId === actorId) {
      sessionStore.delete(id);
      count++;
    }
  }
  return count;
}

export function revokeBffSessionsForCorporate(corporateId: string): number {
  let count = 0;
  for (const [id, session] of sessionStore.entries()) {
    if (session.corporateId === corporateId) {
      sessionStore.delete(id);
      count++;
    }
  }
  return count;
}

/**
 * REQ-P1-002: Parallel Fan-Out BFF Aggregation with bounded per-call timeout guard.
 */
async function withBoundedTimeout<T>(task: () => Promise<T>, timeoutMs = 1500): Promise<T> {
  return Promise.race([
    task(),
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error('Upstream fan-out timeout')), timeoutMs);
    }),
  ]);
}

export async function aggregateTreasuryOverview(corporateId: string) {
  const startedAt = process.hrtime.bigint();

  const [accountsSummary, pendingApprovals, recentPayments, fxSpot] = await Promise.all([
    withBoundedTimeout(async () => {
      const corpAccounts = accounts.filter((a) => a.corporateId === corporateId);
      const totalCashUsd = corpAccounts.reduce(
        (sum, acc) => sum + toUsdEquivalent(acc.ledgerBalance, acc.currency),
        0,
      );
      const totalAvailableUsd = corpAccounts.reduce(
        (sum, acc) => sum + toUsdEquivalent(acc.availableBalance, acc.currency),
        0,
      );
      return {
        accounts: corpAccounts,
        activeVamCount: virtualAccounts.filter(
          (v) => v.corporateId === corporateId && v.status === 'ACTIVE',
        ).length,
        totalCashUsd: Math.round(totalCashUsd * 100) / 100,
        totalAvailableUsd: Math.round(totalAvailableUsd * 100) / 100,
      };
    }),
    withBoundedTimeout(async () =>
      approvalRequests.filter((r) => r.corporateId === corporateId && r.status === 'IN_REVIEW'),
    ),
    withBoundedTimeout(async () =>
      payments.filter((p) => p.corporateId === corporateId).slice(0, 10),
    ),
    withBoundedTimeout(async () => FX_RATES),
  ]);

  const fanOutDurationMs =
    Math.round((Number(process.hrtime.bigint() - startedAt) / 1_000_000) * 100) / 100;

  return {
    corporateId,
    accountsSummary,
    pendingApprovals,
    recentPayments,
    fxRates: fxSpot,
    upstreamServices: ['accounts', 'approvals', 'payments', 'liquidity'],
    fanOutDurationMs,
  };
}
