package com.cib.platform.web;

import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import tools.jackson.databind.ObjectMapper;

@AutoConfiguration
public class PlatformWebAutoConfiguration {

  @Bean
  @ConditionalOnMissingBean
  public CorrelationContextWebFilter correlationContextWebFilter() {
    return new CorrelationContextWebFilter();
  }

  @Bean
  @ConditionalOnMissingBean
  public BoundedPayloadWebFilter boundedPayloadWebFilter() {
    return new BoundedPayloadWebFilter();
  }

  @Bean
  @ConditionalOnMissingBean
  public SecurityHeadersWebFilter securityHeadersWebFilter() {
    return new SecurityHeadersWebFilter();
  }

  @Bean
  @ConditionalOnMissingBean
  public ZeroPiiAccessLogFilter zeroPiiAccessLogFilter() {
    return new ZeroPiiAccessLogFilter();
  }

  @Bean
  @ConditionalOnMissingBean
  public ReactiveProblemExceptionHandler reactiveProblemExceptionHandler(ObjectMapper objectMapper) {
    return new ReactiveProblemExceptionHandler(objectMapper);
  }
}
