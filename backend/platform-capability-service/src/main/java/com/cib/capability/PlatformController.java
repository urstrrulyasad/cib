package com.cib.capability;

import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Non-sensitive platform discovery only; no business or approval endpoints in phase 1. */
@RestController
@RequestMapping("/api/platform")
public class PlatformController {
    private static final Logger LOG = LoggerFactory.getLogger(PlatformController.class);

    @GetMapping("/capabilities")
    public Map<String, Object> capabilities() {
        LOG.atDebug().log("Platform capabilities requested");
        return Map.of("product", "CIB foundation", "phase", 1,
                "authenticationEnabled", false, "paymentsEnabled", false,
                "approvalsEnabled", false, "businessAuditEnabled", false);
    }
}