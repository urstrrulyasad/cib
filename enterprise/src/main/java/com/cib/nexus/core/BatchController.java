package com.cib.nexus.core;

import java.util.List;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/batches")
class BatchController {
    private final BatchService batches;
    BatchController(BatchService batches){this.batches=batches;}
    @PostMapping("/quotes") @ResponseStatus(HttpStatus.CREATED)
    List<BatchService.ReviewedLine> quote(@AuthenticationPrincipal Jwt jwt,@RequestBody BatchService.QuoteInstruction input){return batches.quote(jwt,input);}
    @PostMapping
    ResponseEntity<BatchService.Batch> submit(@AuthenticationPrincipal Jwt jwt,@RequestBody BatchService.Instruction input,@RequestHeader("Idempotency-Key") String key){
        var result=batches.submit(jwt,input,key);return ResponseEntity.status(result.replay()?HttpStatus.OK:HttpStatus.CREATED).body(result);
    }
}
