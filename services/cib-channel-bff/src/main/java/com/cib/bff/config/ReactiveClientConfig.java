package com.cib.bff.config;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.netty.channel.ChannelOption;
import java.net.URI;
import java.time.Duration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.netty.http.client.HttpClient;
import reactor.netty.resources.ConnectionProvider;

/**
 * REQ-P1-002: Bounded Reactor Netty connection pools, strict connect/read timeouts,
 * disabled HTTP redirects (preventing open redirect/SSRF), and Resilience4j circuit breakers.
 */
@Configuration
public class ReactiveClientConfig {

  @Bean
  public ConnectionProvider cibConnectionProvider() {
    return ConnectionProvider.builder("cib-bff-pool")
        .maxConnections(100)
        .pendingAcquireTimeout(Duration.ofMillis(500))
        .maxIdleTime(Duration.ofSeconds(30))
        .build();
  }

  @Bean
  public WebClient.Builder cibWebClientBuilder(ConnectionProvider provider) {
    HttpClient httpClient = HttpClient.create(provider)
        .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, 1000)
        .responseTimeout(Duration.ofMillis(3500))
        .followRedirect(false);

    return WebClient.builder()
        .clientConnector(new ReactorClientHttpConnector(httpClient));
  }

  @Bean
  public WebClient accountsClient(WebClient.Builder builder, UpstreamProperties upstreams) {
    return buildPinnedClient(builder, upstreams.accountsBaseUrl());
  }

  @Bean
  public WebClient approvalsClient(WebClient.Builder builder, UpstreamProperties upstreams) {
    return buildPinnedClient(builder, upstreams.approvalsBaseUrl());
  }

  @Bean
  public WebClient paymentsClient(WebClient.Builder builder, UpstreamProperties upstreams) {
    return buildPinnedClient(builder, upstreams.paymentsBaseUrl());
  }

  @Bean
  public WebClient liquidityClient(WebClient.Builder builder, UpstreamProperties upstreams) {
    return buildPinnedClient(builder, upstreams.liquidityBaseUrl());
  }

  @Bean
  public WebClient aiClient(ConnectionProvider provider, UpstreamProperties upstreams) {
    HttpClient aiHttpClient = HttpClient.create(provider)
        .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, 1000)
        .responseTimeout(Duration.ofSeconds(30))
        .followRedirect(false);

    return buildPinnedClient(
        WebClient.builder().clientConnector(new ReactorClientHttpConnector(aiHttpClient)),
        upstreams.aiBaseUrl());
  }

  @Bean
  public CircuitBreakerRegistry circuitBreakerRegistry() {
    CircuitBreakerConfig config = CircuitBreakerConfig.custom()
        .failureRateThreshold(50)
        .slidingWindowSize(20)
        .waitDurationInOpenState(Duration.ofSeconds(15))
        .build();
    return CircuitBreakerRegistry.of(config);
  }

  @Bean
  public CircuitBreaker bffFanOutBreaker(CircuitBreakerRegistry registry) {
    return registry.circuitBreaker("bffFanOut");
  }

  private static WebClient buildPinnedClient(WebClient.Builder builder, URI baseUri) {
    if (baseUri == null || (!"http".equals(baseUri.getScheme()) && !"https".equals(baseUri.getScheme()))) {
      throw new IllegalStateException("Invalid allowlisted upstream URI configured");
    }
    return builder.baseUrl(baseUri.toString()).build();
  }
}
