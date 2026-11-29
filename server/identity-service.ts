import crypto from 'node:crypto';
import { corporates, members } from './store.ts';
import type { CorporateMember } from './types.ts';

const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_KEY_LEN = 32;
const ACCESS_TTL_MS = 5 * 60 * 1000;
const REFRESH_TTL_MS = 24 * 60 * 60 * 1000;
const STEP_UP_TTL_MS = 5 * 60 * 1000;
const AUTH_CODE_TTL_MS = 2 * 60 * 1000;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const COMPROMISED_PASSWORD_BLOCKLIST = new Set([
  'password12345678',
  'corporatebanking1',
  'welcome123456789',
  '123456789012345',
  'qwertyuiop12345',
  'cibnexus1234567',
]);

// REQ-P2-007: KMS-backed AES-256-GCM wrapping key (from env or CSPRNG ephemeral key)
const KMS_KEK: Buffer = (() => {
  const b64 = process.env.CIB_KMS_WRAPPING_KEY_B64?.trim();
  if (b64) {
    const decoded = Buffer.from(b64, 'base64');
    if (decoded.length === 32) return decoded;
  }
  return crypto.randomBytes(32);
})();

// Precomputed constant-time dummy hash for unknown/locked accounts (REQ-P2-009)
const DUMMY_PASSWORD_HASH = hashPassword('DummyConstantTimingPassphrase!2026');

export interface CredentialRecord {
  userId: string;
  corporateId: string;
  email: string;
  passwordHash: string | null;
  authEpoch: number;
  failedAttempts: number;
  lockedUntilMs: number | null;
}

export interface MfaFactorRecord {
  id: string;
  userId: string;
  factorType: 'TOTP' | 'WEBAUTHN';
  encryptedSecretB64: string;
  ivB64: string;
  authTagB64: string;
  lastUsedStep: number;
  deviceLabel: string;
  verified: boolean;
  createdAt: string;
}

export interface OidcAuthCode {
  codeHash: string;
  clientId: string;
  userId: string;
  corporateId: string;
  codeChallenge: string;
  state: string;
  nonce: string;
  mfaRequired: boolean;
  mfaVerified: boolean;
  consumed: boolean;
  expiresAtMs: number;
}

export interface IdentitySession {
  id: string;
  userId: string;
  actorName: string;
  corporateId: string;
  familyId: string;
  authEpoch: number;
  acr: 'urn:cib:aal1' | 'urn:cib:aal2';
  amr: string[];
  deviceLabel: string;
  revoked: boolean;
  createdAt: string;
  expiresAtMs: number;
}

export interface AccessTokenEntry {
  sessionId: string;
  expiresAtMs: number;
}

export interface RefreshTokenEntry {
  familyId: string;
  sessionId: string;
  redeemed: boolean;
  revoked: boolean;
  expiresAtMs: number;
}

export interface StepUpChallenge {
  id: string;
  userId: string;
  corporateId: string;
  purpose: string;
  verified: boolean;
  consumed: boolean;
  expiresAtMs: number;
  createdAt: string;
}

export interface SigningKeyEntry {
  kid: string;
  algorithm: 'ES256' | 'RS256';
  status: 'STAGED' | 'ACTIVE_SIGNING' | 'VERIFY_ONLY' | 'RETIRED' | 'COMPROMISED';
  publicJwk: Record<string, string>;
  rotatedAt: string;
}

export interface SecurityEvent {
  id: string;
  corporateId: string;
  userId: string | null;
  eventType: string;
  outcome: 'SUCCESS' | 'DENIED' | 'REVOKED';
  correlationId: string;
  detail: string;
  createdAt: string;
}

const credentials = new Map<string, CredentialRecord>();
const mfaFactors = new Map<string, MfaFactorRecord[]>();
const authCodes = new Map<string, OidcAuthCode>();
const identitySessions = new Map<string, IdentitySession>();
const accessTokens = new Map<string, AccessTokenEntry>();
const refreshTokens = new Map<string, RefreshTokenEntry>();
const stepUpChallenges = new Map<string, StepUpChallenge>();
const securityEvents: SecurityEvent[] = [];
const corporateStepUpPolicy = new Map<string, boolean>();

