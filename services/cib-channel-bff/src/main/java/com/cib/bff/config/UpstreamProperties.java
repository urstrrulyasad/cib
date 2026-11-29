package com.cib.bff.config;

import java.net.URI;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * REQ-P1-004: Fixed Origin Allowlisting.
 * Upstream service URIs are immutable startup properties; callers can never supply target hosts or URLs.
 */
@ConfigurationProperties(prefix = "cib.upstreams")
public record UpstreamProperties(
    URI accountsBaseUrl,
    URI approvalsBaseUrl,
    URI paymentsBaseUrl,
    URI liquidityBaseUrl,
    URI aiBaseUrl
) {}
