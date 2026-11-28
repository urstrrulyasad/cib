package com.cib.bff.upstream;

import java.net.http.HttpClient;
import java.time.Duration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.json.JsonMapper;

@Configuration(proxyBeanMethods = false)
public class UpstreamConfiguration {
    @Bean(destroyMethod = "close")
    HttpClient upstreamHttpClient() {
        return HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1))
                .followRedirects(HttpClient.Redirect.NEVER).build();
    }

    @Bean
    JsonUpstreamClient jsonUpstreamClient(HttpClient upstreamHttpClient, JsonMapper mapper) {
        return new JsonUpstreamClient(upstreamHttpClient, mapper);
    }
}