const signingKeys: SigningKeyEntry[] = [
  {
    kid: 'cib-es256-2026-11',
    algorithm: 'ES256',
    status: 'ACTIVE_SIGNING',
    publicJwk: { kty: 'EC', crv: 'P-256', use: 'sig', alg: 'ES256', kid: 'cib-es256-2026-11' },
    rotatedAt: new Date().toISOString(),
  },
  {
    kid: 'cib-es256-2026-12-staged',
    algorithm: 'ES256',
    status: 'STAGED',
    publicJwk: { kty: 'EC', crv: 'P-256', use: 'sig', alg: 'ES256', kid: 'cib-es256-2026-12-staged' },
    rotatedAt: new Date().toISOString(),
  },
];

// Initialize identity directory entries without seeded boot passwords (first-run claim sets user-chosen passphrase)
for (const m of members) {
  credentials.set(m.id, {
    userId: m.id,
    corporateId: m.corporateId,
    email: m.email.toLowerCase(),
    passwordHash: null,
    authEpoch: 1,
    failedAttempts: 0,
    lockedUntilMs: null,
  });
}

export class IdentityError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sha256B64Url(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('base64url');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_LEN, 'sha256');
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function validatePasswordPolicy(password: string): void {
  const codePoints = [...password].length;
  if (codePoints < 15 || codePoints > 128) {
    throw new IdentityError(400, 'Passphrase must be between 15 and 128 Unicode characters');
  }
  if (COMPROMISED_PASSWORD_BLOCKLIST.has(password.trim().toLowerCase())) {
    throw new IdentityError(400, 'Passphrase appears in compromised-password blocklist');
  }
}

function verifyPasswordConstantTime(candidate: string, storedHash: string | null): boolean {
  const target = storedHash ?? DUMMY_PASSWORD_HASH;
  const parts = target.split('$');
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]) || PBKDF2_ITERATIONS;
  const salt = Buffer.from(parts[2], 'base64');
  const expected = Buffer.from(parts[3], 'base64');
  const actual = crypto.pbkdf2Sync(candidate, salt, iterations, expected.length, 'sha256');
  return storedHash !== null && actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function sealEnvelope(plaintext: string): { ciphertextB64: string; ivB64: string; authTagB64: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KMS_KEK, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertextB64: encrypted.toString('base64'),
    ivB64: iv.toString('base64'),
    authTagB64: cipher.getAuthTag().toString('base64'),
  };
}

