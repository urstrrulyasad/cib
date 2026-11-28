package com.cib.capability;

import com.cib.platform.web.PlatformWebConfiguration;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Import;

@SpringBootApplication
@Import(PlatformWebConfiguration.class)
public class FoundationApplication {
    public static void main(String[] args) {
        SpringApplication.run(FoundationApplication.class, args);
    }
}