package com.cib.identity.model;

import com.fasterxml.jackson.annotation.JsonIgnore;
import java.util.Objects;
import java.util.UUID;

/** Encrypted TOTP envelope metadata only; encryption, enrollment and verification are not implemented. */
public record MfaCredential(UUID id, UUID subjectId, Status status,
        @JsonIgnore String seedCiphertext, @JsonIgnore String wrappedDataKey,
        @JsonIgnore String nonce, @JsonIgnore String wrappingKeyReference,
        String encryptionAlgorithm, int envelopeVersion, Long lastAcceptedTimeStep, long version) {
    public enum Status { PENDING, ACTIVE, REVOKED }

    public MfaCredential {
        Objects.requireNonNull(id);
        Objects.requireNonNull(subjectId);
        Objects.requireNonNull(status);
        Objects.requireNonNull(seedCiphertext);
        Objects.requireNonNull(wrappedDataKey);
        Objects.requireNonNull(nonce);
        Objects.requireNonNull(wrappingKeyReference);
        Objects.requireNonNull(encryptionAlgorithm);
        if (envelopeVersion < 1 || version < 0 || (lastAcceptedTimeStep != null && lastAcceptedTimeStep < 0)) {
            throw new IllegalArgumentException("Invalid MFA metadata version or time step");
        }
    }

    @Override
    public String toString() { return "MfaCredential[redacted]"; }
}
