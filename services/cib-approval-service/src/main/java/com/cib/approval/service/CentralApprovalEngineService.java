package com.cib.approval.service;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

@Service
public class CentralApprovalEngineService {

  private final JdbcTemplate jdbc;
  private final ObjectMapper objectMapper;
  private final byte[] signingSecret;

  public CentralApprovalEngineService(
      JdbcTemplate jdbc,
      ObjectMapper objectMapper,
      @Value("${cib.approval.signing-secret:}") String configuredSecret) {
    this.jdbc = jdbc;
    this.objectMapper = objectMapper;
    if (configuredSecret != null && !configuredSecret.isBlank()) {
      this.signingSecret = configuredSecret.getBytes(StandardCharsets.UTF_8);
    } else {
      byte[] ephemeral = new byte[32];
      new SecureRandom().nextBytes(ephemeral);
      this.signingSecret = ephemeral;
    }
  }

  public record StagePolicy(int stageOrder, String stageName, String requiredRole, int minQuorum) {}

  public record SubmitRequest(
      UUID corporateId,
      String domain,
      String actionType,
      String entityId,
      String summary,
      BigDecimal amount,
      String currency,
      BigDecimal amountUsdEq,
      String sourceAccountId,
      String payloadHash,
      UUID makerSubjectId,
      String makerName,
      Map<String, Object> aiRiskDossier) {}

  public record DecisionCommand(
      UUID corporateId,
      UUID requestId,
      UUID actorSubjectId,
      String actorName,
      String actorRole,
      String action,
      String comment,
      String correlationId) {}

  @Transactional
  public Map<String, Object> submitApproval(SubmitRequest cmd, String idempotencyKey) {
    List<Map<String, Object>> existing = jdbc.queryForList(
        "SELECT id, status, policy_id, policy_name, current_stage_order, sla_expires_at "
            + "FROM cib_authorization.approval_requests WHERE corporate_id = ? AND idempotency_key = ?",
        cmd.corporateId(), idempotencyKey);
    if (!existing.isEmpty()) {
      return existing.getFirst();
    }

    List<Map<String, Object>> policies = jdbc.queryForList(
        "SELECT id, name, stages_json, sla_minutes FROM cib_authorization.approval_policies "
            + "WHERE corporate_id = ? AND active = TRUE "
            + "AND (domain = ? OR domain = 'ALL') "
            + "AND (action_type IS NULL OR action_type = ?) "
            + "AND (currency IS NULL OR currency = ?) "
            + "AND (source_account_id IS NULL OR source_account_id = ?) "
            + "AND min_amount <= ? AND (max_amount IS NULL OR max_amount >= ?) "
            + "ORDER BY (source_account_id IS NOT NULL) DESC, (currency IS NOT NULL) DESC, "
            + "(action_type IS NOT NULL) DESC, (domain = ?) DESC, min_amount DESC LIMIT 1",
        cmd.corporateId(), cmd.domain(), cmd.actionType(), cmd.currency(),
        cmd.sourceAccountId(), cmd.amountUsdEq(), cmd.amountUsdEq(), cmd.domain());

    UUID policyId = UUID.randomUUID();
    String policyName = "Default Dual Control";
    int slaMinutes = 1440;
    List<StagePolicy> stages = List.of(new StagePolicy(1, "Checker Sign-off", "CHECKER", 1));

    if (!policies.isEmpty()) {
      Map<String, Object> matched = policies.getFirst();
      policyId = (UUID) matched.get("id");
      policyName = String.valueOf(matched.get("name"));
      slaMinutes = ((Number) matched.get("sla_minutes")).intValue();
      try {
        stages = objectMapper.readValue(
            String.valueOf(matched.get("stages_json")),
            new TypeReference<List<StagePolicy>>() {});
      } catch (Exception ex) {
        throw new IllegalStateException("Corrupt policy stages snapshot", ex);
      }
    }

    UUID requestId = UUID.randomUUID();
    Instant expiresAt = Instant.now().plus(slaMinutes, ChronoUnit.MINUTES);
    String snapshotJson;
    String dossierJson;
    try {
      snapshotJson = objectMapper.writeValueAsString(stages);
      dossierJson = cmd.aiRiskDossier() != null ? objectMapper.writeValueAsString(cmd.aiRiskDossier()) : null;
    } catch (Exception ex) {
      throw new IllegalStateException("Failed to serialize approval request snapshot", ex);
    }

    jdbc.update(
        "INSERT INTO cib_authorization.approval_requests "
            + "(id, corporate_id, idempotency_key, domain, action_type, entity_id, summary, amount, currency, "
            + "amount_usd_eq, source_account_id, payload_hash, policy_id, policy_name, policy_snapshot_json, "
            + "ai_risk_dossier_json, current_stage_order, status, maker_subject_id, maker_name, sla_expires_at) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, 1, 'IN_REVIEW', ?, ?, ?)",
        requestId, cmd.corporateId(), idempotencyKey, cmd.domain(), cmd.actionType(), cmd.entityId(),
        cmd.summary(), cmd.amount(), cmd.currency(), cmd.amountUsdEq(), cmd.sourceAccountId(),
        cmd.payloadHash(), policyId, policyName, snapshotJson, dossierJson,
        cmd.makerSubjectId(), cmd.makerName(), Timestamp.from(expiresAt));

    for (StagePolicy st : stages) {
      jdbc.update(
          "INSERT INTO cib_authorization.approval_stages "
              + "(id, request_id, stage_order, stage_name, required_role, min_quorum) "
              + "VALUES (?, ?, ?, ?, ?, ?)",
          UUID.randomUUID(), requestId, st.stageOrder(), st.stageName(), st.requiredRole(), st.minQuorum());
    }

    return Map.of(
        "approvalId", requestId.toString(),
        "status", "IN_REVIEW",
        "policyId", policyId.toString(),
        "policyName", policyName,
        "currentStageOrder", 1,
        "slaExpiresAt", expiresAt.toString());
  }

