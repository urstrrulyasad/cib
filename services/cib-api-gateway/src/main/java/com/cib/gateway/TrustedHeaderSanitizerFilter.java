package com.cib.gateway;

import java.util.Set;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-001 & REQ-P1-004: Strips spoofable internal trust headers at the edge
 * before forwarding traffic to the confidential Channel BFF.
 */
@Component
public class TrustedHeaderSanitizerFilter implements GlobalFilter, Ordered {

  private static final Set<String> STRIPPED_INTERNAL_HEADERS = Set.of(
      "X-Internal-Subject",
      "X-Internal-Roles",
      "X-Upstream-Override",
      "X-Forwarded-Host"
  );

  @Override
  public int getOrder() {
    return -40;
  }

  @Override
  public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
    ServerHttpRequest sanitized = exchange.getRequest()
        .mutate()
        .headers(headers -> STRIPPED_INTERNAL_HEADERS.forEach(headers::remove))
        .build();
    return chain.filter(exchange.mutate().request(sanitized).build());
  }
}
