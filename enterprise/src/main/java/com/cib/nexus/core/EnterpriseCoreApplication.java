package com.cib.nexus.core;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class EnterpriseCoreApplication {
    public static void main(String[] args) {
        SpringApplication.run(EnterpriseCoreApplication.class, args);
    }
}