  @Transactional
  public Map<String, Object> recordDecision(DecisionCommand cmd) {
    List<Map<String, Object>> reqRows = jdbc.queryForList(
        "SELECT * FROM cib_authorization.approval_requests WHERE id = ? AND corporate_id = ? FOR UPDATE",
        cmd.requestId(), cmd.corporateId());
    if (reqRows.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Approval request not found");
    }

    Map<String, Object> req = reqRows.getFirst();
    String status = String.valueOf(req.get("status"));
    UUID makerSubjectId = (UUID) req.get("maker_subject_id");
    int currentStageOrder = ((Number) req.get("current_stage_order")).intValue();

    // REQ-P4-007: Idempotent replay vs 409 Conflict
    List<Map<String, Object>> priorByActor = jdbc.queryForList(
        "SELECT action, stage_order FROM cib_authorization.approval_decisions "
            + "WHERE request_id = ? AND actor_subject_id = ?",
        cmd.requestId(), cmd.actorSubjectId());
    if (!priorByActor.isEmpty()) {
      String prevAction = String.valueOf(priorByActor.getFirst().get("action"));
      int prevStage = ((Number) priorByActor.getFirst().get("stage_order")).intValue();
      if (prevAction.equals(cmd.action()) && prevStage == currentStageOrder) {
        return Map.of("approvalId", cmd.requestId().toString(), "status", status, "idempotentReplay", true);
      }
      throw new ResponseStatusException(
          HttpStatus.CONFLICT, "Conflicting or multi-stage decision by same actor rejected");
    }

    if (!"IN_REVIEW".equals(status)) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Approval request is already " + status);
    }

    // REQ-P4-006: SLA expiry guard
    Instant slaExpiresAt = ((Timestamp) req.get("sla_expires_at")).toInstant();
    if (Instant.now().isAfter(slaExpiresAt)) {
      jdbc.update(
          "UPDATE cib_authorization.approval_requests SET status = 'EXPIRED', updated_at = NOW() WHERE id = ?",
          cmd.requestId());
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Approval request exceeded SLA window and expired");
    }

    // REQ-P4-003: Hard Maker != Checker enforcement
    if (makerSubjectId.equals(cmd.actorSubjectId())) {
      throw new ResponseStatusException(
          HttpStatus.CONFLICT, "Separation of duties violation: Maker cannot approve or reject own instruction");
    }

    List<Map<String, Object>> stageRows = jdbc.queryForList(
        "SELECT * FROM cib_authorization.approval_stages WHERE request_id = ? AND stage_order = ? FOR UPDATE",
        cmd.requestId(), currentStageOrder);
    if (stageRows.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Invalid stage configuration");
    }

    Map<String, Object> stage = stageRows.getFirst();
    int minQuorum = ((Number) stage.get("min_quorum")).intValue();
    int approvedCount = ((Number) stage.get("approved_count")).intValue();

