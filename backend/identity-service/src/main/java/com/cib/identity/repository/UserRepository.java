package com.cib.identity.repository;

import com.cib.identity.model.User;
import java.util.Optional;
import java.util.UUID;

/** Read contract for a future identity-owned JDBC adapter; no bean or implementation exists. */
public interface UserRepository {
    Optional<User> findById(UUID subjectId);
    Optional<User> findByRealmAndLoginIdentifier(String realm, String canonicalLoginIdentifier);
}