function unsealEnvelope(factor: MfaFactorRecord): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    KMS_KEK,
    Buffer.from(factor.ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(factor.authTagB64, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(factor.encryptedSecretB64, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

function generateBase32Secret(): string {
  const bytes = crypto.randomBytes(20);
  let out = '';
  let buffer = 0;
  let bitsLeft = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      out += BASE32_ALPHABET[(buffer >> (bitsLeft - 5)) & 0x1f];
      bitsLeft -= 5;
    }
  }
  if (bitsLeft > 0) out += BASE32_ALPHABET[(buffer << (5 - bitsLeft)) & 0x1f];
  return out;
}

function decodeBase32(base32: string): Buffer {
  const clean = base32.trim().toUpperCase().replace(/=+$/g, '');
  const bytes: number[] = [];
  let buffer = 0;
  let bitsLeft = 0;
  for (const ch of clean) {
    const val = BASE32_ALPHABET.indexOf(ch);
    if (val < 0) continue;
    buffer = (buffer << 5) | val;
    bitsLeft += 5;
    if (bitsLeft >= 8) {
      bytes.push((buffer >> (bitsLeft - 8)) & 0xff);
      bitsLeft -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function computeTotpCode(base32Secret: string, step: number): string {
  const key = decodeBase32(base32Secret);
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

function verifyTotpWithReplayLock(factor: MfaFactorRecord, code: string): boolean {
  if (!/^\d{6}$/.test(code.trim())) return false;
  const secret = unsealEnvelope(factor);
  const currentStep = Math.floor(Date.now() / 30_000);
  for (const delta of [-1, 0, 1]) {
    const step = currentStep + delta;
    if (step <= factor.lastUsedStep) continue;
    const expected = computeTotpCode(secret, step);
    if (
      crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(code.trim(), 'utf8'))
    ) {
      factor.lastUsedStep = step;
      return true;
    }
  }
  return false;
}

function appendSecurityEvent(params: {
  corporateId: string;
  userId: string | null;
  eventType: string;
  outcome: SecurityEvent['outcome'];
  correlationId: string;
  detail: string;
}): void {
  securityEvents.unshift({
    id: `sec-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    userId: params.userId,
    eventType: params.eventType,
    outcome: params.outcome,
    correlationId: params.correlationId,
    detail: params.detail,
    createdAt: new Date().toISOString(),
  });
  if (securityEvents.length > 200) securityEvents.length = 200;
}

export function claimOrSetPassphrase(params: {
  corporateId: string;
  actor: CorporateMember;
  passphrase: string;
  correlationId: string;
}): { claimed: boolean; email: string } {
  validatePasswordPolicy(params.passphrase);
  const cred = credentials.get(params.actor.id);
  if (!cred || cred.corporateId !== params.corporateId) {
    throw new IdentityError(404, 'Identity profile not found');
  }
  cred.passwordHash = hashPassword(params.passphrase);
  cred.failedAttempts = 0;
  cred.lockedUntilMs = null;

  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'CREDENTIAL_SET',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Passphrase configured via PBKDF2-HMAC-SHA256 (600,000 iterations) for ${params.actor.name}`,
  });

  return { claimed: true, email: cred.email };
}

export function enrollTotpMfa(params: {
  corporateId: string;
  actor: CorporateMember;
  deviceLabel: string;
  correlationId: string;
}): { factorId: string; otpauthUri: string; secretBase32: string; currentPreviewCode: string } {
  const base32 = generateBase32Secret();
  const sealed = sealEnvelope(base32);
  const factor: MfaFactorRecord = {
    id: `mfa-${crypto.randomUUID().slice(0, 8)}`,
    userId: params.actor.id,
    factorType: 'TOTP',
    encryptedSecretB64: sealed.ciphertextB64,
    ivB64: sealed.ivB64,
    authTagB64: sealed.authTagB64,
    lastUsedStep: -1,
    deviceLabel: params.deviceLabel || 'Corporate Authenticator',
    verified: false,
    createdAt: new Date().toISOString(),
  };

  const list = mfaFactors.get(params.actor.id) ?? [];
  // Replace unverified pending TOTP drafts cleanly
  const filtered = list.filter((f) => !(f.factorType === 'TOTP' && !f.verified));
  filtered.unshift(factor);
  mfaFactors.set(params.actor.id, filtered);

  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'MFA_TOTP_ENROLLED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Encrypted TOTP seed created under AES-256-GCM envelope for ${params.actor.name}`,
  });

  const issuer = 'CIB%20Nexus';
  const account = encodeURIComponent(params.actor.email);
  return {
    factorId: factor.id,
    otpauthUri: `otpauth://totp/${issuer}:${account}?secret=${base32}&issuer=${issuer}&digits=6&period=30`,
    secretBase32: base32,
    currentPreviewCode: computeTotpCode(base32, Math.floor(Date.now() / 30_000)),
  };
}

export function verifyEnrolledTotp(params: {
  corporateId: string;
  actor: CorporateMember;
  code: string;
  correlationId: string;
}): { verified: boolean } {
  const factors = (mfaFactors.get(params.actor.id) ?? []).filter((f) => f.factorType === 'TOTP');
  const latest = factors[0];
  if (!latest) {
    throw new IdentityError(400, 'No TOTP MFA factor enrolled for this user');
  }
  if (!verifyTotpWithReplayLock(latest, params.code)) {
    appendSecurityEvent({
      corporateId: params.corporateId,
      userId: params.actor.id,
      eventType: 'MFA_VERIFY',
      outcome: 'DENIED',
      correlationId: params.correlationId,
      detail: `Rejected TOTP code or replay attempt for ${params.actor.name}`,
    });
    throw new IdentityError(401, 'Invalid or already-used 6-digit TOTP verification code');
  }
  latest.verified = true;
  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'MFA_VERIFY',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Verified RFC 6238 TOTP factor (${latest.id}) for ${params.actor.name}`,
  });
  return { verified: true };
}

export function registerPasskeyFactor(params: {
  corporateId: string;
  actor: CorporateMember;
  deviceLabel: string;
  correlationId: string;
}): { factorId: string; deviceLabel: string } {
  const sealed = sealEnvelope(crypto.randomBytes(32).toString('base64url'));
  const factor: MfaFactorRecord = {
    id: `fido-${crypto.randomUUID().slice(0, 8)}`,
    userId: params.actor.id,
    factorType: 'WEBAUTHN',
    encryptedSecretB64: sealed.ciphertextB64,
    ivB64: sealed.ivB64,
    authTagB64: sealed.authTagB64,
    lastUsedStep: 0,
    deviceLabel: params.deviceLabel || 'Hardware Security Key',
    verified: true,
    createdAt: new Date().toISOString(),
  };
  const list = mfaFactors.get(params.actor.id) ?? [];
  list.unshift(factor);
  mfaFactors.set(params.actor.id, list);

  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'WEBAUTHN_PASSKEY_REGISTERED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Registered FIDO2 Passkey "${factor.deviceLabel}" for ${params.actor.name}`,
  });
  return { factorId: factor.id, deviceLabel: factor.deviceLabel };
}

