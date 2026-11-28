package com.cib.identity.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** Future provisioned enrollment input, not a public self-registration contract. */
public class RegisterRequest {
    private String username;
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    private String password;
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    private String provisioningGrant;

    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getPassword() { return password; }
    public void setPassword(String password) { this.password = password; }
    public String getProvisioningGrant() { return provisioningGrant; }
    public void setProvisioningGrant(String provisioningGrant) { this.provisioningGrant = provisioningGrant; }

    @Override
    public String toString() { return "RegisterRequest[redacted]"; }
}
