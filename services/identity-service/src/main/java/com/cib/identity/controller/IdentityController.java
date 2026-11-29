package com.cib.identity.controller;

import com.cib.identity.service.OidcMfaSessionService;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class IdentityController {

  private final OidcMfaSessionService service;

  public IdentityController(OidcMfaSessionService service) {
    this.service = service;
  }

  @PostMapping("/oauth2/token")
  public OidcMfaSessionService.TokenBundle token(@RequestBody Map<String, String> body) {
    String grantType = body.getOrDefault("grant_type", "");
    if ("refresh_token".equals(grantType)) {
      return service.refresh(body.get("refresh_token"));
    }
    return service.exchangeAuthorizationCode(
        body.get("code"),
        body.get("code_verifier"),
        body.getOrDefault("device_label", "Corporate Browser"));
  }

  @PostMapping("/oauth2/introspect")
  public Map<String, Object> introspect(@RequestBody Map<String, String> body) {
    return service.introspect(body.getOrDefault("token", ""));
  }

  @GetMapping("/oauth2/jwks")
  public Map<String, Object> jwks() {
    return Map.of("keys", service.jwks());
  }

  @PostMapping("/api/identity/v1/step-up/challenge")
  public OidcMfaSessionService.StepUpRecord createStepUp(@RequestBody Map<String, String> body) {
    return service.issueStepUpChallenge(
        body.get("session_id"),
        body.getOrDefault("purpose", "PRIVILEGED_ACTION"));
  }

  @PostMapping("/api/identity/v1/sessions/{sessionId}/revoke")
  public Map<String, Object> revokeSession(
      @PathVariable String sessionId,
      @RequestBody Map<String, String> body) {
    service.revokeSessionAndBumpEpoch(sessionId, body.get("user_id"));
    return Map.of("revoked", true, "sessionId", sessionId);
  }
}