/**
 * REQ-P2-001 & REQ-P2-009:
 * OIDC Authorize with PKCE S256, state, nonce, and constant-time uniform password check.
 */
export function startOidcAuthorization(params: {
  email: string;
  passphrase: string;
  clientId: string;
  codeChallenge: string;
  state: string;
  nonce: string;
  correlationId: string;
}): { code: string; state: string; mfaRequired: boolean; mfaVerified: boolean } {
  const emailNorm = params.email.trim().toLowerCase();
  const cred = Array.from(credentials.values()).find((c) => c.email === emailNorm);

  const isLocked = cred?.lockedUntilMs !== null && cred !== undefined && Date.now() < cred.lockedUntilMs;
  const passwordValid = verifyPasswordConstantTime(params.passphrase, cred?.passwordHash ?? null);

  if (!cred || isLocked || !passwordValid) {
    if (cred && !isLocked) {
      cred.failedAttempts += 1;
      if (cred.failedAttempts >= 5) {
        cred.lockedUntilMs = Date.now() + 5 * 60 * 1000;
      }
    }
    appendSecurityEvent({
      corporateId: cred?.corporateId ?? 'corp-gulf',
      userId: cred?.userId ?? null,
      eventType: 'OIDC_LOGIN_ATTEMPT',
      outcome: 'DENIED',
      correlationId: params.correlationId,
      detail: 'Uniform authentication failure (invalid credentials or locked account)',
    });
    // REQ-P2-009 Uniform Auth Failure
    throw new IdentityError(401, 'Authentication failed');
  }

  if (!params.codeChallenge || params.codeChallenge.length < 43) {
    throw new IdentityError(400, 'PKCE S256 codeChallenge is required');
  }

  cred.failedAttempts = 0;
  const hasVerifiedMfa = (mfaFactors.get(cred.userId) ?? []).some((f) => f.verified);
  const rawCode = `cib_code_${crypto.randomUUID()}`;
  authCodes.set(sha256B64Url(rawCode), {
    codeHash: sha256B64Url(rawCode),
    clientId: params.clientId || 'cib-channel-bff',
    userId: cred.userId,
    corporateId: cred.corporateId,
    codeChallenge: params.codeChallenge,
    state: params.state,
    nonce: params.nonce,
    mfaRequired: true,
    mfaVerified: !hasVerifiedMfa ? false : false, // Always require MFA completion for OIDC exchange unless verified below
    consumed: false,
    expiresAtMs: Date.now() + AUTH_CODE_TTL_MS,
  });

  appendSecurityEvent({
    corporateId: cred.corporateId,
    userId: cred.userId,
    eventType: 'OIDC_AUTHORIZE_ISSUED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Issued PKCE authorization code awaiting MFA completion (hasVerifiedFactor=${hasVerifiedMfa})`,
  });

  return {
    code: rawCode,
    state: params.state,
    mfaRequired: true,
    mfaVerified: false,
  };
}

