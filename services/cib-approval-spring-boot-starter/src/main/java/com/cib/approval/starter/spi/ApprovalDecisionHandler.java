package com.cib.approval.starter.spi;

public interface ApprovalDecisionHandler {
  String supportedDomain();
  String loadLocalPayloadHash(String corporateId, String entityId);
  void onApproved(ApprovalDecisionEvent event);
  void onRejected(ApprovalDecisionEvent event);
}
