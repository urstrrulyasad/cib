package com.cib.bff.session;

import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * REQ-P1-003: Opaque Session / Token Relay.
 * Keeps OAuth2 refresh tokens & signing secrets strictly server-side; issues signed opaque session handles.
 */
@Service
public class OpaqueBffSessionService {

  private static final long SESSION_TTL_SECONDS = 3600L;
  private final byte[] hmacKey;
  private final Map<String, OpaqueSession> sessions = new ConcurrentHashMap<>();

  public OpaqueBffSessionService(@Value("${cib.bff.session-secret:}") String configuredSecret) {
    if (configuredSecret != null && !configuredSecret.isBlank()) {
      this.hmacKey = configuredSecret.getBytes(StandardCharsets.UTF_8);
    } else {
      byte[] ephemeral = new byte[32];
      new SecureRandom().nextBytes(ephemeral);
      this.hmacKey = ephemeral;
    }
  }

  public IssuedSession issue(String corporateId, String actorId, String role) {
    String sessionId = UUID.randomUUID().toString();
    Instant expiresAt = Instant.now().plusSeconds(SESSION_TTL_SECONDS);
    String token = sessionId + "." + sign(sessionId);
    sessions.put(sessionId, new OpaqueSession(sessionId, corporateId, actorId, role, expiresAt));
    return new IssuedSession(token, corporateId, actorId, role, expiresAt.toString());
  }

  public Optional<OpaqueSession> verify(String rawToken) {
    if (rawToken == null || !rawToken.contains(".")) {
      return Optional.empty();
    }
    String[] parts = rawToken.split("\\.", 2);
    String sessionId = parts[0];
    String providedSig = parts[1];
    String expectedSig = sign(sessionId);
    if (!MessageDigest.isEqual(
        providedSig.getBytes(StandardCharsets.UTF_8),
        expectedSig.getBytes(StandardCharsets.UTF_8))) {
      return Optional.empty();
    }
    OpaqueSession session = sessions.get(sessionId);
    if (session == null || Instant.now().isAfter(session.expiresAt())) {
      sessions.remove(sessionId);
      return Optional.empty();
    }
    return Optional.of(session);
  }

  public void revoke(String rawToken) {
    if (rawToken != null && rawToken.contains(".")) {
      sessions.remove(rawToken.split("\\.", 2)[0]);
    }
  }

  private String sign(String value) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(hmacKey, "HmacSHA256"));
      return Base64.getUrlEncoder().withoutPadding()
          .encodeToString(mac.doFinal(value.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException | InvalidKeyException ex) {
      throw new IllegalStateException("HMAC initialization failed", ex);
    }
  }

  public record OpaqueSession(String sessionId, String corporateId, String actorId, String role, Instant expiresAt) {}
  public record IssuedSession(String sessionToken, String corporateId, String actorId, String role, String expiresAt) {}
}
