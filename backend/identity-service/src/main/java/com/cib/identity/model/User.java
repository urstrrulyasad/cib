package com.cib.identity.model;

import com.fasterxml.jackson.annotation.JsonIgnore;
import java.util.Objects;
import java.util.UUID;

/** Internal snapshot for a future JDBC adapter; not an entity mapping or response DTO. */
public record User(UUID id, String realm, String canonicalLoginIdentifier,
        @JsonIgnore String passwordVerifier, Status status, long credentialVersion,
        long authenticationEpoch, long version) {
    public enum Status { PROVISIONING, ACTIVE, DISABLED }

    public User {
        Objects.requireNonNull(id);
        Objects.requireNonNull(realm);
        Objects.requireNonNull(canonicalLoginIdentifier);
        Objects.requireNonNull(passwordVerifier);
        Objects.requireNonNull(status);
        if (credentialVersion < 0 || authenticationEpoch < 0 || version < 0) {
            throw new IllegalArgumentException("Identity versions must be nonnegative");
        }
    }

    @Override
    public String toString() { return "User[redacted]"; }
}
