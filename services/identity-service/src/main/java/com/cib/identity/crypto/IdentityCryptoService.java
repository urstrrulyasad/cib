package com.cib.identity.crypto;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * REQ-P2-001, REQ-P2-003, REQ-P2-006, REQ-P2-007, REQ-P2-009:
 * - PBKDF2-HMAC-SHA256 (600,000 iterations, 16-byte random salt)
 * - Compromised-password blocklist + 15-128 code point length policy
 * - AES-256-GCM envelope encryption for MFA seeds
 * - RFC 6238 TOTP (6-digit, 30s step)
 * - PKCE S256 verifier
 */
@Component
public class IdentityCryptoService {

  private static final int PBKDF2_ITERATIONS = 600_000;
  private static final int PBKDF2_KEY_BITS = 256;
  private static final int GCM_TAG_BITS = 128;
  private static final String BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  private static final Set<String> BLOCKLIST = Set.of(
      "password12345678",
      "corporatebanking1",
      "welcome123456789",
      "123456789012345",
      "qwertyuiop12345"
  );

  private final SecureRandom random = new SecureRandom();
  private final byte[] kekBytes;
  private final String dummyHash;

  public IdentityCryptoService(@Value("${cib.identity.kms-wrapping-key-b64:}") String kmsKeyB64) {
    if (kmsKeyB64 != null && !kmsKeyB64.isBlank()) {
      byte[] decoded = Base64.getDecoder().decode(kmsKeyB64.trim());
      if (decoded.length != 32) {
        throw new IllegalStateException("CIB_KMS_WRAPPING_KEY_B64 must decode to 32 bytes (AES-256)");
      }
      this.kekBytes = decoded;
    } else {
      byte[] ephemeral = new byte[32];
      random.nextBytes(ephemeral);
      this.kekBytes = ephemeral;
    }
    this.dummyHash = hashPassword("DummyConstantTimingPassphrase!2026");
  }

  public void validatePasswordPolicy(String password) {
    if (password == null) {
      throw new IllegalArgumentException("Password is required");
    }
    int codePoints = password.codePointCount(0, password.length());
    if (codePoints < 15 || codePoints > 128) {
      throw new IllegalArgumentException("Password must contain 15 to 128 Unicode characters");
    }
    String normalized = password.trim().toLowerCase();
    if (BLOCKLIST.contains(normalized)) {
      throw new IllegalArgumentException("Password matches compromised password blocklist");
    }
  }

  public String hashPassword(String password) {
    byte[] salt = new byte[16];
    random.nextBytes(salt);
    byte[] derived = pbkdf2(password.toCharArray(), salt, PBKDF2_ITERATIONS);
    return "pbkdf2_sha256$" + PBKDF2_ITERATIONS + "$"
        + Base64.getEncoder().encodeToString(salt) + "$"
        + Base64.getEncoder().encodeToString(derived);
  }

  public boolean verifyPasswordConstantTime(String candidatePassword, String storedHash) {
    String target = storedHash != null ? storedHash : dummyHash;
    String[] parts = target.split("\\$");
    if (parts.length != 4) {
      return false;
    }
    int iterations = Integer.parseInt(parts[1]);
    byte[] salt = Base64.getDecoder().decode(parts[2]);
    byte[] expected = Base64.getDecoder().decode(parts[3]);
    byte[] actual = pbkdf2(
        (candidatePassword != null ? candidatePassword : "").toCharArray(),
        salt,
        iterations);
    return storedHash != null && MessageDigest.isEqual(expected, actual);
  }