    jdbc.update(
        "INSERT INTO cib_authorization.approval_decisions "
            + "(id, request_id, corporate_id, stage_order, maker_subject_id, actor_subject_id, "
            + "actor_name, actor_role, action, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        UUID.randomUUID(), cmd.requestId(), cmd.corporateId(), currentStageOrder, makerSubjectId,
        cmd.actorSubjectId(), cmd.actorName(), cmd.actorRole(), cmd.action(), cmd.comment());

    if ("REJECT".equals(cmd.action())) {
      return finalizeOutcome(req, "REJECTED", cmd.correlationId());
    }

    int nextCount = approvedCount + 1;
    if (nextCount < minQuorum) {
      jdbc.update(
          "UPDATE cib_authorization.approval_stages SET approved_count = ? WHERE id = ?",
          nextCount, stage.get("id"));
      return Map.of(
          "approvalId", cmd.requestId().toString(),
          "status", "IN_REVIEW",
          "currentStageOrder", currentStageOrder,
          "quorumProgress", nextCount + "/" + minQuorum);
    }

    jdbc.update(
        "UPDATE cib_authorization.approval_stages SET approved_count = ?, completed = TRUE WHERE id = ?",
        nextCount, stage.get("id"));

    List<Map<String, Object>> nextStages = jdbc.queryForList(
        "SELECT stage_order FROM cib_authorization.approval_stages "
            + "WHERE request_id = ? AND stage_order > ? ORDER BY stage_order ASC LIMIT 1",
        cmd.requestId(), currentStageOrder);

    if (!nextStages.isEmpty()) {
      int nextOrder = ((Number) nextStages.getFirst().get("stage_order")).intValue();
      jdbc.update(
          "UPDATE cib_authorization.approval_requests SET current_stage_order = ?, updated_at = NOW() WHERE id = ?",
          nextOrder, cmd.requestId());
      return Map.of(
          "approvalId", cmd.requestId().toString(),
          "status", "IN_REVIEW",
          "currentStageOrder", nextOrder);
    }

    return finalizeOutcome(req, "APPROVED", cmd.correlationId());
  }

  private Map<String, Object> finalizeOutcome(
      Map<String, Object> req,
      String outcome,
      String correlationId) {
    UUID requestId = (UUID) req.get("id");
    UUID corporateId = (UUID) req.get("corporate_id");
    String domain = String.valueOf(req.get("domain"));
    String entityId = String.valueOf(req.get("entity_id"));
    String payloadHash = String.valueOf(req.get("payload_hash")).trim();

    String message = String.join("|",
        requestId.toString(), corporateId.toString(), domain, entityId, outcome, payloadHash);
    String signature = signHmacSha256(message);

    jdbc.update(
        "UPDATE cib_authorization.approval_requests SET status = ?, decision_signature = ?, updated_at = NOW() WHERE id = ?",
        outcome, signature, requestId);

    String outboxJson;
    try {
      outboxJson = objectMapper.writeValueAsString(Map.of(
          "approvalId", requestId.toString(),
          "corporateId", corporateId.toString(),
          "domain", domain,
          "entityId", entityId,
          "outcome", outcome,
          "payloadHash", payloadHash,
          "signature", signature));
    } catch (Exception ex) {
      throw new IllegalStateException("Failed to serialize approval outbox payload", ex);
    }

    jdbc.update(
        "INSERT INTO cib_authorization.approval_outbox "
            + "(id, corporate_id, aggregate_id, domain, entity_id, outcome, payload_hash, signature, payload_json, correlation_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)",
        UUID.randomUUID(), corporateId, requestId, domain, entityId, outcome, payloadHash,
        signature, outboxJson, correlationId);

    return Map.of(
        "approvalId", requestId.toString(),
        "status", outcome,
        "decisionSignature", signature,
        "payloadHash", payloadHash);
  }

  @Scheduled(fixedDelayString = "60000")
  @Transactional
  public int sweepExpiredApprovals() {
    return jdbc.update(
        "UPDATE cib_authorization.approval_requests SET status = 'EXPIRED', updated_at = NOW() "
            + "WHERE status = 'IN_REVIEW' AND sla_expires_at < NOW()");
  }

  private String signHmacSha256(String message) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(signingSecret, "HmacSHA256"));
      return HexFormat.of().formatHex(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception ex) {
      throw new IllegalStateException("Failed to sign approval outcome", ex);
    }
  }
}
