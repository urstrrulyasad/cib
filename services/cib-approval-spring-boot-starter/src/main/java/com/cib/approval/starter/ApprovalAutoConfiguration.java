package com.cib.approval.starter;

import com.cib.approval.starter.aop.RequiresApprovalAspect;
import com.cib.approval.starter.callback.ApprovalCallbackController;
import com.cib.approval.starter.client.ApprovalClient;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.util.List;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;

@AutoConfiguration
@EnableConfigurationProperties(ApprovalProperties.class)
public class ApprovalAutoConfiguration {

  @Bean
  @ConditionalOnMissingBean
  public CanonicalPayloadHasher canonicalPayloadHasher() {
    return new CanonicalPayloadHasher();
  }

  @Bean
  @ConditionalOnMissingBean
  public ApprovalClient approvalClient(ApprovalProperties properties) {
    return new ApprovalClient(properties);
  }

  @Bean
  @ConditionalOnMissingBean
  public RequiresApprovalAspect requiresApprovalAspect(
      ApprovalClient approvalClient,
      CanonicalPayloadHasher canonicalPayloadHasher) {
    return new RequiresApprovalAspect(approvalClient, canonicalPayloadHasher);
  }

  @Bean
  @ConditionalOnMissingBean
  public ApprovalCallbackController approvalCallbackController(
      ApprovalProperties properties,
      CanonicalPayloadHasher canonicalPayloadHasher,
      List<ApprovalDecisionHandler> handlers) {
    return new ApprovalCallbackController(properties, canonicalPayloadHasher, handlers);
  }
}