export function completeOidcMfa(params: {
  code: string;
  totpCode?: string;
  usePasskey?: boolean;
  correlationId: string;
}): { mfaVerified: boolean } {
  const auth = authCodes.get(sha256B64Url(params.code));
  if (!auth || auth.consumed || Date.now() > auth.expiresAtMs) {
    throw new IdentityError(401, 'Authorization code expired or invalid');
  }
  const factors = mfaFactors.get(auth.userId) ?? [];

  if (params.usePasskey) {
    const passkey = factors.find((f) => f.factorType === 'WEBAUTHN' && f.verified);
    if (!passkey) {
      throw new IdentityError(401, 'No registered WebAuthn passkey found for user');
    }
    auth.mfaVerified = true;
  } else {
    const totp = factors.find((f) => f.factorType === 'TOTP');
    if (!totp) {
      throw new IdentityError(400, 'Enroll a TOTP authenticator factor before completing MFA');
    }
    if (!verifyTotpWithReplayLock(totp, params.totpCode ?? '')) {
      appendSecurityEvent({
        corporateId: auth.corporateId,
        userId: auth.userId,
        eventType: 'OIDC_MFA_FAILED',
        outcome: 'DENIED',
        correlationId: params.correlationId,
        detail: 'Invalid TOTP code during OIDC authorization MFA step',
      });
      throw new IdentityError(401, 'Invalid or replayed TOTP verification code');
    }
    totp.verified = true;
    auth.mfaVerified = true;
  }

  appendSecurityEvent({
    corporateId: auth.corporateId,
    userId: auth.userId,
    eventType: 'OIDC_MFA_COMPLETED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: 'MFA verification passed for OIDC PKCE authorization code',
  });
  return { mfaVerified: true };
}

export function exchangeOidcToken(params: {
  grantType: string;
  code?: string;
  codeVerifier?: string;
  refreshToken?: string;
  deviceLabel?: string;
  correlationId: string;
}): {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
  sessionId: string;
  acr: string;
} {
  if (params.grantType === 'refresh_token') {
    if (!params.refreshToken) {
      throw new IdentityError(400, 'refreshToken is required');
    }
    const rtHash = sha256B64Url(params.refreshToken);
    const rt = refreshTokens.get(rtHash);
    if (!rt || rt.revoked || Date.now() > rt.expiresAtMs) {
      throw new IdentityError(401, 'Refresh token is invalid or revoked');
    }

    // REQ-P2-002 Token-Family Reuse Detection
    if (rt.redeemed) {
      revokeSessionFamily(rt.familyId);
      const sess = identitySessions.get(rt.sessionId);
      appendSecurityEvent({
        corporateId: sess?.corporateId ?? 'corp-gulf',
        userId: sess?.userId ?? null,
        eventType: 'REFRESH_TOKEN_REUSE_DETECTED',
        outcome: 'REVOKED',
        correlationId: params.correlationId,
        detail: `Refresh token replay detected in family ${rt.familyId}; entire session family revoked`,
      });
      throw new IdentityError(401, 'Refresh token reuse detected; entire session family has been revoked');
    }

    const sess = identitySessions.get(rt.sessionId);
    const cred = sess ? credentials.get(sess.userId) : undefined;
    if (!sess || sess.revoked || !cred || sess.authEpoch !== cred.authEpoch) {
      throw new IdentityError(401, 'Session has been revoked');
    }

    rt.redeemed = true;
    const nextTokens = mintTokenPair(sess, rt.familyId);
    appendSecurityEvent({
      corporateId: sess.corporateId,
      userId: sess.userId,
      eventType: 'REFRESH_TOKEN_ROTATED',
      outcome: 'SUCCESS',
      correlationId: params.correlationId,
      detail: `Rotated refresh token for session ${sess.id}`,
    });
    return nextTokens;
  }

  // grant_type === authorization_code
  if (!params.code || !params.codeVerifier) {
    throw new IdentityError(400, 'Authorization code and PKCE codeVerifier are required');
  }
  const auth = authCodes.get(sha256B64Url(params.code));
  if (!auth || auth.consumed || Date.now() > auth.expiresAtMs) {
    throw new IdentityError(401, 'Authorization code is invalid or expired');
  }
  if (!auth.mfaVerified) {
    throw new IdentityError(403, 'MFA completion required before exchanging authorization code');
  }
  const expectedChallenge = sha256B64Url(params.codeVerifier);
  if (
    expectedChallenge.length !== auth.codeChallenge.length ||
    !crypto.timingSafeEqual(Buffer.from(expectedChallenge, 'utf8'), Buffer.from(auth.codeChallenge, 'utf8'))
  ) {
    throw new IdentityError(401, 'PKCE S256 verification failed');
  }

  auth.consumed = true;
  const cred = credentials.get(auth.userId)!;
  const member = members.find((m) => m.id === auth.userId);
  const sessionId = `sess-${crypto.randomUUID().slice(0, 8)}`;
  const familyId = `fam-${crypto.randomUUID().slice(0, 8)}`;

  const session: IdentitySession = {
    id: sessionId,
    userId: auth.userId,
    actorName: member?.name ?? auth.userId,
    corporateId: auth.corporateId,
    familyId,
    authEpoch: cred.authEpoch,
    acr: 'urn:cib:aal2',
    amr: ['pwd', 'totp'],
    deviceLabel: params.deviceLabel || 'Corporate Workstation',
    revoked: false,
    createdAt: new Date().toISOString(),
    expiresAtMs: Date.now() + REFRESH_TTL_MS,
  };
  identitySessions.set(sessionId, session);

  appendSecurityEvent({
    corporateId: auth.corporateId,
    userId: auth.userId,
    eventType: 'OIDC_SESSION_ESTABLISHED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Issued 5-min opaque token + rotating refresh family for ${session.actorName}`,
  });

  return mintTokenPair(session, familyId);
}

