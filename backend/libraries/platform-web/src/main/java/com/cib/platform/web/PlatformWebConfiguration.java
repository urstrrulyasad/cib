package com.cib.platform.web;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;

/** Explicitly imported infrastructure only: no entities, credentials or business policy. */
@Configuration(proxyBeanMethods = false)
@Import({ApiExceptionHandler.class, BoundedRequestBodyAdvice.class})
public class PlatformWebConfiguration {
    private static final Logger LOG = LoggerFactory.getLogger(PlatformWebConfiguration.class);

    @Bean
    SmartInitializingSingleton cibMockProfileGuard(Environment environment) {
        return () -> {
            if (environment.acceptsProfiles(Profiles.of("mock & production"))) {
                throw new IllegalStateException("The mock and production profiles must not be combined");
            }
            if (environment.acceptsProfiles(Profiles.of("mock"))) {
                LOG.atWarn().addKeyValue("event", "mock_mode_enabled")
                        .log("Local unauthenticated simulation only; no real data or funds movement");
            }
        };
    }

    @Bean
    RequestContextFilter cibRequestContextFilter() {
        return new RequestContextFilter();
    }
}