package com.cib.identity.model;

import com.fasterxml.jackson.annotation.JsonIgnore;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/** Internal session snapshot, not a bearer-token store, refresh family or lifecycle implementation. */
public record Session(UUID id, UUID subjectId, UUID deviceId,
        @JsonIgnore String handleDigest, @JsonIgnore String digestKeyReference,
        long authenticationEpoch, Status status, Instant createdAt,
        Instant idleExpiresAt, Instant absoluteExpiresAt, long version) {
    public enum Status { ACTIVE, REVOKED }

    public Session {
        Objects.requireNonNull(id);
        Objects.requireNonNull(subjectId);
        Objects.requireNonNull(handleDigest);
        Objects.requireNonNull(digestKeyReference);
        Objects.requireNonNull(status);
        Objects.requireNonNull(createdAt);
        Objects.requireNonNull(idleExpiresAt);
        Objects.requireNonNull(absoluteExpiresAt);
        if (authenticationEpoch < 0 || version < 0 || !createdAt.isBefore(idleExpiresAt)
                || idleExpiresAt.isAfter(absoluteExpiresAt)) {
            throw new IllegalArgumentException("Invalid session metadata version or expiry");
        }
    }

    @Override
    public String toString() { return "Session[redacted]"; }
}