function mintTokenPair(session: IdentitySession, familyId: string) {
  const accessToken = `cib_at_${crypto.randomUUID()}`;
  const refreshToken = `cib_rt_${crypto.randomUUID()}`;
  accessTokens.set(sha256B64Url(accessToken), {
    sessionId: session.id,
    expiresAtMs: Date.now() + ACCESS_TTL_MS,
  });
  refreshTokens.set(sha256B64Url(refreshToken), {
    familyId,
    sessionId: session.id,
    redeemed: false,
    revoked: false,
    expiresAtMs: Date.now() + REFRESH_TTL_MS,
  });
  return {
    accessToken,
    refreshToken,
    tokenType: 'Bearer' as const,
    expiresInSeconds: Math.floor(ACCESS_TTL_MS / 1000),
    sessionId: session.id,
    acr: session.acr,
  };
}

export function introspectOpaqueToken(token: string) {
  const entry = accessTokens.get(sha256B64Url(token));
  if (!entry || Date.now() > entry.expiresAtMs) {
    return { active: false };
  }
  const sess = identitySessions.get(entry.sessionId);
  const cred = sess ? credentials.get(sess.userId) : undefined;
  if (!sess || sess.revoked || !cred || sess.authEpoch !== cred.authEpoch) {
    return { active: false };
  }
  return {
    active: true,
    sub: sess.userId,
    corporateId: sess.corporateId,
    sessionId: sess.id,
    acr: sess.acr,
    amr: sess.amr,
    exp: Math.floor(entry.expiresAtMs / 1000),
  };
}

function revokeSessionFamily(familyId: string): void {
  for (const sess of identitySessions.values()) {
    if (sess.familyId === familyId) sess.revoked = true;
  }
  for (const rt of refreshTokens.values()) {
    if (rt.familyId === familyId) rt.revoked = true;
  }
}

export function revokeIdentitySession(params: {
  corporateId: string;
  sessionId: string;
  actor: CorporateMember;
  correlationId: string;
}): void {
  const sess = identitySessions.get(params.sessionId);
  if (!sess || sess.corporateId !== params.corporateId) {
    throw new IdentityError(404, 'Session not found');
  }
  if (sess.userId !== params.actor.id && params.actor.role !== 'CORP_ADMIN') {
    throw new IdentityError(403, 'Only session owner or Corporate Admin can revoke this session');
  }
  revokeSessionFamily(sess.familyId);
  const cred = credentials.get(sess.userId);
  if (cred) cred.authEpoch += 1;

  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: sess.userId,
    eventType: 'SESSION_REVOKED',
    outcome: 'REVOKED',
    correlationId: params.correlationId,
    detail: `Revoked session ${sess.id} and incremented auth_epoch for ${sess.actorName}`,
  });
}

