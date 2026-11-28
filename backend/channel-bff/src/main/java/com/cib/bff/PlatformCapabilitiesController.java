package com.cib.bff;

import com.cib.bff.upstream.JsonUpstreamClient;
import java.net.URI;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Fixed, public informational route; not a generic proxy or authorization boundary. */
@RestController
@RequestMapping("/api/platform")
public class PlatformCapabilitiesController {
    private static final Logger LOG = LoggerFactory.getLogger(PlatformCapabilitiesController.class);
    private final URI endpoint;
    private final JsonUpstreamClient upstream;

    public PlatformCapabilitiesController(@Value("${cib.platform-base-url}") String origin,
                                         JsonUpstreamClient upstream) {
        this.endpoint = JsonUpstreamClient.origin(origin).resolve("/api/platform/capabilities");
        this.upstream = upstream;
    }

    @GetMapping(value = "/capabilities", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> capabilities() {
        LOG.atDebug().log("Fetching platform capabilities from upstream");
        return upstream.exchange(endpoint, null, null, Set.of(200));
    }
}