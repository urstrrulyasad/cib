# Build JARs first using scripts/Build.ps1 or the Maven reactor.
FROM eclipse-temurin:25.0.5.1_2-jre-noble
ARG SERVICE
WORKDIR /app
COPY --chown=10001:10001 backend/${SERVICE}/target/cib-${SERVICE}-0.1.0-SNAPSHOT.jar /app/application.jar
USER 10001:10001
ENV CIB_BIND_ADDRESS=0.0.0.0
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=70.0", "-jar", "/app/application.jar"]