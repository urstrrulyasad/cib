package com.cib.approval.starter.spi;

import java.time.Instant;
import java.util.UUID;

public record ApprovalDecisionEvent(
    String approvalId,
    UUID corporateId,
    String domain,
    String action,
    String entityId,
    String outcome,
    String payloadHash,
    String actorSubjectId,
    String signature,
    Instant decidedAt) {}