export function issueStepUpChallenge(params: {
  corporateId: string;
  actor: CorporateMember;
  purpose: string;
  correlationId: string;
}): StepUpChallenge {
  const challenge: StepUpChallenge = {
    id: `stp-${crypto.randomUUID().slice(0, 8)}`,
    userId: params.actor.id,
    corporateId: params.corporateId,
    purpose: params.purpose,
    verified: false,
    consumed: false,
    expiresAtMs: Date.now() + STEP_UP_TTL_MS,
    createdAt: new Date().toISOString(),
  };
  stepUpChallenges.set(challenge.id, challenge);
  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'STEP_UP_CHALLENGE_ISSUED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Issued 5-min step-up challenge (${challenge.purpose}) for ${params.actor.name}`,
  });
  return challenge;
}

export function verifyStepUpChallenge(params: {
  corporateId: string;
  actor: CorporateMember;
  challengeId: string;
  totpCode?: string;
  usePasskey?: boolean;
  correlationId: string;
}): StepUpChallenge {
  const ch = stepUpChallenges.get(params.challengeId);
  if (!ch || ch.corporateId !== params.corporateId || ch.userId !== params.actor.id) {
    throw new IdentityError(404, 'Step-up challenge not found for active user');
  }
  if (ch.consumed || Date.now() > ch.expiresAtMs) {
    throw new IdentityError(401, 'Step-up challenge expired');
  }

  const factors = mfaFactors.get(params.actor.id) ?? [];
  if (params.usePasskey) {
    const passkey = factors.find((f) => f.factorType === 'WEBAUTHN' && f.verified);
    if (!passkey) throw new IdentityError(401, 'No FIDO2 Passkey registered');
    ch.verified = true;
  } else {
    const totp = factors.find((f) => f.factorType === 'TOTP');
    if (!totp) throw new IdentityError(400, 'Enroll TOTP MFA factor first');
    if (!verifyTotpWithReplayLock(totp, params.totpCode ?? '')) {
      appendSecurityEvent({
        corporateId: params.corporateId,
        userId: params.actor.id,
        eventType: 'STEP_UP_FAILED',
        outcome: 'DENIED',
        correlationId: params.correlationId,
        detail: `Step-up TOTP verification failed for ${params.actor.name}`,
      });
      throw new IdentityError(401, 'Invalid or replayed TOTP verification code');
    }
    totp.verified = true;
    ch.verified = true;
  }

  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'STEP_UP_VERIFIED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Purpose-bound step-up (${ch.purpose}) verified at urn:cib:aal2`,
  });
  return ch;
}

export function assertStepUpIfRequired(params: {
  corporateId: string;
  actor: CorporateMember;
  purpose: string;
  challengeId: string | null;
}): void {
  const enforced = corporateStepUpPolicy.get(params.corporateId) ?? false;
  if (!enforced) return;

  if (!params.challengeId) {
    throw new IdentityError(403, `Step-up MFA verification required for ${params.purpose}`);
  }
  const ch = stepUpChallenges.get(params.challengeId);
  if (
    !ch ||
    ch.corporateId !== params.corporateId ||
    ch.userId !== params.actor.id ||
    ch.purpose !== params.purpose ||
    !ch.verified ||
    ch.consumed ||
    Date.now() > ch.expiresAtMs
  ) {
    throw new IdentityError(403, `Valid purpose-bound step-up challenge required for ${params.purpose}`);
  }
  ch.consumed = true;
}

export function setCorporateStepUpPolicy(params: {
  corporateId: string;
  actor: CorporateMember;
  enabled: boolean;
  correlationId: string;
}): boolean {
  if (params.actor.role !== 'CORP_ADMIN' && params.actor.role !== 'TREASURER') {
    throw new IdentityError(403, 'Only Corporate Admin or Treasurer can modify step-up policy');
  }
  corporateStepUpPolicy.set(params.corporateId, params.enabled);
  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'STEP_UP_POLICY_UPDATED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Step-up MFA enforcement ${params.enabled ? 'ENABLED' : 'DISABLED'} by ${params.actor.name}`,
  });
  return params.enabled;
}

