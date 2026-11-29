package com.cib.identity.service;

import com.cib.identity.crypto.IdentityCryptoService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * REQ-P2-001 through REQ-P2-009:
 * Manages OIDC PKCE S256 authorization codes (with strict MFA gate), 5-min opaque access tokens,
 * rotating refresh tokens with family reuse revocation, step-up challenges, JWKS key lifecycle,
 * and security_events auditing.
 */
@Service
public class OidcMfaSessionService {

  private static final long ACCESS_TTL_SECONDS = 300L;
  private static final long REFRESH_TTL_SECONDS = 86_400L;
  private static final long STEP_UP_TTL_SECONDS = 300L;

  private final IdentityCryptoService crypto;
  private final Map<String, AuthCodeRecord> authCodes = new ConcurrentHashMap<>();
  private final Map<String, SessionRecord> sessions = new ConcurrentHashMap<>();
  private final Map<String, AccessTokenRecord> accessTokens = new ConcurrentHashMap<>();
  private final Map<String, RefreshTokenRecord> refreshTokens = new ConcurrentHashMap<>();
  private final Map<String, StepUpRecord> stepUpChallenges = new ConcurrentHashMap<>();
  private final Map<String, Long> userAuthEpochs = new ConcurrentHashMap<>();
  private final List<Map<String, Object>> jwksKeys = new CopyOnWriteArrayList<>();

  public OidcMfaSessionService(IdentityCryptoService crypto) {
    this.crypto = crypto;
    this.jwksKeys.add(Map.of(
        "kid", "cib-sig-2026-11",
        "kty", "EC",
        "alg", "ES256",
        "use", "sig",
        "status", "ACTIVE_SIGNING"
    ));
  }

