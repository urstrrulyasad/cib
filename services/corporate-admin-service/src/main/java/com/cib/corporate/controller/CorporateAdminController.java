package com.cib.corporate.controller;

import com.cib.corporate.security.TenantContextResolver;
import com.cib.corporate.service.CorporateGovernanceService;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/cib/v1/admin")
public class CorporateAdminController {

  private final TenantContextResolver tenantResolver;
  private final CorporateGovernanceService governanceService;

  public CorporateAdminController(
      TenantContextResolver tenantResolver,
      CorporateGovernanceService governanceService) {
    this.tenantResolver = tenantResolver;
    this.governanceService = governanceService;
  }

  @GetMapping("/features")
  public Map<String, Object> listFeatureFlags(
      @RequestHeader("X-Subject-ID") UUID subjectId,
      @RequestHeader("X-Corporate-ID") UUID corporateId) {
    var ctx = tenantResolver.resolve(subjectId, corporateId);
    List<Map<String, Object>> flags = governanceService.listFeatureFlags(ctx.corporateId());
    return Map.of("corporateId", ctx.corporateId(), "featureFlags", flags);
  }

  @PutMapping("/features/{featureKey}")
  public Map<String, Object> updateFeatureFlag(
      @RequestHeader("X-Subject-ID") UUID subjectId,
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestHeader(value = "X-Correlation-ID", defaultValue = "") String correlationId,
      @PathVariable String featureKey,
      @RequestBody Map<String, Object> body) {
    var ctx = tenantResolver.resolve(subjectId, corporateId);
    requireAdmin(ctx);
    boolean enabled = Boolean.TRUE.equals(body.get("enabled"));
    return governanceService.updateFeatureFlag(
        ctx.corporateId(), ctx.subjectId(), featureKey, enabled, correlationId);
  }

  @PatchMapping("/departments/{departmentId}/parent")
  public Map<String, Object> reparentDepartment(
      @RequestHeader("X-Subject-ID") UUID subjectId,
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestHeader(value = "X-Correlation-ID", defaultValue = "") String correlationId,
      @PathVariable UUID departmentId,
      @RequestBody Map<String, String> body) {
    var ctx = tenantResolver.resolve(subjectId, corporateId);
    requireAdmin(ctx);
    String parentRaw = body.get("parentDepartmentId");
    UUID parentId = (parentRaw == null || parentRaw.isBlank()) ? null : UUID.fromString(parentRaw);
    return governanceService.reparentDepartment(ctx.corporateId(), departmentId, parentId, correlationId);
  }

  @PostMapping("/departments/{departmentId}/deactivate")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void deactivateDepartment(
      @RequestHeader("X-Subject-ID") UUID subjectId,
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestHeader(value = "X-Correlation-ID", defaultValue = "") String correlationId,
      @PathVariable UUID departmentId) {
    var ctx = tenantResolver.resolve(subjectId, corporateId);
    requireAdmin(ctx);
    governanceService.deactivateDepartment(ctx.corporateId(), departmentId, correlationId);
  }

  @PatchMapping("/members/{memberId}/limit")
  @ResponseStatus(HttpStatus.ACCEPTED)
  public Map<String, Object> stageLimitUpdate(
      @RequestHeader("X-Subject-ID") UUID subjectId,
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestHeader(value = "X-Correlation-ID", defaultValue = "") String correlationId,
      @PathVariable UUID memberId,
      @RequestBody Map<String, Object> body) {
    var ctx = tenantResolver.resolve(subjectId, corporateId);
    requireAdmin(ctx);
    BigDecimal limit = new BigDecimal(String.valueOf(body.getOrDefault("approvalLimitUsd", "0")));
    return governanceService.stageMemberLimitUpdate(
        ctx.corporateId(), ctx.subjectId(), memberId, limit, correlationId);
  }

  private static void requireAdmin(TenantContextResolver.ResolvedMembership ctx) {
    if (!"CORP_ADMIN".equals(ctx.roleCode()) && !"TREASURER".equals(ctx.roleCode())) {
      throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Corporate Admin or Treasurer role required");
    }
  }
}
