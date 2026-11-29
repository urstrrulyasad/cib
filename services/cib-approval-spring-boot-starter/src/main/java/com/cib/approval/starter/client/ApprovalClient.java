package com.cib.approval.starter.client;

import com.cib.approval.starter.ApprovalProperties;
import java.math.BigDecimal;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

public class ApprovalClient {

  private final RestClient restClient;
  private final ApprovalProperties properties;

  public ApprovalClient(ApprovalProperties properties) {
    this.properties = properties;
    SimpleClientHttpRequestFactory rf = new SimpleClientHttpRequestFactory();
    rf.setConnectTimeout(Duration.ofMillis(properties.getTimeoutMs()));
    rf.setReadTimeout(Duration.ofMillis(properties.getTimeoutMs()));
    this.restClient = RestClient.builder()
        .baseUrl(properties.getBaseUrl())
        .requestFactory(rf)
        .build();
  }

  public record ApprovalSubmissionRequest(
      UUID corporateId,
      String domain,
      String actionType,
      String entityId,
      String summary,
      BigDecimal amount,
      String currency,
      String sourceAccountId,
      String payloadHash,
      UUID makerSubjectId,
      String makerName,
      Map<String, Object> aiRiskDossier) {}

  public record ApprovalSubmissionResponse(
      String approvalId,
      String status,
      String policyId,
      String policyName,
      int currentStageOrder) {}

  public ApprovalSubmissionResponse submit(
      ApprovalSubmissionRequest request,
      String correlationId,
      String idempotencyKey) {
    try {
      ApprovalSubmissionResponse response = restClient.post()
          .uri("/internal/v1/approvals")
          .contentType(MediaType.APPLICATION_JSON)
          .header("X-Correlation-ID", correlationId)
          .header("Idempotency-Key", idempotencyKey)
          .header("X-Corporate-ID", request.corporateId().toString())
          .header("X-Subject-ID", request.makerSubjectId().toString())
          .body(request)
          .retrieve()
          .body(ApprovalSubmissionResponse.class);
      if (response == null) {
        throw new IllegalStateException("Empty response from central approval service");
      }
      return response;
    } catch (Exception ex) {
      if (properties.isFailClosed()) {
        throw new IllegalStateException("Central approval service unreachable in fail-closed mode", ex);
      }
      throw ex;
    }
  }
}
