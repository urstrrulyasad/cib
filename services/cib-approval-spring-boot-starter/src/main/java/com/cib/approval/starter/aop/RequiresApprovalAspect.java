package com.cib.approval.starter.aop;

import com.cib.approval.starter.annotation.RequiresApproval;
import com.cib.approval.starter.client.ApprovalClient;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import jakarta.servlet.http.HttpServletRequest;
import java.lang.reflect.Method;
import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

@Aspect
public class RequiresApprovalAspect {

  private final ApprovalClient approvalClient;
  private final CanonicalPayloadHasher payloadHasher;

  public RequiresApprovalAspect(ApprovalClient approvalClient, CanonicalPayloadHasher payloadHasher) {
    this.approvalClient = approvalClient;
    this.payloadHasher = payloadHasher;
  }

  @Around("@annotation(requiresApproval)")
  public Object intercept(ProceedingJoinPoint pjp, RequiresApproval requiresApproval) throws Throwable {
    HttpServletRequest req = currentRequest();
    String roleHeader = req != null ? req.getHeader("X-Actor-Role") : "";
    if (roleHeader == null
        || (!roleHeader.contains("MAKER")
            && !roleHeader.contains("TREASURER")
            && !roleHeader.contains("CORP_ADMIN"))) {
      throw new AccessDeniedException("MAKER, TREASURER, or CORP_ADMIN entitlement required to initiate governed commands");
    }

    Object result = pjp.proceed();
    Object commandArg = pjp.getArgs().length > 0 ? pjp.getArgs()[0] : result;
    String entityId = extractStringField(result, requiresApproval.entityIdField(),
        extractStringField(commandArg, requiresApproval.entityIdField(), UUID.randomUUID().toString()));
    BigDecimal amount = extractDecimalField(commandArg, requiresApproval.amountField(), BigDecimal.ZERO);
    String currency = extractStringField(commandArg, requiresApproval.currencyField(), "USD");
    String sourceAccountId = extractStringField(commandArg, "fromAccountId", null);

    UUID corporateId = parseUuidHeader(req, "X-Corporate-ID");
    UUID subjectId = parseUuidHeader(req, "X-Subject-ID");
    String actorName = req != null && req.getHeader("X-Actor-Name") != null
        ? req.getHeader("X-Actor-Name") : "Authenticated Maker";
    String correlationId = req != null && req.getHeader("X-Correlation-ID") != null
        ? req.getHeader("X-Correlation-ID") : UUID.randomUUID().toString();
    String idempotencyKey = req != null && req.getHeader("Idempotency-Key") != null
        ? req.getHeader("Idempotency-Key") : entityId;

    String payloadHash = payloadHasher.sha256Hex(commandArg != null ? commandArg : Map.of("entityId", entityId));
    approvalClient.submit(
        new ApprovalClient.ApprovalSubmissionRequest(
            corporateId,
            requiresApproval.domain(),
            requiresApproval.action(),
            entityId,
            requiresApproval.domain() + " " + requiresApproval.action() + " (" + entityId + ")",
            amount,
            currency,
            sourceAccountId,
            payloadHash,
            subjectId,
            actorName,
            Map.of()),
        correlationId,
        idempotencyKey);

    return result;
  }

  private static HttpServletRequest currentRequest() {
    if (RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs) {
      return attrs.getRequest();
    }
    return null;
  }

  private static UUID parseUuidHeader(HttpServletRequest req, String name) {
    String raw = req != null ? req.getHeader(name) : null;
    if (raw != null && !raw.isBlank()) {
      try {
        return UUID.fromString(raw.trim());
      } catch (IllegalArgumentException ignored) {
      }
    }
    return UUID.randomUUID();
  }

  private static String extractStringField(Object target, String fieldName, String fallback) {
    Object val = extractProperty(target, fieldName);
    return val != null ? String.valueOf(val) : fallback;
  }

  private static BigDecimal extractDecimalField(Object target, String fieldName, BigDecimal fallback) {
    Object val = extractProperty(target, fieldName);
    if (val instanceof BigDecimal bd) return bd;
    if (val instanceof Number n) return BigDecimal.valueOf(n.doubleValue());
    return fallback;
  }

  private static Object extractProperty(Object target, String fieldName) {
    if (target == null || fieldName == null || fieldName.isBlank()) return null;
    if (target instanceof Map<?, ?> map) {
      return map.get(fieldName);
    }
    String getter = "get" + Character.toUpperCase(fieldName.charAt(0)) + fieldName.substring(1);
    for (String candidate : new String[] { fieldName, getter }) {
      try {
        Method m = target.getClass().getMethod(candidate);
        return m.invoke(target);
      } catch (Exception ignored) {
      }
    }
    return null;
  }
}
