package com.cib.identity.service;

import com.cib.identity.dto.LoginRequest;
import com.cib.identity.dto.MfaVerifyRequest;
import com.cib.identity.dto.RegisterRequest;
import com.cib.identity.dto.TokenResponse;

/** Compile-only boundary. No operation reads credentials, changes state or grants access. */
public final class IdentityService {
    public boolean isEnabled() {
        return false;
    }

    public void register(RegisterRequest request) {
        throw disabled();
    }

    public void login(LoginRequest request) {
        throw disabled();
    }

    public void verifyMfa(MfaVerifyRequest request) {
        throw disabled();
    }

    public TokenResponse generateToken(String subject) {
        throw disabled();
    }

    private static IllegalStateException disabled() {
        return new IllegalStateException("Identity runtime is disabled in this compile-only scaffold");
    }
}