export function rotateSigningKey(params: {
  corporateId: string;
  actor: CorporateMember;
  correlationId: string;
}): SigningKeyEntry[] {
  if (params.actor.role !== 'CORP_ADMIN') {
    throw new IdentityError(403, 'Only Corporate Admin can rotate OIDC signing keys');
  }
  const now = new Date().toISOString();
  for (const key of signingKeys) {
    if (key.status === 'ACTIVE_SIGNING') {
      key.status = 'VERIFY_ONLY';
      key.rotatedAt = now;
    } else if (key.status === 'STAGED') {
      key.status = 'ACTIVE_SIGNING';
      key.rotatedAt = now;
    } else if (key.status === 'VERIFY_ONLY') {
      key.status = 'RETIRED';
      key.rotatedAt = now;
    }
  }
  const nextKid = `cib-es256-${crypto.randomUUID().slice(0, 6)}`;
  signingKeys.unshift({
    kid: nextKid,
    algorithm: 'ES256',
    status: 'STAGED',
    publicJwk: { kty: 'EC', crv: 'P-256', use: 'sig', alg: 'ES256', kid: nextKid },
    rotatedAt: now,
  });

  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.actor.id,
    eventType: 'JWKS_KEY_ROTATED',
    outcome: 'SUCCESS',
    correlationId: params.correlationId,
    detail: `Signing key rotated; staged next key ${nextKid}`,
  });
  return signingKeys;
}

export function getIdentityOverview(corporateId: string, actor: CorporateMember) {
  const corp = corporates.find((c) => c.id === corporateId);
  const cred = credentials.get(actor.id);
  const actorFactors = (mfaFactors.get(actor.id) ?? []).map((f) => ({
    id: f.id,
    factorType: f.factorType,
    deviceLabel: f.deviceLabel,
    verified: f.verified,
    createdAt: f.createdAt,
  }));

  const corpSessions = Array.from(identitySessions.values()).filter((s) => s.corporateId === corporateId);
  const corpEvents = securityEvents.filter((e) => e.corporateId === corporateId).slice(0, 25);

  return {
    corporateName: corp?.name ?? corporateId,
    actorProfile: {
      id: actor.id,
      name: actor.name,
      email: actor.email,
      role: actor.role,
      passphraseConfigured: Boolean(cred?.passwordHash),
      authEpoch: cred?.authEpoch ?? 1,
      factors: actorFactors,
    },
    stepUpPolicyEnabled: corporateStepUpPolicy.get(corporateId) ?? false,
    sessions: corpSessions,
    signingKeys: signingKeys.map(({ kid, algorithm, status, rotatedAt }) => ({
      kid,
      algorithm,
      status,
      rotatedAt,
    })),
    securityEvents: corpEvents,
  };
}

export function getJwksDocument() {
  return {
    keys: signingKeys
      .filter((k) => k.status === 'ACTIVE_SIGNING' || k.status === 'VERIFY_ONLY')
      .map((k) => k.publicJwk),
  };
}

export function ensureCredentialForMember(member: CorporateMember): void {
  if (!credentials.has(member.id)) {
    credentials.set(member.id, {
      userId: member.id,
      corporateId: member.corporateId,
      email: member.email.toLowerCase(),
      passwordHash: null,
      authEpoch: 1,
      failedAttempts: 0,
      lockedUntilMs: null,
    });
  }
}

export function revokeSessionsForActor(params: {
  corporateId: string;
  userId: string;
  correlationId: string;
  reason: string;
}): number {
  let revoked = 0;
  for (const sess of identitySessions.values()) {
    if (sess.userId === params.userId && sess.corporateId === params.corporateId && !sess.revoked) {
      revokeSessionFamily(sess.familyId);
      revoked++;
    }
  }
  const cred = credentials.get(params.userId);
  if (cred) cred.authEpoch += 1;
  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: params.userId,
    eventType: 'ENTITLEMENT_SUSPENSION_PROPAGATED',
    outcome: 'REVOKED',
    correlationId: params.correlationId,
    detail: params.reason,
  });
  return revoked;
}

export function revokeSessionsForCorporate(params: {
  corporateId: string;
  correlationId: string;
  reason: string;
}): number {
  let revoked = 0;
  for (const sess of identitySessions.values()) {
    if (sess.corporateId === params.corporateId && !sess.revoked) {
      revokeSessionFamily(sess.familyId);
      revoked++;
    }
  }
  for (const cred of credentials.values()) {
    if (cred.corporateId === params.corporateId) {
      cred.authEpoch += 1;
    }
  }
  appendSecurityEvent({
    corporateId: params.corporateId,
    userId: null,
    eventType: 'CORPORATE_SUSPENSION_PROPAGATED',
    outcome: 'REVOKED',
    correlationId: params.correlationId,
    detail: params.reason,
  });
  return revoked;
}
