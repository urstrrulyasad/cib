package com.cib.nexus.core;

import jakarta.servlet.FilterChain;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.core.*;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
class SecurityConfig {
    SecurityConfig(@Value("${cib.mode}") String mode,
                   @Value("${cib.oidc.issuer}") String issuer,
                   @Value("${cib.oidc.jwk-set-uri}") String jwks,
                   @Value("${cib.oidc.audience}") String audience,
                   @Value("${cib.oidc.acr}") String acr) {
        URI u=URI.create(issuer),keys=URI.create(jwks);
        if (!"synthetic".equals(mode)) throw new IllegalStateException("Only CIB_MODE=synthetic is implemented");
        if (!"https".equals(u.getScheme()) || u.getHost()==null || u.getUserInfo()!=null || u.getFragment()!=null || u.getQuery()!=null
            || !"https".equals(keys.getScheme()) || keys.getHost()==null || keys.getUserInfo()!=null || keys.getFragment()!=null || keys.getQuery()!=null
            || audience.isBlank() || acr.isBlank()) throw new IllegalStateException("Explicit HTTPS issuer, audience and MFA ACR required");
    }

    @Bean
    SecurityFilterChain apiSecurity(HttpSecurity http) throws Exception {
        http.sessionManagement(s->s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .csrf(c->c.disable()) // Stateless bearer API only; no cookie-based authentication.
            .requestCache(c->c.disable())
            .formLogin(c->c.disable()).httpBasic(c->c.disable()).logout(c->c.disable())
            .authorizeHttpRequests(a->a.dispatcherTypeMatchers(DispatcherType.ERROR).permitAll().requestMatchers("/actuator/health","/actuator/health/liveness","/actuator/health/readiness").permitAll()
                .requestMatchers("/api/v1/**").authenticated().anyRequest().denyAll())
            .oauth2ResourceServer(o->o.jwt(Customizer.withDefaults()))
            .addFilterBefore(new RequestBounds(), UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }

    @Bean
    JwtDecoder jwtDecoder(@Value("${cib.oidc.issuer}") String issuer,@Value("${cib.oidc.jwk-set-uri}") String jwks,@Value("${cib.oidc.audience}") String audience) {
        NimbusJwtDecoder decoder=NimbusJwtDecoder.withJwkSetUri(jwks).jwsAlgorithm(SignatureAlgorithm.RS256).build();
        decoder.setJwtValidator(validator(issuer,audience));
        return decoder;
    }

    static OAuth2TokenValidator<Jwt> validator(String issuer,String audience) {
        return new DelegatingOAuth2TokenValidator<>(JwtValidators.createDefaultWithIssuer(issuer), jwt ->
            jwt.getAudience()!=null && jwt.getAudience().contains(audience) && jwt.getSubject()!=null && !jwt.getSubject().isBlank() && jwt.getExpiresAt()!=null && "access".equals(jwt.getClaims().get("token_use"))
                ? OAuth2TokenValidatorResult.success()
                : OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token","Resource audience, access-token marker, subject and expiry required",null)));
    }

    // Require an explicit bounded Content-Length for mutating JSON; do not buffer unbounded bodies.
    static class RequestBounds extends OncePerRequestFilter {
        @Override protected void doFilterInternal(HttpServletRequest r,HttpServletResponse s,FilterChain c) throws ServletException,IOException {
            s.setHeader("Cache-Control","no-store");
            if (r.getRequestURI().startsWith("/api/") && "POST".equals(r.getMethod())) {
                long n=r.getContentLengthLong();
                if (n<0 || n>16384) { s.sendError(413); return; }
                if (r.getContentType()==null || !r.getContentType().split(";",2)[0].trim().equalsIgnoreCase("application/json")) { s.sendError(415); return; }
            }
            c.doFilter(r,s);
        }
    }
}
