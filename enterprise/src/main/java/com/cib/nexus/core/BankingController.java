package com.cib.nexus.core;

import java.util.List;
import java.util.UUID;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
class BankingController {
    record QuoteRequest(String accountId,String beneficiaryId,String amount){}
    record SubmitRequest(UUID quoteId,String purpose){}
    record DecisionRequest(String action){}
    private final BankingService bank;
    BankingController(BankingService bank){this.bank=bank;}
    @GetMapping("/me") BankingService.Profile me(@AuthenticationPrincipal Jwt jwt){return bank.profile(jwt);}
    @GetMapping("/workspace") BankingService.Workspace workspace(@AuthenticationPrincipal Jwt jwt){return bank.workspace(jwt);}
    @GetMapping("/accounts") List<BankingService.Account> accounts(@AuthenticationPrincipal Jwt jwt){return bank.accounts(jwt);}
    @GetMapping("/beneficiaries") List<BankingService.Beneficiary> beneficiaries(@AuthenticationPrincipal Jwt jwt){return bank.beneficiaries(jwt);}
    @PostMapping("/quotes") @ResponseStatus(HttpStatus.CREATED)
    BankingService.Quote quote(@AuthenticationPrincipal Jwt jwt,@RequestBody QuoteRequest body){
        if(body==null||body.accountId()==null||body.beneficiaryId()==null)throw BankingException.bad("Account and beneficiary required");
        return bank.quote(jwt,body.accountId(),body.beneficiaryId(),body.amount());
    }
    @PostMapping("/payments")
    ResponseEntity<BankingService.Payment> submit(@AuthenticationPrincipal Jwt jwt,@RequestHeader("Idempotency-Key") String key,@RequestBody SubmitRequest body){
        var result=bank.submit(jwt,body.quoteId(),body.purpose(),key);
        return ResponseEntity.status(result.replay()?HttpStatus.OK:HttpStatus.CREATED).body(result.payment());
    }
    @GetMapping("/payments") List<BankingService.Payment> list(@AuthenticationPrincipal Jwt jwt,@RequestParam String accountId){return bank.payments(jwt,accountId);}
    @GetMapping("/payments/{id}") BankingService.Payment get(@AuthenticationPrincipal Jwt jwt,@PathVariable UUID id){return bank.get(jwt,id);}
    @PostMapping("/payments/{id}/decision") BankingService.Payment decide(@AuthenticationPrincipal Jwt jwt,@PathVariable UUID id,@RequestBody DecisionRequest body){return bank.decide(jwt,id,body.action());}
    @GetMapping("/accounts/{id}/journal") List<BankingService.Posting> journal(@AuthenticationPrincipal Jwt jwt,@PathVariable String id){return bank.journal(jwt,id);}
    @GetMapping("/accounts/{id}/statement") List<BankingService.Statement> statement(@AuthenticationPrincipal Jwt jwt,@PathVariable String id){return bank.statement(jwt,id);}

    @RestControllerAdvice
    static class Errors {
        @ExceptionHandler(BankingException.class)
        ResponseEntity<ProblemDetail> handle(BankingException e){
            return ResponseEntity.status(e.status).body(ProblemDetail.forStatusAndDetail(e.status,e.getMessage()));
        }
    }
}
