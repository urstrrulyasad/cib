package com.cib.corporate.service;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class CorporateGovernanceService {

  private final JdbcTemplate jdbc;

  public CorporateGovernanceService(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  /**
   * REQ-P3-002: Validates department parent updates against circular loops (409 Conflict).
   */
  @Transactional
  public Map<String, Object> reparentDepartment(
      UUID corporateId, UUID departmentId, UUID newParentId, String correlationId) {
    if (Objects.equals(departmentId, newParentId)) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Circular department parent assignment is prohibited");
    }

    if (newParentId != null) {
      UUID cursor = newParentId;
      int guard = 0;
      while (cursor != null && guard++ < 64) {
        if (Objects.equals(cursor, departmentId)) {
          throw new ResponseStatusException(
              HttpStatus.CONFLICT,
              "Circular department hierarchy detected: target parent descends from this department");
        }
        List<UUID> parentRows = jdbc.query(
            "SELECT parent_department_id FROM cib_corporate.departments WHERE id = ? AND corporate_id = ?",
            (rs, i) -> {
              String val = rs.getString(1);
              return val == null ? null : UUID.fromString(val);
            },
            cursor,
            corporateId);
        if (parentRows.isEmpty()) {
          throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Target parent department not found");
        }
        cursor = parentRows.getFirst();
      }
    }

    int updated = jdbc.update(
        """
        UPDATE cib_corporate.departments
           SET parent_department_id = ?, version = version + 1, updated_at = NOW()
         WHERE id = ? AND corporate_id = ?
        """,
        newParentId,
        departmentId,
        corporateId);
    if (updated == 0) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Department not found");
    }

    writeOutbox(
        corporateId,
        "DEPARTMENT",
        departmentId.toString(),
        "CorporateUpdated",
        "{\"action\":\"DEPARTMENT_REPARENTED\",\"departmentId\":\"" + departmentId + "\"}",
        correlationId);

    return Map.of("departmentId", departmentId, "parentDepartmentId", String.valueOf(newParentId));
  }

  /**
   * REQ-P3-002: Cascading deactivation guard preventing disabling departments with active children or members.
   */
  @Transactional
  public void deactivateDepartment(UUID corporateId, UUID departmentId, String correlationId) {
    Integer childCount = jdbc.queryForObject(
        "SELECT COUNT(*) FROM cib_corporate.departments WHERE corporate_id = ? AND parent_department_id = ? AND status = 'ACTIVE'",
        Integer.class,
        corporateId,
        departmentId);
    if (childCount != null && childCount > 0) {
      throw new ResponseStatusException(
          HttpStatus.CONFLICT,
          "Cannot deactivate department while active child departments remain");
    }

    Integer memberCount = jdbc.queryForObject(
        "SELECT COUNT(*) FROM cib_corporate.corporate_members WHERE corporate_id = ? AND department_id = ? AND status = 'ACTIVE'",
        Integer.class,
        corporateId,
        departmentId);
    if (memberCount != null && memberCount > 0) {
      throw new ResponseStatusException(
          HttpStatus.CONFLICT,
          "Cannot deactivate department while active corporate members are assigned");
    }

    jdbc.update(
        "UPDATE cib_corporate.departments SET status = 'INACTIVE', version = version + 1, updated_at = NOW() WHERE id = ? AND corporate_id = ?",
        departmentId,
        corporateId);

    writeOutbox(
        corporateId,
        "DEPARTMENT",
        departmentId.toString(),
        "CorporateUpdated",
        "{\"action\":\"DEPARTMENT_DEACTIVATED\",\"departmentId\":\"" + departmentId + "\"}",
        correlationId);
  }

  /**
   * REQ-P3-005: Dual-Control Admin Mutation — creates PENDING_APPROVAL task rather than applying immediately.
   */
  @Transactional
  public Map<String, Object> stageMemberLimitUpdate(
      UUID corporateId,
      UUID makerSubjectId,
      UUID memberId,
      BigDecimal requestedLimitUsd,
      String correlationId) {
    if (requestedLimitUsd.compareTo(BigDecimal.ZERO) < 0) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Approval limit cannot be negative");
    }

    String payloadJson =
        "{\"memberId\":\"" + memberId + "\",\"approvalLimitUsd\":" + requestedLimitUsd.toPlainString() + "}";
    String payloadHash = sha256Hex(payloadJson);
    UUID mutationId = UUID.randomUUID();
    String approvalRequestId = "apr-" + UUID.randomUUID().toString().substring(0, 8);

    jdbc.update(
        """
        INSERT INTO cib_corporate.pending_admin_mutations
          (id, corporate_id, mutation_type, target_id, payload_json, payload_hash, approval_request_id, maker_subject_id, status)
        VALUES (?, ?, 'UPDATE_MEMBER', ?, ?::jsonb, ?, ?, ?, 'PENDING_APPROVAL')
        """,
        mutationId,
        corporateId,
        memberId.toString(),
        payloadJson,
        payloadHash,
        approvalRequestId,
        makerSubjectId);

    return Map.of(
        "mutationId", mutationId,
        "approvalRequestId", approvalRequestId,
        "status", "PENDING_APPROVAL",
        "payloadHash", payloadHash);
  }

  /**
   * REQ-P3-007 & REQ-P3-008: Instant Suspension Propagation + Transactional Outbox event emission.
   */
  @Transactional
  public void applyMemberSuspension(
      UUID corporateId, UUID memberId, String correlationId) {
    jdbc.update(
        "UPDATE cib_corporate.corporate_members SET status = 'SUSPENDED', version = version + 1, updated_at = NOW() WHERE id = ? AND corporate_id = ?",
        memberId,
        corporateId);

    jdbc.update(
        """
        INSERT INTO cib_corporate.entitlement_snapshots (corporate_id, member_id, snapshot_version, revoked, updated_at)
        VALUES (?, ?, 1, TRUE, NOW())
        ON CONFLICT (corporate_id, member_id)
        DO UPDATE SET snapshot_version = cib_corporate.entitlement_snapshots.snapshot_version + 1,
                      revoked = TRUE,
                      updated_at = NOW()
        """,
        corporateId,
        memberId);

    writeOutbox(
        corporateId,
        "MEMBER_ENTITLEMENT",
        memberId.toString(),
        "EntitlementChanged",
        "{\"action\":\"MEMBER_SUSPENDED\",\"memberId\":\"" + memberId + "\"}",
        correlationId);
  }

  /**
   * Lists DB-persisted menu & feature flags scoped to a corporate entity.
   */
  public List<Map<String, Object>> listFeatureFlags(UUID corporateId) {
    return jdbc.queryForList(
        """
        SELECT feature_key AS "featureKey",
               menu_key AS "menuKey",
               category,
               display_name AS "displayName",
               description,
               parent_feature_key AS "parentFeatureKey",
               enabled,
               core_required AS "coreRequired",
               updated_at AS "updatedAt"
          FROM cib_corporate.corporate_feature_flags
         WHERE corporate_id = ?
         ORDER BY feature_key
        """,
        corporateId);
  }

  /**
   * Persists corporate menu/feature enablement flag and emits transactional outbox event.
   */
  @Transactional
  public Map<String, Object> updateFeatureFlag(
      UUID corporateId,
      UUID actorSubjectId,
      String featureKey,
      boolean enabled,
      String correlationId) {
    Integer updated = jdbc.update(
        """
        UPDATE cib_corporate.corporate_feature_flags
           SET enabled = CASE WHEN core_required THEN TRUE ELSE ? END,
               updated_by_subject_id = ?,
               updated_at = NOW()
         WHERE corporate_id = ? AND feature_key = ?
        """,
        enabled,
        actorSubjectId,
        corporateId,
        featureKey);
    if (updated == null || updated == 0) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Feature flag not found for corporate");
    }

    writeOutbox(
        corporateId,
        "CORPORATE_FEATURE_FLAG",
        featureKey,
        "CorporateUpdated",
        "{\"action\":\"FEATURE_FLAG_UPDATED\",\"featureKey\":\"" + featureKey + "\",\"enabled\":" + enabled + "}",
        correlationId);

    return Map.of("corporateId", corporateId, "featureKey", featureKey, "enabled", enabled);
  }

  private void writeOutbox(
      UUID corporateId,
      String aggregateType,
      String aggregateId,
      String eventType,
      String payloadJson,
      String correlationId) {
    jdbc.update(
        """
        INSERT INTO cib_corporate.outbox_events
          (id, corporate_id, aggregate_type, aggregate_id, event_type, event_version, payload_json, correlation_id)
        VALUES (?, ?, ?, ?, ?, 1, ?::jsonb, ?)
        """,
        UUID.randomUUID(),
        corporateId,
        aggregateType,
        aggregateId,
        eventType,
        payloadJson,
        correlationId);
  }

  private static String sha256Hex(String input) {
    try {
      byte[] digest = MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(digest);
    } catch (Exception ex) {
      throw new IllegalStateException("SHA-256 unavailable", ex);
    }
  }
}
