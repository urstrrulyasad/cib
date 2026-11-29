package com.cib.bff.controller;

import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-005: Platform Capabilities Endpoint.
 * Reports enabled modules and edge constraints without exposing internal hostnames or topology.
 */
@RestController
public class PlatformCapabilitiesController {

  private final boolean aiEnabled;

  public PlatformCapabilitiesController(@Value("${cib.ai.enabled:false}") boolean aiEnabled) {
    this.aiEnabled = aiEnabled;
  }

  @GetMapping("/api/platform/capabilities")
  public Mono<Map<String, Object>> capabilities() {
    return Mono.just(Map.of(
        "product", "CIB Nexus",
        "activePhase", 1,
        "authenticationEnabled", true,
        "paymentsEnabled", true,
        "approvalsEnabled", true,
        "businessAuditEnabled", true,
        "aiEnabled", aiEnabled,
        "gateway", Map.of(
            "singleEdgeEntry", true,
            "standardPayloadCapBytes", 4096,
            "bulkPayloadCapBytes", 65536,
            "multipartAiCapBytes", 5242880
        ),
        "bff", Map.of(
            "reactiveFanOut", true,
            "opaqueSessionRelay", true
        )
    ));
  }
}
