package com.cib.identity.repository;

import com.cib.identity.model.MfaCredential;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Read contract only; atomic verification/enrollment commands require a reviewed transaction design. */
public interface MfaCredentialRepository {
    Optional<MfaCredential> findById(UUID credentialId);
    List<MfaCredential> findBySubjectId(UUID subjectId);
}
