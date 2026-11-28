package com.cib.capability;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Connection;
import java.sql.ResultSet;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "spring.datasource.url=jdbc:h2:mem:foundation;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password="
})
class FoundationApplicationTest {
    @Autowired DataSource dataSource;
    @Autowired PlatformController controller;
    @Autowired JdbcTemplate jdbc;
    @Autowired Flyway flyway;
    @Value("${local.server.port}") int port;

    @Test
    void flywayCreatesOnlyTheFoundationTable() throws Exception {
        try (Connection connection = dataSource.getConnection();
             ResultSet columns = connection.getMetaData().getTables(null, null, "PLATFORM_CAPABILITY", null)) {
            assertThat(columns.next()).isTrue();
        }
        assertThat(controller.capabilities()).containsEntry("paymentsEnabled", false);
        assertThat(controller.capabilities()).containsEntry("businessAuditEnabled", false);
        assertThat(flyway.info().applied()).hasSize(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM platform_capability", Integer.class)).isZero();
    }

    @Test
    void liveHttpCapabilitiesAndHealthRespondWithoutBusinessOperations() throws Exception {
        try (HttpClient client = HttpClient.newHttpClient()) {
            HttpResponse<String> capabilities = client.send(
                    HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/platform/capabilities")).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(capabilities.statusCode()).isEqualTo(200);
            assertThat(capabilities.body()).contains("\"paymentsEnabled\":false", "\"approvalsEnabled\":false");
            HttpResponse<String> health = client.send(
                    HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/actuator/health")).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(health.statusCode()).isEqualTo(200);
            assertThat(health.body()).contains("\"status\":\"UP\"");
        }
    }
}