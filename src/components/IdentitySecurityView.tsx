import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  claimIdentityPassphrase,
  completeOidcMfaStep,
  createPkcePair,
  enrollTotpFactor,
  exchangeOidcTokens,
  fetchIdentityState,
  registerPasskey,
  revokeSessionById,
  rotateJwksKey,
  startOidcAuthorize,
  toggleStepUpPolicy,
  verifyTotpFactor,
} from '../lib/cib-api';
import type { IdentityOverview, WorkspacePayload } from '../lib/cib-types';
import { formatDateTime, statusClass } from '../lib/format';

interface IdentitySecurityViewProps {
  workspace: WorkspacePayload;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function IdentitySecurityView({ workspace, onNotify }: IdentitySecurityViewProps) {
  const { corporate, actor } = workspace;
  const [state, setState] = useState<IdentityOverview | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [totpSetup, setTotpSetup] = useState<{
    factorId: string;
    otpauthUri: string;
    secretBase32: string;
    currentPreviewCode: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [passkeyLabel, setPasskeyLabel] = useState('Corporate Hardware Passkey');

  // Interactive OIDC PKCE + MFA Flow state
  const [oidcEmail, setOidcEmail] = useState(actor.email);
  const [oidcPassphrase, setOidcPassphrase] = useState('');
  const [pendingAuthCode, setPendingAuthCode] = useState<string | null>(null);
  const [pendingVerifier, setPendingVerifier] = useState<string | null>(null);
  const [oidcMfaCode, setOidcMfaCode] = useState('');
  const [activeTokens, setActiveTokens] = useState<{
    accessToken: string;
    refreshToken: string;
    sessionId: string;
    acr: string;
  } | null>(null);
  const [previousRefreshToken, setPreviousRefreshToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadIdentity = useCallback(async () => {
    try {
      const overview = await fetchIdentityState(corporate.id, actor.id);
      setState(overview);
      setOidcEmail(overview.actorProfile.email);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Failed to load identity governance state.'));
    }
  }, [actor.id, corporate.id, onNotify]);

  useEffect(() => {
    void loadIdentity();
  }, [loadIdentity]);

  async function handleClaimPassphrase(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await claimIdentityPassphrase(corporate.id, actor.id, passphrase);
      setOidcPassphrase(passphrase);
      setPassphrase('');
      await loadIdentity();
      onNotify(
        'success',
        `Passphrase hashed (PBKDF2-HMAC-SHA256 600,000 iterations) for ${res.email}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not configure passphrase.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrollTotp() {
    setBusy(true);
    try {
      const setup = await enrollTotpFactor(corporate.id, actor.id, 'Corporate Authenticator');
      setTotpSetup(setup);
      setTotpCode(setup.currentPreviewCode);
      setOidcMfaCode(setup.currentPreviewCode);
      await loadIdentity();
      onNotify('success', 'Encrypted TOTP seed created under AES-256-GCM envelope.');
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'TOTP enrollment failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyTotp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await verifyTotpFactor(corporate.id, actor.id, totpCode);
      await loadIdentity();
      onNotify('success', 'RFC 6238 TOTP factor verified with replay-step lock.');
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'TOTP verification failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterPasskey() {
    setBusy(true);
    try {
      const res = await registerPasskey(corporate.id, actor.id, passkeyLabel.trim());
      await loadIdentity();
      onNotify('success', `Registered WebAuthn Passkey "${res.deviceLabel}".`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Passkey registration failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleStartOidcPkce(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { codeVerifier, codeChallenge } = await createPkcePair();
      const auth = await startOidcAuthorize({
        email: oidcEmail.trim(),
        passphrase: oidcPassphrase,
        codeChallenge,
        state: 'cib-state-' + Date.now(),
        nonce: 'cib-nonce-' + Date.now(),
      });
      setPendingAuthCode(auth.code);
      setPendingVerifier(codeVerifier);
      onNotify('success', 'OIDC PKCE S256 code issued; complete MFA before token exchange.');
      await loadIdentity();
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'OIDC authorization failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteOidcMfa(usePasskey: boolean) {
    if (!pendingAuthCode) return;
    setBusy(true);
    try {
      await completeOidcMfaStep({
        code: pendingAuthCode,
        totpCode: usePasskey ? undefined : oidcMfaCode,
        usePasskey,
      });
      const tokens = await exchangeOidcTokens({
        grantType: 'authorization_code',
        code: pendingAuthCode,
        codeVerifier: pendingVerifier ?? '',
        deviceLabel: 'CIB Nexus Browser Workspace',
      });
      setActiveTokens(tokens);
      setPreviousRefreshToken(null);
      setPendingAuthCode(null);
      setPendingVerifier(null);
      await loadIdentity();
      onNotify(
        'success',
        `OIDC PKCE token bundle issued at ${tokens.acr} (5-min opaque access + rotating refresh).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'MFA or PKCE exchange rejected.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRotateRefresh(replayPrevious = false) {
    if (!activeTokens) return;
    const tokenToUse = replayPrevious ? previousRefreshToken : activeTokens.refreshToken;
    if (!tokenToUse) return;
    setBusy(true);
    try {
      const rotated = await exchangeOidcTokens({
        grantType: 'refresh_token',
        refreshToken: tokenToUse,
      });
      if (!replayPrevious) {
        setPreviousRefreshToken(activeTokens.refreshToken);
        setActiveTokens(rotated);
        onNotify('success', 'Refresh token rotated cleanly; previous token invalidated.');
      }
      await loadIdentity();
    } catch (err) {
      if (replayPrevious) {
        setActiveTokens(null);
        setPreviousRefreshToken(null);
      }
      onNotify('error', apiErrorMessage(err, 'Refresh token rejected.'));
      await loadIdentity();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSession(sessionId: string) {
    setBusy(true);
    try {
      await revokeSessionById(corporate.id, actor.id, sessionId);
      if (activeTokens?.sessionId === sessionId) setActiveTokens(null);
      await loadIdentity();
      onNotify('success', `Session ${sessionId} revoked and auth_epoch incremented.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not revoke session.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRotateJwks() {
    setBusy(true);
    try {
      await rotateJwksKey(corporate.id, actor.id);
      await loadIdentity();
      onNotify('success', 'OIDC signing key rotated across STAGED -> ACTIVE -> VERIFY_ONLY.');
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'JWKS key rotation failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleStepUp() {
    if (!state) return;
    setBusy(true);
    try {
      const res = await toggleStepUpPolicy(corporate.id, actor.id, !state.stepUpPolicyEnabled);
      await loadIdentity();
      onNotify(
        'success',
        `Corporate Step-Up MFA enforcement ${res.stepUpPolicyEnabled ? 'enabled' : 'disabled'}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not update step-up policy.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* Credential Custody & MFA Enrollment */}
      <div className="grid-2">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Credential &amp; MFA Factor Custody</h2>
              <p className="surface-sub">
                {actor.name} ({actor.email}) · Auth Epoch #{state?.actorProfile.authEpoch ?? 1}
              </p>
            </div>
            <span
              className={`status-text ${state?.actorProfile.passphraseConfigured ? 'status-nominal' : 'status-warning'}`}
            >
              {state?.actorProfile.passphraseConfigured ? 'Passphrase Set' : 'Needs Claim'}
            </span>
          </div>

          <form onSubmit={handleClaimPassphrase} className="form-grid">
            <div className="form-field full">
              <label htmlFor="id-passphrase">
                Claim / Rotate Passphrase (15–128 chars, PBKDF2-SHA256 600k iterations)
              </label>
              <input
                id="id-passphrase"
                type="password"
                minLength={15}
                maxLength={128}
                required
                placeholder="Enter 15+ character institutional passphrase"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
              />
            </div>
            <div className="form-field full">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Save PBKDF2 Passphrase
              </button>
            </div>
          </form>

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-hairline)', margin: '18px 0' }} />

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 600 }}>TOTP Authenticator (AES-256-GCM Sealed)</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  RFC 6238 6-digit 30s code with atomic replay-step lock
                </div>
              </div>
              <button type="button" className="btn" disabled={busy} onClick={handleEnrollTotp}>
                Enroll TOTP Seed
              </button>
            </div>

            {totpSetup && (
              <div className="banner banner-info" style={{ flexDirection: 'column', gap: 6 }}>
                <div>
                  <strong>One-time Secret (Base32):</strong>{' '}
                  <span className="tabular-nums">{totpSetup.secretBase32}</span>
                </div>
                <div className="tabular-nums" style={{ fontSize: 12 }}>
                  Current 30s Step Code: <strong>{totpSetup.currentPreviewCode}</strong>
                </div>
                <form onSubmit={handleVerifyTotp} style={{ display: 'flex', gap: 8, width: '100%' }}>
                  <input
                    type="text"
                    maxLength={6}
                    placeholder="6-digit TOTP"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      border: '1px solid var(--border-strong)',
                      borderRadius: 6,
                    }}
                  />
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    Verify Factor
                  </button>
                </form>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                aria-label="Passkey device label"
                value={passkeyLabel}
                onChange={(e) => setPasskeyLabel(e.target.value)}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 6,
                }}
              />
              <button type="button" className="btn" disabled={busy} onClick={handleRegisterPasskey}>
                Register FIDO2 Passkey
              </button>
            </div>

            {(state?.actorProfile.factors ?? []).length > 0 && (
              <div className="list-rows">
                {state?.actorProfile.factors.map((f) => (
                  <div key={f.id} className="list-row">
                    <div>
                      <div style={{ fontWeight: 500 }}>
                        {f.factorType} — {f.deviceLabel}
                      </div>
                      <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {f.id} · {formatDateTime(f.createdAt)}
                      </div>
                    </div>
                    <span className={`status-text ${f.verified ? 'status-nominal' : 'status-warning'}`}>
                      {f.verified ? 'VERIFIED' : 'PENDING'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Interactive OIDC PKCE S256 + Refresh Family Flow */}
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">OIDC PKCE S256 &amp; Refresh Rotation</h2>
              <p className="surface-sub">
                Enforces MFA completion prior to code exchange and revokes token families on reuse
              </p>
            </div>
          </div>

          <form onSubmit={handleStartOidcPkce} className="form-grid">
            <div className="form-field">
              <label htmlFor="oidc-email">Corporate Email</label>
              <input
                id="oidc-email"
                type="email"
                required
                value={oidcEmail}
                onChange={(e) => setOidcEmail(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="oidc-pass">Passphrase</label>
              <input
                id="oidc-pass"
                type="password"
                required
                placeholder="Claimed 15+ char passphrase"
                value={oidcPassphrase}
                onChange={(e) => setOidcPassphrase(e.target.value)}
              />
            </div>
            <div className="form-field full">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                1. Start OIDC PKCE S256 Authorization
              </button>
            </div>
          </form>

          {pendingAuthCode && (
            <div className="banner banner-info" style={{ marginTop: 14, flexDirection: 'column', gap: 10 }}>
              <div>
                <strong>2. MFA Gate Active:</strong> Authorization code issued; exchange blocked
                until MFA completes.
              </div>
              <div style={{ display: 'flex', gap: 8, width: '100%', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  maxLength={6}
                  placeholder="6-digit TOTP"
                  value={oidcMfaCode}
                  onChange={(e) => setOidcMfaCode(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 120,
                    padding: '6px 10px',
                    border: '1px solid var(--border-strong)',
                    borderRadius: 6,
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void handleCompleteOidcMfa(false)}
                >
                  Verify TOTP &amp; Exchange
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleCompleteOidcMfa(true)}
                >
                  Use Passkey
                </button>
              </div>
            </div>
          )}

          {activeTokens && (
            <div
              style={{
                marginTop: 14,
                padding: 12,
                background: 'var(--bg-subtle)',
                borderRadius: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div className="meta-line">
                <strong>Session:</strong>
                <span className="tabular-nums">{activeTokens.sessionId}</span>
                <span>· {activeTokens.acr}</span>
              </div>
              <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Access Token (5m opaque): {activeTokens.accessToken.slice(0, 22)}...
              </div>
              <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Refresh Token: {activeTokens.refreshToken.slice(0, 22)}...
              </div>
              <div className="surface-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleRotateRefresh(false)}
                >
                  Rotate Refresh Token
                </button>
                {previousRefreshToken && (
                  <button
                    type="button"
                    className="btn btn-reject"
                    disabled={busy}
                    onClick={() => void handleRotateRefresh(true)}
                  >
                    Test Reuse Revocation
                  </button>
                )}
              </div>
            </div>
          )}

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-hairline)', margin: '18px 0' }} />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600 }}>Privileged Step-Up Enforcement</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Require purpose-bound `X-Step-Up-ID` on policy changes and approvals
              </div>
            </div>
            <button type="button" className="btn" disabled={busy} onClick={handleToggleStepUp}>
              {state?.stepUpPolicyEnabled ? 'Disable Step-Up Gate' : 'Enable Step-Up Gate'}
            </button>
          </div>
        </div>
      </div>

      {/* Active Sessions & Signing Key Lifecycle */}
      <div className="grid-2">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Active Devices &amp; Sessions</h2>
              <p className="surface-sub">Immediate RFC 7009 revocation with auth_epoch bump</p>
            </div>
          </div>
          {(state?.sessions ?? []).length === 0 ? (
            <p style={{ margin: 0, color: 'var(--text-muted)' }}>
              No OIDC sessions established yet. Complete the OIDC PKCE flow above to issue a
              session.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Member / Device</th>
                    <th>Assurance</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {state?.sessions.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{s.actorName}</div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {s.id} · {s.deviceLabel}
                        </div>
                      </td>
                      <td className="tabular-nums">{s.acr}</td>
                      <td>
                        <span className={`status-text ${s.revoked ? 'status-danger' : 'status-nominal'}`}>
                          {s.revoked ? 'REVOKED' : 'ACTIVE'}
                        </span>
                      </td>
                      <td>
                        {!s.revoked && (
                          <button
                            type="button"
                            className="btn btn-reject"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                            onClick={() => void handleRevokeSession(s.id)}
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">JWKS Signing Key Lifecycle</h2>
              <p className="surface-sub">STAGED → ACTIVE_SIGNING → VERIFY_ONLY → RETIRED</p>
            </div>
            <button type="button" className="btn" disabled={busy} onClick={handleRotateJwks}>
              Rotate Signing Key
            </button>
          </div>
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Key ID (kid)</th>
                  <th>Alg</th>
                  <th>Lifecycle State</th>
                </tr>
              </thead>
              <tbody>
                {(state?.signingKeys ?? []).map((k) => (
                  <tr key={k.kid}>
                    <td className="tabular-nums" style={{ fontWeight: 500 }}>
                      {k.kid}
                    </td>
                    <td className="tabular-nums">{k.algorithm}</td>
                    <td>
                      <span
                        className={`status-text ${
                          k.status === 'ACTIVE_SIGNING'
                            ? 'status-nominal'
                            : k.status === 'STAGED'
                              ? 'status-warning'
                              : 'status-neutral'
                        }`}
                      >
                        {k.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Security Events Journal */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Identity Security Events Journal</h2>
            <p className="surface-sub">
              Atomic authentication, MFA enrollment, token rotation, and revocation records
            </p>
          </div>
        </div>
        {(state?.securityEvents ?? []).length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>No security events recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Event</th>
                  <th>Outcome</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {state?.securityEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {formatDateTime(ev.createdAt)}
                    </td>
                    <td className="tabular-nums" style={{ fontWeight: 600, fontSize: 12 }}>
                      {ev.eventType}
                    </td>
                    <td>
                      <span
                        className={`status-text ${statusClass(
                          ev.outcome === 'SUCCESS'
                            ? 'APPROVED'
                            : ev.outcome === 'DENIED'
                              ? 'REJECTED'
                              : 'WARNING',
                        )}`}
                      >
                        {ev.outcome}
                      </span>
                    </td>
                    <td>{ev.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
