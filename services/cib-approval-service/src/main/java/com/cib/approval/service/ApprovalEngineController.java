package com.cib.approval.service;

import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/internal/v1/approvals")
public class ApprovalEngineController {

  private final CentralApprovalEngineService engine;

  public ApprovalEngineController(CentralApprovalEngineService engine) {
    this.engine = engine;
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> submit(
      @RequestBody CentralApprovalEngineService.SubmitRequest request,
      @RequestHeader("Idempotency-Key") String idempotencyKey) {
    return engine.submitApproval(request, idempotencyKey);
  }

  public record DecisionPayload(
      UUID corporateId,
      UUID actorSubjectId,
      String actorName,
      String actorRole,
      String action,
      String comment) {}

  @PostMapping("/{id}/decisions")
  public Map<String, Object> decide(
      @PathVariable("id") UUID requestId,
      @RequestBody DecisionPayload payload,
      @RequestHeader(value = "X-Correlation-ID", defaultValue = "cib-correlation") String correlationId) {
    return engine.recordDecision(new CentralApprovalEngineService.DecisionCommand(
        payload.corporateId(),
        requestId,
        payload.actorSubjectId(),
        payload.actorName(),
        payload.actorRole(),
        payload.action(),
        payload.comment() != null ? payload.comment() : "",
        correlationId));
  }

  @PostMapping("/sweep-expired")
  public Map<String, Object> sweepExpired() {
    return Map.of("expiredCount", engine.sweepExpiredApprovals());
  }
}
