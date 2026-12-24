# Builder and runtime deliberately use Java 21. Pin reviewed digests in a bank deployment.
FROM maven:3.9.11-eclipse-temurin-21 AS build
WORKDIR /build
COPY pom.xml .
COPY src src
# CI runs the real PostgreSQL integration tests before this image is built.
RUN mvn -B -DskipTests package
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /build/target/enterprise-banking-core-0.1.0-SNAPSHOT.jar /app/cib-core.jar
RUN chmod 0555 /app && chmod 0444 /app/cib-core.jar
USER 10001:0
ENV CIB_BIND_ADDRESS=0.0.0.0 PORT=8081
EXPOSE 8081
ENTRYPOINT ["java","-XX:MaxRAMPercentage=75.0","-jar","/app/cib-core.jar"]
