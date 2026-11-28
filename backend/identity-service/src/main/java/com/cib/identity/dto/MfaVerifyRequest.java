package com.cib.identity.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

public class MfaVerifyRequest {
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    private String challenge;
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    private String code;

    public String getChallenge() { return challenge; }
    public void setChallenge(String challenge) { this.challenge = challenge; }
    public String getCode() { return code; }
    public void setCode(String code) { this.code = code; }

    @Override
    public String toString() { return "MfaVerifyRequest[redacted]"; }
}