  public SealedSecret encryptMfaSecret(String base32Secret) {
    try {
      byte[] iv = new byte[12];
      random.nextBytes(iv);
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(kekBytes, "AES"), new GCMParameterSpec(GCM_TAG_BITS, iv));
      byte[] ciphertext = cipher.doFinal(base32Secret.getBytes(StandardCharsets.UTF_8));
      return new SealedSecret(
          Base64.getEncoder().encodeToString(ciphertext),
          Base64.getEncoder().encodeToString(iv));
    } catch (GeneralSecurityException ex) {
      throw new IllegalStateException("Envelope encryption failed", ex);
    }
  }

  public String decryptMfaSecret(SealedSecret sealed) {
    try {
      byte[] iv = Base64.getDecoder().decode(sealed.ivB64());
      byte[] ciphertext = Base64.getDecoder().decode(sealed.ciphertextB64());
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(kekBytes, "AES"), new GCMParameterSpec(GCM_TAG_BITS, iv));
      return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
    } catch (GeneralSecurityException ex) {
      throw new IllegalStateException("Envelope decryption failed", ex);
    }
  }

  public String generateBase32TotpSecret() {
    byte[] bytes = new byte[20];
    random.nextBytes(bytes);
    StringBuilder out = new StringBuilder(32);
    int buffer = 0;
    int bitsLeft = 0;
    for (byte b : bytes) {
      buffer = (buffer << 8) | (b & 0xFF);
      bitsLeft += 8;
      while (bitsLeft >= 5) {
        out.append(BASE32_ALPHABET.charAt((buffer >> (bitsLeft - 5)) & 0x1F));
        bitsLeft -= 5;
      }
    }
    if (bitsLeft > 0) {
      out.append(BASE32_ALPHABET.charAt((buffer << (5 - bitsLeft)) & 0x1F));
    }
    return out.toString();
  }

  /**
   * Verifies 6-digit RFC 6238 TOTP and returns matching step number for atomic replay locking, or -1 if invalid.
   */
  public long verifyTotpCode(String base32Secret, String code, long lastUsedStep) {
    if (code == null || !code.matches("^\\d{6}$")) {
      return -1L;
    }
    byte[] key = decodeBase32(base32Secret);
    long currentStep = Instant.now().getEpochSecond() / 30L;
    for (long delta = -1; delta <= 1; delta++) {
      long step = currentStep + delta;
      if (step <= lastUsedStep) {
        continue;
      }
      String expected = computeTotpForStep(key, step);
      if (MessageDigest.isEqual(
          expected.getBytes(StandardCharsets.UTF_8),
          code.getBytes(StandardCharsets.UTF_8))) {
        return step;
      }
    }
    return -1L;
  }

  public boolean verifyPkceS256(String codeVerifier, String expectedChallenge) {
    if (codeVerifier == null || codeVerifier.length() < 43 || codeVerifier.length() > 128) {
      return false;
    }
    try {
      byte[] digest = MessageDigest.getInstance("SHA-256")
          .digest(codeVerifier.getBytes(StandardCharsets.US_ASCII));
      String actual = Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
      return MessageDigest.isEqual(
          actual.getBytes(StandardCharsets.UTF_8),
          expectedChallenge.getBytes(StandardCharsets.UTF_8));
    } catch (NoSuchAlgorithmException ex) {
      throw new IllegalStateException("SHA-256 unavailable", ex);
    }
  }

  private static String computeTotpForStep(byte[] key, long step) {
    try {
      byte[] msg = ByteBuffer.allocate(8).putLong(step).array();
      Mac mac = Mac.getInstance("HmacSHA1");
      mac.init(new SecretKeySpec(key, "HmacSHA1"));
      byte[] hash = mac.doFinal(msg);
      int offset = hash[hash.length - 1] & 0x0F;
      int binary = ((hash[offset] & 0x7F) << 24)
          | ((hash[offset + 1] & 0xFF) << 16)
          | ((hash[offset + 2] & 0xFF) << 8)
          | (hash[offset + 3] & 0xFF);
      int otp = binary % 1_000_000;
      return String.format("%06d", otp);
    } catch (GeneralSecurityException ex) {
      throw new IllegalStateException("TOTP calculation failed", ex);
    }
  }

  private static byte[] pbkdf2(char[] chars, byte[] salt, int iterations) {
    try {
      PBEKeySpec spec = new PBEKeySpec(chars, salt, iterations, PBKDF2_KEY_BITS);
      return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
    } catch (GeneralSecurityException ex) {
      throw new IllegalStateException("PBKDF2 failed", ex);
    }
  }

  private static byte[] decodeBase32(String base32) {
    String clean = base32.trim().toUpperCase().replace("=", "");
    byte[] out = new byte[(clean.length() * 5) / 8];
    int buffer = 0;
    int bitsLeft = 0;
    int idx = 0;
    for (int i = 0; i < clean.length(); i++) {
      int val = BASE32_ALPHABET.indexOf(clean.charAt(i));
      if (val < 0) continue;
      buffer = (buffer << 5) | val;
      bitsLeft += 5;
      if (bitsLeft >= 8) {
        out[idx++] = (byte) ((buffer >> (bitsLeft - 8)) & 0xFF);
        bitsLeft -= 8;
      }
    }
    return out;
  }

  public record SealedSecret(String ciphertextB64, String ivB64) {}
}
