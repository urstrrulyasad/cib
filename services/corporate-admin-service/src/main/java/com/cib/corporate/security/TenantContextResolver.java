package com.cib.corporate.security;

import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/**
 * REQ-P3-006 & REQ-P3-007:
 * Server-resolved tenant context. Rejects cross-tenant target overrides and suspended memberships fail-closed.
 */
@Component
public class TenantContextResolver {

  public record ResolvedMembership(
      UUID corporateId,
      UUID memberId,
      UUID subjectId,
      String roleCode,
      java.math.BigDecimal approvalLimitUsd) {}

  private final JdbcTemplate jdbc;

  public TenantContextResolver(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  public ResolvedMembership resolve(UUID subjectId, UUID requestedCorporateId) {
    var rows = jdbc.query(
        """
        SELECT m.id AS member_id, m.corporate_id, m.subject_id, m.role_code,
               m.approval_limit_usd, m.status AS member_status,
               c.status AS corp_status,
               COALESCE(es.revoked, FALSE) AS snapshot_revoked
          FROM cib_corporate.corporate_members m
          JOIN cib_corporate.corporates c ON c.id = m.corporate_id
          LEFT JOIN cib_corporate.entitlement_snapshots es
            ON es.corporate_id = m.corporate_id AND es.member_id = m.id
         WHERE m.subject_id = ? AND m.corporate_id = ?
        """,
        (rs, i) -> new Object[] {
          UUID.fromString(rs.getString("member_id")),
          UUID.fromString(rs.getString("corporate_id")),
          UUID.fromString(rs.getString("subject_id")),
          rs.getString("role_code"),
          rs.getBigDecimal("approval_limit_usd"),
          rs.getString("member_status"),
          rs.getString("corp_status"),
          rs.getBoolean("snapshot_revoked")
        },
        subjectId,
        requestedCorporateId);

    if (rows.isEmpty()) {
      // Non-enumerating error so callers cannot probe foreign corporate IDs
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Corporate workspace unavailable");
    }

    Object[] row = rows.getFirst();
    String memberStatus = (String) row[5];
    String corpStatus = (String) row[6];
    boolean snapshotRevoked = (boolean) row[7];

    if (!"ACTIVE".equals(memberStatus) || !"ACTIVE".equals(corpStatus) || snapshotRevoked) {
      throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Corporate membership or entity suspended");
    }

    return new ResolvedMembership(
        (UUID) row[1],
        (UUID) row[0],
        (UUID) row[2],
        (String) row[3],
        (java.math.BigDecimal) row[4]);
  }
}
