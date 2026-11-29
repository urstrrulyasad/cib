package com.cib.approval.starter.callback;

import com.cib.approval.starter.ApprovalProperties;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionEvent;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ApprovalCallbackController {

  private static final Logger log = LoggerFactory.getLogger(ApprovalCallbackController.class);

  private final ApprovalProperties properties;
  private final CanonicalPayloadHasher hasher;
  private final Map<String, ApprovalDecisionHandler> handlersByDomain;
  private final Set<String> processedCallbacks = ConcurrentHashMap.newKeySet();

  public ApprovalCallbackController(
      ApprovalProperties properties,
      CanonicalPayloadHasher hasher,
      List<ApprovalDecisionHandler> handlers) {
    this.properties = properties;
    this.hasher = hasher;
    this.handlersByDomain = handlers.stream()
        .collect(Collectors.toMap(ApprovalDecisionHandler::supportedDomain, h -> h, (a, b) -> a));
  }

  @PostMapping("${cib.approval.callback-path:/internal/v1/approvals/callback}")
  public ResponseEntity<Map<String, Object>> receiveCallback(@RequestBody ApprovalDecisionEvent event) {
    String canonicalMessage = String.join("|",
        event.approvalId(),
        event.corporateId().toString(),
        event.domain(),
        event.entityId(),
        event.outcome(),
        event.payloadHash());

    if (!hasher.verifyHmacSha256(properties.getSigningSecret(), canonicalMessage, event.signature())) {
      log.error("SECURITY_TAMPER_DETECTED: Invalid HMAC decision signature on approvalId={} entityId={}",
          event.approvalId(), event.entityId());
      return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
          .body(Map.of("status", "REJECTED_SIGNATURE_MISMATCH", "approvalId", event.approvalId()));
    }

    ApprovalDecisionHandler handler = handlersByDomain.get(event.domain());
    if (handler == null) {
      return ResponseEntity.status(HttpStatus.NOT_FOUND)
          .body(Map.of("status", "NO_HANDLER_FOR_DOMAIN", "domain", event.domain()));
    }

    String localPayloadHash = handler.loadLocalPayloadHash(event.corporateId().toString(), event.entityId());
    if (localPayloadHash == null || !MessageDigest.isEqual(
        localPayloadHash.getBytes(StandardCharsets.UTF_8),
        event.payloadHash().getBytes(StandardCharsets.UTF_8))) {
      log.error("SECURITY_TAMPER_DETECTED: Payload SHA-256 digest mismatch for approvalId={} entityId={}",
          event.approvalId(), event.entityId());
      return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
          .body(Map.of(
              "status", "SECURITY_TAMPER_DETECTED",
              "detail", "Payload SHA-256 digest mismatch; failing closed",
              "approvalId", event.approvalId()));
    }

    String replayKey = event.approvalId() + ":" + event.outcome();
    if (!processedCallbacks.add(replayKey)) {
      return ResponseEntity.ok(Map.of("status", "IDEMPOTENT_REPLAY", "approvalId", event.approvalId()));
    }

    if ("APPROVED".equalsIgnoreCase(event.outcome())) {
      handler.onApproved(event);
    } else {
      handler.onRejected(event);
    }

    return ResponseEntity.ok(Map.of(
        "status", "APPLIED",
        "approvalId", event.approvalId(),
        "outcome", event.outcome()));
  }
}
