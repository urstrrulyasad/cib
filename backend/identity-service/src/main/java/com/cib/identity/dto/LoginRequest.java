package com.cib.identity.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** Future ceremony input only; identity runtime currently rejects every request. */
public class LoginRequest {
    private String username;
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    private String password;

    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getPassword() { return password; }
    public void setPassword(String password) { this.password = password; }

    @Override
    public String toString() { return "LoginRequest[redacted]"; }
}
