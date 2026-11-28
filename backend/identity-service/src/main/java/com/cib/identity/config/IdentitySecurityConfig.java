package com.cib.identity.config;

import com.cib.identity.service.IdentityService;
import java.util.Map;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.security.crypto.password.DelegatingPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.crypto.password.Pbkdf2PasswordEncoder;

/** Opt-in components only: no HTTP security chain, default user or persistence bootstrap. */
@Configuration(proxyBeanMethods = false)
@Profile("identity-components")
public class IdentitySecurityConfig {
    @Bean
    public PasswordEncoder identityPasswordEncoder() {
        String version = "cib-pbkdf2-sha256-v1";
        var encoder = new Pbkdf2PasswordEncoder("", 16, 600_000,
                Pbkdf2PasswordEncoder.SecretKeyFactoryAlgorithm.PBKDF2WithHmacSHA256);
        return new DelegatingPasswordEncoder(version, Map.of(version, encoder));
    }

    @Bean
    public IdentityService identityService() {
        return new IdentityService();
    }
}
