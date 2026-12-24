package com.cib.nexus.core;

import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/governance")
class GovernanceController {
    record Decision(String action){}
    private final GovernanceService governance;
    GovernanceController(GovernanceService governance){this.governance=governance;}
    @GetMapping GovernanceService.Overview overview(@AuthenticationPrincipal Jwt jwt){return governance.overview(jwt);}
    @PostMapping("/{id}") @ResponseStatus(HttpStatus.CREATED)
    GovernanceService.Request stage(@AuthenticationPrincipal Jwt jwt,@PathVariable UUID id,@RequestBody GovernanceService.Change change){return governance.stage(jwt,id,change);}
    @PostMapping("/{id}/decision")
    GovernanceService.Request decide(@AuthenticationPrincipal Jwt jwt,@PathVariable UUID id,@RequestBody Decision decision){return governance.decide(jwt,id,decision.action());}
}
