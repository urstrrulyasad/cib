package com.cib.identity.dto;

/** Future internal delivery shape; protocol responses will be owned by supported framework components. */
public record TokenResponse(String accessToken, String refreshToken, String idToken, long expiresInSeconds) {
    @Override
    public String toString() { return "TokenResponse[redacted]"; }
}
