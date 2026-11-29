package com.cib.approval.starter.crypto;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import tools.jackson.databind.MapperFeature;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

public class CanonicalPayloadHasher {

  private final ObjectMapper canonicalMapper = JsonMapper.builder()
      .configure(MapperFeature.SORT_PROPERTIES_ALPHABETICALLY, true)
      .configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true)
      .build();

  public String sha256Hex(Object payload) {
    try {
      String canonicalJson = canonicalMapper.writeValueAsString(payload);
      byte[] digest = MessageDigest.getInstance("SHA-256")
          .digest(canonicalJson.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(digest);
    } catch (Exception ex) {
      throw new IllegalStateException("Canonical payload hashing failed", ex);
    }
  }

  public String signHmacSha256(String secret, String message) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return HexFormat.of().formatHex(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception ex) {
      throw new IllegalStateException("HMAC signature generation failed", ex);
    }
  }

  public boolean verifyHmacSha256(String secret, String message, String candidateHex) {
    if (secret == null || secret.isBlank() || candidateHex == null || candidateHex.isBlank()) {
      return false;
    }
    String expected = signHmacSha256(secret, message);
    return MessageDigest.isEqual(
        expected.getBytes(StandardCharsets.UTF_8),
        candidateHex.getBytes(StandardCharsets.UTF_8));
  }
}