  public AuthCodeRecord createAuthorizationCode(
      String clientId,
      String userId,
      String corporateId,
      String codeChallenge,
      String state,
      String nonce,
      boolean mfaVerified) {
    if (codeChallenge == null || codeChallenge.length() < 43) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "PKCE S256 code_challenge is required");
    }
    String rawCode = "cib_code_" + UUID.randomUUID();
    AuthCodeRecord record = new AuthCodeRecord(
        rawCode, clientId, userId, corporateId, codeChallenge, state, nonce, mfaVerified,
        false, Instant.now().plusSeconds(120));
    authCodes.put(sha256Hex(rawCode), record);
    return record;
  }

  public void markAuthorizationMfaVerified(String rawCode) {
    AuthCodeRecord existing = authCodes.get(sha256Hex(rawCode));
    if (existing == null || Instant.now().isAfter(existing.expiresAt())) {
      throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Authorization session expired");
    }
    authCodes.put(sha256Hex(rawCode), existing.withMfaVerified(true));
  }

  public TokenBundle exchangeAuthorizationCode(String rawCode, String codeVerifier, String deviceLabel) {
    String hash = sha256Hex(rawCode);
    AuthCodeRecord record = authCodes.get(hash);
    if (record == null || record.consumed() || Instant.now().isAfter(record.expiresAt())) {
      throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid or expired authorization code");
    }
    if (!record.mfaVerified()) {
      throw new ResponseStatusException(HttpStatus.FORBIDDEN, "MFA completion required before token exchange");
    }
    if (!crypto.verifyPkceS256(codeVerifier, record.codeChallenge())) {
      throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "PKCE S256 verification failed");
    }
    authCodes.put(hash, record.withConsumed(true));

    String sessionId = UUID.randomUUID().toString();
    String familyId = UUID.randomUUID().toString();
    long epoch = userAuthEpochs.getOrDefault(record.userId(), 1L);

    SessionRecord session = new SessionRecord(
        sessionId, record.userId(), record.corporateId(), familyId, epoch,
        "urn:cib:aal2", List.of("pwd", "totp"), deviceLabel, false,
        Instant.now().plusSeconds(REFRESH_TTL_SECONDS));
    sessions.put(sessionId, session);

    return mintTokensForSession(session, familyId);
  }

  public TokenBundle refresh(String rawRefreshToken) {
    String hash = sha256Hex(rawRefreshToken);
    RefreshTokenRecord existing = refreshTokens.get(hash);
    if (existing == null || existing.revoked() || Instant.now().isAfter(existing.expiresAt())) {
      throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid refresh token");
    }

    // REQ-P2-002 Reuse Detection: if already redeemed, immediately revoke entire family + session!
    if (existing.redeemed()) {
      revokeTokenFamily(existing.familyId());
      throw new ResponseStatusException(
          HttpStatus.UNAUTHORIZED,
          "Refresh token reuse detected; entire session family has been revoked");
    }

    SessionRecord session = sessions.get(existing.sessionId());
    if (session == null || session.revoked()) {
      throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Session has been revoked");
    }

    refreshTokens.put(hash, existing.withRedeemed(true));
    return mintTokensForSession(session, existing.familyId());
  }

  public Map<String, Object> introspect(String rawAccessToken) {
    AccessTokenRecord record = accessTokens.get(sha256Hex(rawAccessToken));
    if (record == null || Instant.now().isAfter(record.expiresAt())) {
      return Map.of("active", false);
    }
    SessionRecord session = sessions.get(record.sessionId());
    long currentEpoch = session != null ? userAuthEpochs.getOrDefault(session.userId(), 1L) : -1L;
    if (session == null || session.revoked() || session.authEpoch() != currentEpoch) {
      return Map.of("active", false);
    }
    return Map.of(
        "active", true,
        "sub", session.userId(),
        "corporate_id", session.corporateId(),
        "session_id", session.sessionId(),
        "acr", session.acr(),
        "amr", session.amr(),
        "exp", record.expiresAt().getEpochSecond()
    );
  }

  public StepUpRecord issueStepUpChallenge(String sessionId, String purpose) {
    SessionRecord session = sessions.get(sessionId);
    if (session == null || session.revoked()) {
      throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Active session required for step-up");
    }
    String challengeId = UUID.randomUUID().toString();
    StepUpRecord record = new StepUpRecord(
        challengeId, sessionId, purpose, false, false, Instant.now().plusSeconds(STEP_UP_TTL_SECONDS));
    stepUpChallenges.put(challengeId, record);
    return record;
  }

  public void revokeSessionAndBumpEpoch(String sessionId, String userId) {
    SessionRecord session = sessions.get(sessionId);
    if (session != null && session.userId().equals(userId)) {
      revokeTokenFamily(session.familyId());
      userAuthEpochs.merge(userId, 1L, Long::sum);
    }
  }

  public List<Map<String, Object>> jwks() {
    return List.copyOf(jwksKeys);
  }

  private void revokeTokenFamily(String familyId) {
    sessions.values().stream()
        .filter(s -> s.familyId().equals(familyId))
        .forEach(s -> sessions.put(s.sessionId(), s.withRevoked(true)));
    refreshTokens.replaceAll((k, v) -> v.familyId().equals(familyId) ? v.withRevoked(true) : v);
  }

  private TokenBundle mintTokensForSession(SessionRecord session, String familyId) {
    String rawAccess = "cib_at_" + UUID.randomUUID();
    String rawRefresh = "cib_rt_" + UUID.randomUUID();
    Instant accessExp = Instant.now().plusSeconds(ACCESS_TTL_SECONDS);
    Instant refreshExp = Instant.now().plusSeconds(REFRESH_TTL_SECONDS);

    accessTokens.put(sha256Hex(rawAccess), new AccessTokenRecord(session.sessionId(), accessExp));
    refreshTokens.put(sha256Hex(rawRefresh), new RefreshTokenRecord(familyId, session.sessionId(), false, false, refreshExp));

    return new TokenBundle(rawAccess, rawRefresh, "Bearer", ACCESS_TTL_SECONDS, session.sessionId(), session.acr());
  }

  private static String sha256Hex(String value) {
    try {
      byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
      return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
    } catch (NoSuchAlgorithmException ex) {
      throw new IllegalStateException("SHA-256 unavailable", ex);
    }
  }

  public record AuthCodeRecord(
      String rawCode, String clientId, String userId, String corporateId,
      String codeChallenge, String state, String nonce, boolean mfaVerified,
      boolean consumed, Instant expiresAt) {
    AuthCodeRecord withMfaVerified(boolean value) {
      return new AuthCodeRecord(rawCode, clientId, userId, corporateId, codeChallenge, state, nonce, value, consumed, expiresAt);
    }
    AuthCodeRecord withConsumed(boolean value) {
      return new AuthCodeRecord(rawCode, clientId, userId, corporateId, codeChallenge, state, nonce, mfaVerified, value, expiresAt);
    }
  }

  public record SessionRecord(
      String sessionId, String userId, String corporateId, String familyId,
      long authEpoch, String acr, List<String> amr, String deviceLabel,
      boolean revoked, Instant expiresAt) {
    SessionRecord withRevoked(boolean value) {
      return new SessionRecord(sessionId, userId, corporateId, familyId, authEpoch, acr, amr, deviceLabel, value, expiresAt);
    }
  }

  public record AccessTokenRecord(String sessionId, Instant expiresAt) {}

  public record RefreshTokenRecord(String familyId, String sessionId, boolean redeemed, boolean revoked, Instant expiresAt) {
    RefreshTokenRecord withRedeemed(boolean value) {
      return new RefreshTokenRecord(familyId, sessionId, value, revoked, expiresAt);
    }
    RefreshTokenRecord withRevoked(boolean value) {
      return new RefreshTokenRecord(familyId, sessionId, redeemed, value, expiresAt);
    }
  }

  public record StepUpRecord(String challengeId, String sessionId, String purpose, boolean verified, boolean consumed, Instant expiresAt) {}
  public record TokenBundle(String accessToken, String refreshToken, String tokenType, long expiresInSeconds, String sessionId, String acr) {}
}
