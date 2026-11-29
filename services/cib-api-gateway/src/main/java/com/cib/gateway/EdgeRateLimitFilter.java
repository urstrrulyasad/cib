package com.cib.gateway;

import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-001: Edge token-bucket rate limiter protecting internal BFF and AI endpoints.
 */
@Component
public class EdgeRateLimitFilter implements GlobalFilter, Ordered {

  private static final int STANDARD_LIMIT_PER_MIN = 180;
  private static final int AI_LIMIT_PER_MIN = 40;
  private final Map<String, WindowCounter> counters = new ConcurrentHashMap<>();

  @Override
  public int getOrder() {
    return -50;
  }

  @Override
  public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
    String path = exchange.getRequest().getPath().value();
    boolean isAi = path.startsWith("/api/cib/v1/ai/");
    int limit = isAi ? AI_LIMIT_PER_MIN : STANDARD_LIMIT_PER_MIN;

    String remote = exchange.getRequest().getRemoteAddress() != null
        ? exchange.getRequest().getRemoteAddress().getAddress().getHostAddress()
        : "unknown";
    String bucketKey = remote + ":" + (isAi ? "ai" : "std");

    long currentMinute = Instant.now().getEpochSecond() / 60;
    WindowCounter counter = counters.compute(bucketKey, (k, existing) -> {
      if (existing == null || existing.minuteEpoch != currentMinute) {
        return new WindowCounter(currentMinute, 1);
      }
      return new WindowCounter(currentMinute, existing.count + 1);
    });

    if (counter.count > limit) {
      exchange.getResponse().getHeaders().set("Retry-After", "60");
      return Mono.error(new ResponseStatusException(
          HttpStatus.TOO_MANY_REQUESTS,
          "Edge gateway rate limit exceeded; retry after cooldown"));
    }

    return chain.filter(exchange);
  }

  private record WindowCounter(long minuteEpoch, int count) {}
}
