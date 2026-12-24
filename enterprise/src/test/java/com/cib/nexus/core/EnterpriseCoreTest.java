package com.cib.nexus.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import com.nimbusds.jose.*;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.*;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.net.URI;
import java.net.http.*;
import java.security.*;
import java.security.interfaces.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={
    "cib.mode=synthetic","cib.oidc.issuer=https://idp.example.invalid","cib.oidc.jwk-set-uri=https://idp.example.invalid/jwks",
    "cib.oidc.audience=cib-core-test","cib.oidc.acr=bank-mfa","cib.clearing.enabled=false",
    "spring.flyway.locations=classpath:db/migration,classpath:db/synthetic"})
@Import(EnterpriseCoreTest.KeyConfig.class)
class EnterpriseCoreTest {
    private static final String ISSUER="https://idp.example.invalid", AUD="cib-core-test";
    private static final KeyPair KEYS=keys(),FOREIGN_KEYS=keys();
    private static final EmbeddedPostgres PG=postgres();
    private static final JsonMapper JSON=JsonMapper.builder().build();
    private static final HttpClient HTTP=HttpClient.newBuilder().build();
    @LocalServerPort int port;
    @Autowired JdbcTemplate jdbc;
    @Autowired ClearingService clearing;
    @Autowired BankingService banking;
    @Autowired TransactionTemplate transaction;
    record Reply(int status,JsonNode body){}
    static KeyPair keys(){try{var g=KeyPairGenerator.getInstance("RSA");g.initialize(2048);return g.generateKeyPair();}catch(Exception ex){throw new IllegalStateException(ex);}}
    static EmbeddedPostgres postgres(){try{return EmbeddedPostgres.builder().setPort(0).setServerConfig("unix_socket_directories","").start();}catch(Exception ex){throw new IllegalStateException(ex);}}
    @DynamicPropertySource static void datasource(DynamicPropertyRegistry r){
        r.add("spring.datasource.url",()->PG.getJdbcUrl("postgres","postgres"));
        r.add("spring.datasource.username",()->"postgres");r.add("spring.datasource.password",()->"");
    }
    @AfterAll static void closePg()throws Exception{PG.close();}
    @TestConfiguration
    static class KeyConfig {
        @Bean @Primary JwtDecoder testDecoder(){
            var decoder=NimbusJwtDecoder.withPublicKey((RSAPublicKey)KEYS.getPublic()).build();
            decoder.setJwtValidator(SecurityConfig.validator(ISSUER,AUD));return decoder;
        }
    }
    static String token(String subject){return token(subject,ISSUER,AUD,"bank-mfa",Instant.now(),Instant.now().plusSeconds(600),KEYS);}
    static String token(String subject,String issuer,String aud,String acr,Instant auth,Instant expiry,KeyPair pair){
        try{
            var claims=new JWTClaimsSet.Builder().issuer(issuer).subject(subject).audience(aud).issueTime(Date.from(Instant.now()))
                .expirationTime(Date.from(expiry)).claim("acr",acr).claim("auth_time",auth.getEpochSecond()).claim("token_use","access").build();
            var jwt=new SignedJWT(new JWSHeader(JWSAlgorithm.RS256),claims);
            jwt.sign(new RSASSASigner((RSAPrivateKey)pair.getPrivate()));return jwt.serialize();
        }catch(JOSEException e){throw new IllegalStateException(e);}
    }
    Reply request(String method,String path,String token,String body,String key)throws Exception{
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/api/v1"+path)).timeout(java.time.Duration.ofSeconds(15));
        if(token!=null)b.header("Authorization","Bearer "+token);
        if(key!=null)b.header("Idempotency-Key",key);
        if(body!=null)b.header("Content-Type","application/json");
        // Forged caller-owned headers must not choose tenancy or authorization.
        b.header("X-Corporate-Id","asia-demo").header("X-Actor-Id","checker");
        var r=HTTP.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString());
        JsonNode data=r.body().isBlank()?null:JSON.readTree(r.body());return new Reply(r.statusCode(),data);
    }
    Reply get(String path,String subject)throws Exception{return request("GET",path,subject==null?null:token(subject),null,null);}
    Reply quote(String account,String ben,String amount,String subject)throws Exception{
        return request("POST","/quotes",token(subject),JSON.writeValueAsString(Map.of("accountId",account,"beneficiaryId",ben,"amount",amount)),null);
    }
    Reply submit(String quoteId,String key,String subject,String purpose)throws Exception{
        return request("POST","/payments",token(subject),JSON.writeValueAsString(Map.of("quoteId",quoteId,"purpose",purpose)),key);
    }
    Reply decision(String id,String action,String subject)throws Exception{return request("POST","/payments/"+id+"/decision",token(subject),JSON.writeValueAsString(Map.of("action",action)),null);}
    String newQuote(String amount)throws Exception{
        var q=quote("operating","supplier",amount,"gulf-maker");assertThat(q.status).as(q.toString()).isEqualTo(201);return q.body.get("id").asText();
    }
    String unique(){return UUID.randomUUID().toString();}
    long available(){return jdbc.queryForObject("SELECT available_minor FROM cib_core.account WHERE corporate_id='gulf-demo' AND id='operating'",Long.class);}
    long held(){return jdbc.queryForObject("SELECT reserved_minor FROM cib_core.account WHERE corporate_id='gulf-demo' AND id='operating'",Long.class);}
    long ledger(){return jdbc.queryForObject("SELECT ledger_minor FROM cib_core.account WHERE corporate_id='gulf-demo' AND id='operating'",Long.class);}
    long postings(String id){return jdbc.queryForObject("SELECT count(*) FROM cib_core.payment_journal WHERE payment_id=?::uuid",Long.class,id);}

    @Test void realSignedTokensAndTenantIsolation()throws Exception{
        assertThat(get("/accounts",null).status).isEqualTo(401);
        var gulf=get("/accounts","gulf-maker");assertThat(gulf.status).isEqualTo(200);
        assertThat(gulf.body.size()).isEqualTo(2);
        assertThat(gulf.body.toString()).contains("AED","BHD").doesNotContain("SGD");
        assertThat(get("/accounts","asia-maker").body.toString()).contains("SGD").doesNotContain("AED","BHD");
        assertThat(get("/accounts/bahrain/journal","asia-maker").status).isEqualTo(404);
        assertThat(get("/accounts","unmapped").status).isEqualTo(403);
        for(String t:List.of(token("gulf-maker","https://wrong.example",AUD,"bank-mfa",Instant.now(),Instant.now().plusSeconds(600),KEYS),
            token("gulf-maker",ISSUER,"other-audience","bank-mfa",Instant.now(),Instant.now().plusSeconds(600),KEYS),
            token("gulf-maker",ISSUER,AUD,"bank-mfa",Instant.now(),Instant.now().minusSeconds(120),KEYS),
            token("gulf-maker",ISSUER,AUD,"bank-mfa",Instant.now(),Instant.now().plusSeconds(600),FOREIGN_KEYS))){
            assertThat(request("GET","/accounts",t,null,null).status).isEqualTo(401);
        }
    }

    @Test void signedIdTokenLikeJwtWithoutAccessMarkerIsRejected()throws Exception{
        var claims=new JWTClaimsSet.Builder().issuer(ISSUER).subject("gulf-maker").audience(AUD)
            .expirationTime(Date.from(Instant.now().plusSeconds(600))).claim("acr","bank-mfa").build();
        var jwt=new SignedJWT(new JWSHeader(JWSAlgorithm.RS256),claims);jwt.sign(new RSASSASigner((RSAPrivateKey)KEYS.getPrivate()));
        assertThat(request("GET","/accounts",jwt.serialize(),null,null).status).isEqualTo(401);
    }

    @Test void exactCurrencyQuoteAndPermissions()throws Exception{
        var q=quote("bahrain","bh-supplier","1.001","gulf-maker");
        assertThat(q.status).isEqualTo(201);assertThat(q.body.get("principalMinor").asLong()).isEqualTo(1001);
        assertThat(q.body.get("feeMinor").asLong()).isEqualTo(1000);
        assertThat(quote("operating","supplier","1.001","gulf-maker").status).isEqualTo(400);
        assertThat(quote("operating","supplier","-1","gulf-maker").status).isEqualTo(400);
        assertThat(quote("operating","supplier","1e2","gulf-maker").status).isEqualTo(400);
        assertThat(quote("operating","blocked","10","gulf-maker").status).isEqualTo(404);
        assertThat(quote("operating","bh-supplier","10","gulf-maker").status).isEqualTo(400);
        assertThat(quote("operating","supplier","10","gulf-viewer").status).isEqualTo(403);
        assertThat(quote("bahrain","bh-supplier","10","asia-maker").status).isEqualTo(404);
    }

    @Test void recentMfaAndCallerCannotUseAnotherTenantQuote()throws Exception{
        String q=newQuote("10"),body=JSON.writeValueAsString(Map.of("quoteId",q,"purpose","Synthetic invoice"));
        String stale=token("gulf-maker",ISSUER,AUD,"bank-mfa",Instant.now().minusSeconds(301),Instant.now().plusSeconds(600),KEYS);
        String low=token("gulf-maker",ISSUER,AUD,"password",Instant.now(),Instant.now().plusSeconds(600),KEYS);
        String future=token("gulf-maker",ISSUER,AUD,"bank-mfa",Instant.now().plusSeconds(60),Instant.now().plusSeconds(600),KEYS);
        for(String t:List.of(stale,low,future))assertThat(request("POST","/payments",t,body,unique()).status).isEqualTo(403);
        assertThat(submit(q,unique(),"asia-maker","Synthetic invoice").status).isEqualTo(404);
        assertThat(submit(q,unique(),"gulf-treasurer","Synthetic invoice").status).isEqualTo(404);
    }

    @Test void paymentMakerCheckerSettlementJournalAndStatement()throws Exception{
        long opening=available(),heldBefore=held(),ledgerBefore=ledger();
        String q=newQuote("25.01"),key=unique();
        var created=submit(q,key,"gulf-maker","Synthetic invoice");assertThat(created.status).as(created.toString()).isEqualTo(201);
        String id=created.body.get("id").asText();assertThat(created.body.get("totalMinor").asLong()).isEqualTo(2601);
        assertThat(available()).isEqualTo(opening-2601);assertThat(held()).isEqualTo(heldBefore+2601);assertThat(ledger()).isEqualTo(ledgerBefore);
        assertThat(postings(id)).isEqualTo(1);
        var replay=submit(q,key,"gulf-maker","Synthetic invoice");assertThat(replay.status).isEqualTo(200);assertThat(replay.body.get("id").asText()).isEqualTo(id);
        assertThat(submit(q,key,"gulf-maker","Different invoice").status).isEqualTo(409);
        assertThat(submit(q,unique(),"gulf-maker","Synthetic invoice").status).isEqualTo(409);
        assertThat(decision(id,"APPROVE","gulf-maker").status).isEqualTo(403);
        assertThat(decision(id,"APPROVE","limited-checker").status).isEqualTo(403);
        assertThat(get("/payments/"+id,"asia-maker").status).isEqualTo(404);
        var approved=decision(id,"APPROVE","gulf-checker");assertThat(approved.status).as(approved.toString()).isEqualTo(200);
        assertThat(approved.body.get("status").asText()).isEqualTo("WAITING_CLEARING");
        assertThat(ledger()).isEqualTo(ledgerBefore);
        assertThat(decision(id,"APPROVE","gulf-checker").status).isEqualTo(409);
        assertThat(clearing.processOne(false)).isTrue();
        assertThat(clearing.processOne(false)).isFalse();
        assertThat(get("/payments/"+id,"gulf-maker").body.get("status").asText()).isEqualTo("SETTLED");
        assertThat(ledger()).isEqualTo(ledgerBefore-2601);assertThat(held()).isEqualTo(heldBefore);assertThat(postings(id)).isEqualTo(2);
        var statement=get("/accounts/operating/statement","gulf-viewer");assertThat(statement.status).isEqualTo(200);
        assertThat(statement.body.toString()).contains(id,"2601");
        var journal=get("/accounts/operating/journal","gulf-maker");assertThat(journal.body.toString()).contains(id,"SETTLE","feeCreditMinor");
        assertThat(get("/accounts/operating/journal","asia-maker").body.toString()).doesNotContain(id);
        assertThrows(Exception.class,()->jdbc.update("DELETE FROM cib_core.payment_journal WHERE payment_id=?::uuid",id));
    }

    @Test void rejectAndClearingFailureReleaseFundsExactly()throws Exception{
        long initial=available(),initialLedger=ledger();
        String first=submit(newQuote("20"),unique(),"gulf-maker","Synthetic reject").body.get("id").asText();
        assertThat(decision(first,"REJECT","gulf-checker").status).isEqualTo(200);
        assertThat(available()).isEqualTo(initial);assertThat(ledger()).isEqualTo(initialLedger);
        assertThat(postings(first)).isEqualTo(2);
        String second=submit(newQuote("21"),unique(),"gulf-maker","Synthetic failure").body.get("id").asText();
        assertThat(decision(second,"APPROVE","gulf-checker").status).isEqualTo(200);
        assertThat(clearing.processOne(true)).isTrue();assertThat(clearing.processOne(true)).isFalse();
        assertThat(get("/payments/"+second,"gulf-maker").body.get("status").asText()).isEqualTo("FAILED");
        assertThat(available()).isEqualTo(initial);assertThat(ledger()).isEqualTo(initialLedger);
        assertThat(postings(second)).isEqualTo(2);
    }

    @Test void concurrentReplayReservesOnlyOnce()throws Exception{
        long before=available();String q=newQuote("15"),key=unique();
        try(var pool=Executors.newFixedThreadPool(2)){
            var gate=new CountDownLatch(1);
            Callable<Reply> task=()->{gate.await();return submit(q,key,"gulf-maker","Concurrent replay");};
            var left=pool.submit(task);var right=pool.submit(task);gate.countDown();
            Reply a=left.get(20,TimeUnit.SECONDS),b=right.get(20,TimeUnit.SECONDS);
            assertThat(List.of(a.status,b.status)).containsExactlyInAnyOrder(200,201);
            String id=a.body.get("id").asText();assertThat(b.body.get("id").asText()).isEqualTo(id);
            assertThat(available()).isEqualTo(before-1600);assertThat(postings(id)).isEqualTo(1);
            assertThat(decision(id,"REJECT","gulf-checker").status).isEqualTo(200);assertThat(available()).isEqualTo(before);
        }
    }

    @Test void concurrentDifferentInstructionsCannotOverspend()throws Exception{
        long before=available();String amount=Money.display(before/2+1,2);
        String a=newQuote(amount),b=newQuote(amount);
        try(var pool=Executors.newFixedThreadPool(2)){
            var gate=new CountDownLatch(1);
            var f=pool.submit(()->{gate.await();return submit(a,unique(),"gulf-maker","Concurrent first");});
            var g=pool.submit(()->{gate.await();return submit(b,unique(),"gulf-maker","Concurrent second");});gate.countDown();
            Reply x=f.get(20,TimeUnit.SECONDS),y=g.get(20,TimeUnit.SECONDS);
            assertThat(List.of(x.status,y.status)).containsExactlyInAnyOrder(201,409);
            String id=(x.status==201?x:y).body.get("id").asText();
            assertThat(available()).isEqualTo(before-(before/2+1+100));
            assertThat(decision(id,"REJECT","gulf-checker").status).isEqualTo(200);assertThat(available()).isEqualTo(before);
        }
    }

    @Test void configuredHighValuePolicyRequiresTwoDistinctCheckers()throws Exception{
        long opening=available(),beforeLedger=ledger();
        String id=submit(newQuote("2000.00"),unique(),"gulf-maker","High value synthetic payment").body.get("id").asText();
        var p=get("/payments/"+id,"gulf-maker").body;
        assertThat(p.get("requiredApprovals").asInt()).isEqualTo(2);
        assertThat(decision(id,"APPROVE","gulf-checker").body.get("status").asText()).isEqualTo("PENDING_APPROVAL");
        assertThat(decision(id,"APPROVE","gulf-checker").status).isEqualTo(409);
        assertThat(clearing.processOne(false)).isFalse();
        assertThat(decision(id,"APPROVE","gulf-treasurer").body.get("status").asText()).isEqualTo("WAITING_CLEARING");
        try(var pool=Executors.newFixedThreadPool(2)){
            var gate=new CountDownLatch(1);Callable<Boolean> task=()->{gate.await();return clearing.processOne(false);};
            var a=pool.submit(task);var b=pool.submit(task);gate.countDown();
            assertThat(List.of(a.get(15,TimeUnit.SECONDS),b.get(15,TimeUnit.SECONDS))).containsExactlyInAnyOrder(true,false);
        }
        assertThat(ledger()).isEqualTo(beforeLedger-200100);assertThat(available()).isEqualTo(opening-200100);assertThat(postings(id)).isEqualTo(2);
    }

    @Test void treasurerCannotAuthorizeOwnInstruction()throws Exception{
        long before=available();var q=quote("operating","supplier","10","gulf-treasurer");assertThat(q.status).isEqualTo(201);
        String id=submit(q.body.get("id").asText(),unique(),"gulf-treasurer","Own payment").body.get("id").asText();
        assertThat(decision(id,"APPROVE","gulf-treasurer").status).isEqualTo(403);
        assertThat(decision(id,"REJECT","gulf-checker").status).isEqualTo(200);assertThat(available()).isEqualTo(before);
    }

    @Test void boundedConcurrentBurstPreservesEveryReservation()throws Exception{
        long opening=available(),originalHeld=held();
        int count=16;
        List<String> quotes=new ArrayList<>();
        for(int i=0;i<count;i++)quotes.add(newQuote("2.34"));
        List<String> ids=new ArrayList<>();
        try(var pool=Executors.newFixedThreadPool(8)){
            var gate=new CountDownLatch(1);List<Future<Reply>> futures=new ArrayList<>();
            for(String q:quotes)futures.add(pool.submit(()->{gate.await();return submit(q,unique(),"gulf-maker","Synthetic concurrent burst");}));
            gate.countDown();
            for(var f:futures){
                Reply r=f.get(30,TimeUnit.SECONDS);assertThat(r.status).as(r.toString()).isEqualTo(201);
                ids.add(r.body.get("id").asText());
            }
        }
        assertThat(new HashSet<>(ids)).hasSize(count);
        assertThat(available()).isEqualTo(opening-334L*count);assertThat(held()).isEqualTo(originalHeld+334L*count);
        for(String id:ids)assertThat(decision(id,"REJECT","gulf-checker").status).isEqualTo(200);
        assertThat(available()).isEqualTo(opening);assertThat(held()).isEqualTo(originalHeld);
    }

    @Test void interruptedClearingTransactionLeavesOutboxPendingAndRetriesOnce()throws Exception{
        long before=ledger(),opening=available();
        String id=submit(newQuote("15"),unique(),"gulf-maker","Interrupted clearing").body.get("id").asText();
        assertThat(decision(id,"APPROVE","gulf-checker").status).isEqualTo(200);
        jdbc.execute("""
          CREATE FUNCTION cib_core.test_fail_settle() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.kind='SETTLE' THEN RAISE EXCEPTION 'injected transaction failure'; END IF; RETURN NEW; END;
          $$
          """);
        jdbc.execute("CREATE TRIGGER test_fail_settle BEFORE INSERT ON cib_core.payment_journal FOR EACH ROW EXECUTE FUNCTION cib_core.test_fail_settle()");
        try{
            assertThrows(Exception.class,()->clearing.processOne(false));
            assertThat(ledger()).isEqualTo(before);assertThat(available()).isEqualTo(opening-1600);
            assertThat(postings(id)).isEqualTo(1);
            assertThat(jdbc.queryForObject("SELECT state FROM cib_core.clearing_outbox WHERE payment_id=?::uuid",String.class,id)).isEqualTo("PENDING");
            assertThat(get("/payments/"+id,"gulf-maker").body.get("status").asText()).isEqualTo("WAITING_CLEARING");
        }finally{
            jdbc.execute("DROP TRIGGER test_fail_settle ON cib_core.payment_journal");jdbc.execute("DROP FUNCTION cib_core.test_fail_settle()");
        }
        assertThat(clearing.processOne(false)).isTrue();assertThat(clearing.processOne(false)).isFalse();
        assertThat(ledger()).isEqualTo(before-1600);assertThat(postings(id)).isEqualTo(2);
    }

    @Test void deferredDatabaseConstraintsRejectUnexplainedHoldAndRollback(){
        long before=available(),hold=held();
        assertThrows(Exception.class,()->transaction.executeWithoutResult(s->jdbc.update(
            "UPDATE cib_core.account SET available_minor=available_minor-1,reserved_minor=reserved_minor+1 WHERE corporate_id='gulf-demo' AND id='operating'")));
        assertThat(available()).isEqualTo(before);assertThat(held()).isEqualTo(hold);
        long originalLedger=ledger();
        assertThrows(Exception.class,()->transaction.executeWithoutResult(s->jdbc.update(
            "UPDATE cib_core.account SET available_minor=available_minor+1,ledger_minor=ledger_minor+1 WHERE corporate_id='gulf-demo' AND id='operating'")));
        assertThat(available()).isEqualTo(before);assertThat(ledger()).isEqualTo(originalLedger);
    }

    @Test void revocationIsCheckedOnEachRequest()throws Exception{
        String t=token("gulf-viewer");assertThat(request("GET","/accounts",t,null,null).status).isEqualTo(200);
        jdbc.update("UPDATE cib_core.member SET active=false WHERE corporate_id='gulf-demo' AND id='viewer'");
        try{assertThat(request("GET","/accounts",t,null,null).status).isEqualTo(403);}
        finally{jdbc.update("UPDATE cib_core.member SET active=true WHERE corporate_id='gulf-demo' AND id='viewer'");}
    }

    @Test void expiredInstructionReleasesFundsFromPersistentState()throws Exception{
        long initial=available(),originalLedger=ledger();
        UUID q=UUID.randomUUID(),p=UUID.randomUUID();
        transaction.executeWithoutResult(s->{
            jdbc.update("""
              INSERT INTO cib_core.payment_quote(corporate_id,id,maker_id,account_id,beneficiary_id,currency,principal_minor,fee_minor,total_minor,created_at,expires_at)
              VALUES('gulf-demo',?,'maker','operating','supplier','AED',1000,100,1100,clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day')
              """,q);
            jdbc.update("""
              INSERT INTO cib_core.payment(corporate_id,id,quote_id,account_id,beneficiary_id,maker_id,currency,principal_minor,fee_minor,total_minor,purpose,idempotency_key,request_digest,required_approvals,status,approval_expires_at)
              VALUES('gulf-demo',?,?,'operating','supplier','maker','AED',1000,100,1100,'Synthetic expiry',?,repeat('a',64),1,'PENDING_APPROVAL',clock_timestamp()-interval '1 minute')
              """,p,q,unique());
            jdbc.update("UPDATE cib_core.account SET available_minor=available_minor-1100,reserved_minor=reserved_minor+1100,version=version+1 WHERE corporate_id='gulf-demo' AND id='operating'");
            jdbc.update("""
              INSERT INTO cib_core.payment_journal(corporate_id,payment_id,kind,currency,debit_bucket,credit_bucket,debit_minor,credit_minor,fee_credit_minor)
              VALUES('gulf-demo',?,'RESERVE','AED','AVAILABLE','RESERVED',1100,1100,0)
              """,p);
        });
        assertThat(decision(p.toString(),"APPROVE","gulf-checker").status).isEqualTo(409);
        assertThat(clearing.expireOne()).isTrue();assertThat(clearing.expireOne()).isFalse();
        assertThat(available()).isEqualTo(initial);assertThat(ledger()).isEqualTo(originalLedger);
        assertThat(get("/payments/"+p,"gulf-maker").body.get("status").asText()).isEqualTo("EXPIRED");
        assertThat(postings(p.toString())).isEqualTo(2);
    }

    @Test void restrictedRuntimeRoleCanProcessPaymentButCannotReprovision()throws Exception{
        jdbc.execute("CREATE ROLE cib_runtime NOLOGIN NOINHERIT");
        jdbc.execute(java.nio.file.Files.readString(java.nio.file.Path.of("deploy/sql/runtime-role.sql")));
        var makerJwt=Jwt.withTokenValue("synthetic-test").header("alg","RS256").issuer(ISSUER).subject("gulf-maker")
            .claim("acr","bank-mfa").claim("auth_time",Instant.now()).build();
        long opening=available();
        String id=transaction.execute(s->{
            jdbc.execute("SET LOCAL ROLE cib_runtime");
            var quote=banking.quote(makerJwt,"operating","supplier","10");
            return banking.submit(makerJwt,quote.id(),"Restricted runtime",unique()).payment().id().toString();
        });
        assertThat(available()).isEqualTo(opening-1100);
        assertThrows(Exception.class,()->transaction.executeWithoutResult(s->{jdbc.execute("SET LOCAL ROLE cib_runtime");jdbc.update("UPDATE cib_core.member SET role='TREASURER' WHERE corporate_id='gulf-demo' AND id='maker'");}));
        assertThrows(Exception.class,()->transaction.executeWithoutResult(s->{jdbc.execute("SET LOCAL ROLE cib_runtime");jdbc.update("UPDATE cib_core.member SET id='new-identity' WHERE corporate_id='gulf-demo' AND id='maker'");}));
        assertThrows(Exception.class,()->transaction.executeWithoutResult(s->{jdbc.execute("SET LOCAL ROLE cib_runtime");jdbc.update("DELETE FROM cib_core.payment_journal");}));
        assertThat(decision(id,"REJECT","gulf-checker").status).isEqualTo(200);
        assertThat(available()).isEqualTo(opening);
    }

    @Test void strictRequestShapeAndBodySize()throws Exception{
        String q=newQuote("10");
        var bad=request("POST","/payments",token("gulf-maker"),"{\"quoteId\":\""+q+"\",\"purpose\":\"test\",\"status\":\"SETTLED\"}",unique());
        assertThat(bad.status).isEqualTo(400);
        var large=request("POST","/payments",token("gulf-maker"),JSON.writeValueAsString(Map.of("quoteId",q,"purpose","X".repeat(17000))),unique());
        assertThat(large.status).isEqualTo(413);
        var callback=request("POST","/payments/"+UUID.randomUUID()+"/clearing-callback",token("gulf-checker"),"{}",null);
        assertThat(callback.status).isIn(404,405);
    }

    Reply stage(String id,String subject,String kind,Map<String,Object> payload)throws Exception{
        return request("POST","/governance/"+id,token(subject),JSON.writeValueAsString(Map.of("kind",kind,"payload",payload)),null);
    }
    Reply govern(String id,String subject,String action)throws Exception{
        return request("POST","/governance/"+id+"/decision",token(subject),JSON.writeValueAsString(Map.of("action",action)),null);
    }
    @Test void javaWorkspaceUsesActualMembershipAndRights()throws Exception{
        var w=get("/workspace","gulf-maker");
        assertThat(w.status).isEqualTo(200);assertThat(w.body.get("profile").get("actorId").asText()).isEqualTo("maker");
        assertThat(w.body.get("accounts").size()).isEqualTo(2);
        assertThat(w.body.get("accounts").get(0).get("canInitiate").asBoolean()).isTrue();
        assertThat(get("/workspace","gulf-viewer").body.get("accounts").get(0).get("canInitiate").asBoolean()).isFalse();
        assertThat(get("/workspace","gulf-admin-maker").body.get("accounts").size()).isZero();
        assertThat(get("/governance","gulf-maker").status).isEqualTo(403);
        assertThat(get("/governance","asia-admin-maker").body.toString()).doesNotContain("gulf-maker","Synthetic Gulf Supplier");
    }
    @Test void governanceRequiresIndependentApprovalAndRevocationIsImmediate()throws Exception{
        String member="member-"+unique(),subject="subject-"+unique(),create=unique();
        Map<String,Object> payload=Map.of("id",member,"subject",subject,"role","MAKER","active",true);
        assertThat(stage(create,"gulf-maker","MEMBER",payload).status).isEqualTo(403);
        assertThat(stage(create,"gulf-admin-maker","MEMBER",payload).status).isEqualTo(201);
        assertThat(stage(create,"gulf-admin-maker","MEMBER",payload).body.get("id").asText()).isEqualTo(create);
        assertThat(stage(unique(),"gulf-admin-maker","MEMBER",payload).status).isEqualTo(409);
        assertThat(get("/me",subject).status).isEqualTo(403);
        assertThat(govern(create,"gulf-admin-maker","APPROVE").status).isEqualTo(403);
        assertThat(govern(create,"asia-admin-checker","APPROVE").status).isEqualTo(404);
        assertThat(govern(create,"gulf-admin-checker","APPROVE").status).isEqualTo(200);
        assertThat(get("/me",subject).status).isEqualTo(200);
        assertThat(get("/accounts",subject).body.size()).isZero();
        String ent=unique();
        assertThat(stage(ent,"gulf-admin-maker","ENTITLEMENT",Map.of("memberId",member,"accountId","operating","canView",true,"canInitiate",true,"canApprove",false,"approvalLimitMinor",0)).status).isEqualTo(201);
        assertThat(govern(ent,"gulf-admin-checker","APPROVE").status).isEqualTo(200);
        assertThat(get("/accounts",subject).body.size()).isEqualTo(1);
        String disable=unique();
        assertThat(stage(disable,"gulf-admin-maker","MEMBER",Map.of("id",member,"subject",subject,"role","MAKER","active",false)).status).isEqualTo(201);
        assertThat(govern(disable,"gulf-admin-checker","APPROVE").status).isEqualTo(200);
        assertThat(get("/me",subject).status).isEqualTo(403);
        assertThat(govern(create,"gulf-admin-checker","APPROVE").status).isEqualTo(409);
        assertThat(stage(unique(),"gulf-admin-maker","MEMBER",Map.of("id",member,"subject","new-subject","role","MAKER","active",true)).status).isEqualTo(409);
        assertThat(stage(unique(),"gulf-admin-maker","MEMBER",Map.of("id","elevated","subject","elevated","role","ADMIN_CHECKER","active",true)).status).isEqualTo(400);
    }
    @Test void beneficiaryAndPolicyChangesAreReviewable()throws Exception{
        String bid="ben-"+unique(),rid=unique();
        Map<String,Object> b=Map.of("id",bid,"name","Approved synthetic supplier","country","AE","currency","AED","active",true);
        assertThat(stage(rid,"gulf-admin-maker","BENEFICIARY",b).status).isEqualTo(201);
        assertThat(quote("operating",bid,"1","gulf-maker").status).isEqualTo(404);
        assertThat(govern(rid,"gulf-admin-checker","REJECT").status).isEqualTo(200);
        assertThat(quote("operating",bid,"1","gulf-maker").status).isEqualTo(404);
        String next=unique();assertThat(stage(next,"gulf-admin-maker","BENEFICIARY",b).status).isEqualTo(201);
        assertThat(govern(next,"gulf-admin-checker","APPROVE").status).isEqualTo(200);
        assertThat(quote("operating",bid,"1","gulf-maker").status).isEqualTo(201);
        String policy=unique();
        assertThat(stage(policy,"gulf-admin-maker","POLICY",Map.of("accountId","bahrain","thresholdMinor",1,"slaMinutes",30,"approvals",3)).status).isEqualTo(201);
        assertThat(govern(policy,"gulf-admin-checker","APPROVE").status).isEqualTo(200);
        try{
            var quote=quote("bahrain","bh-supplier","1","gulf-maker");
            var payment=submit(quote.body.get("id").asText(),unique(),"gulf-maker","Three-level policy");
            assertThat(payment.status).isEqualTo(201);assertThat(payment.body.get("requiredApprovals").asInt()).isEqualTo(3);
            assertThat(decision(payment.body.get("id").asText(),"REJECT","gulf-checker").status).isEqualTo(200);
        }finally{jdbc.update("UPDATE cib_core.approval_policy SET high_value_approvals=2,second_approval_threshold_minor=1000000,sla_minutes=1440 WHERE corporate_id='gulf-demo' AND account_id='bahrain'");}
    }
    @Test void atomicBatchReplayAndInsufficientFundsRollback()throws Exception{
        long before=available();
        String q1=newQuote("10"),q2=newQuote("20"),key=unique();
        var batch=Map.of("accountId","operating","items",List.of(Map.of("quoteId",q1,"purpose","Invoice 1"),Map.of("quoteId",q2,"purpose","Invoice 2")));
        String json=JSON.writeValueAsString(batch);
        var r=request("POST","/batches",token("gulf-maker"),json,key);assertThat(r.status).as(r.toString()).isEqualTo(201);
        assertThat(available()).isEqualTo(before-3200);
        var replay=request("POST","/batches",token("gulf-maker"),json,key);assertThat(replay.status).isEqualTo(200);assertThat(replay.body.get("id").asText()).isEqualTo(r.body.get("id").asText());
        for(var p:r.body.get("payments"))assertThat(decision(p.get("id").asText(),"REJECT","gulf-checker").status).isEqualTo(200);
        assertThat(available()).isEqualTo(before);
        String big=java.math.BigDecimal.valueOf(before/2+1,2).toPlainString();
        String one=newQuote(big),two=newQuote(big);
        String over=JSON.writeValueAsString(Map.of("accountId","operating","items",List.of(Map.of("quoteId",one,"purpose","One"),Map.of("quoteId",two,"purpose","Two"))));
        assertThat(request("POST","/batches",token("gulf-maker"),over,unique()).status).isEqualTo(409);
        assertThat(available()).isEqualTo(before);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM cib_core.payment WHERE quote_id IN (?::uuid,?::uuid)",Long.class,one,two)).isZero();
    }

    @Test void realPortalBrowserFlow()throws Exception{
        org.junit.jupiter.api.Assumptions.assumeTrue("true".equals(System.getenv("CIB_RUN_PORTAL_TEST")),"Opt-in full portal integration; requires Node 24, npm ci, npm run build and Chromium");
        var process=new ProcessBuilder("node","scripts/test-enterprise-flow.ts").directory(new java.io.File("..")).redirectErrorStream(true).start();
        try{
            process.getOutputStream().write(JSON.writeValueAsBytes(Map.of("core","http://127.0.0.1:"+port,"maker",token("gulf-maker"),"checker",token("gulf-checker"),"adminMaker",token("gulf-admin-maker"),"adminChecker",token("gulf-admin-checker"))));
            process.getOutputStream().close();
            assertThat(process.waitFor(100,TimeUnit.SECONDS)).as("Full browser test completed").isTrue();
            String output=new String(process.getInputStream().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
            assertThat(process.exitValue()).as(output).isZero();
            assertThat(output).contains("PASS: actual browser");
        }finally{process.destroyForcibly();}
    }

    @Test void syntheticFxQuoteLocksExactDestinationAmountAndSourcePosting()throws Exception{
        long before=available();
        var q=quote("operating","india-supplier","10.01","gulf-maker");
        assertThat(q.status).as(q.toString()).isEqualTo(201);
        assertThat(q.body.get("receiveCurrency").asText()).isEqualTo("INR");
        assertThat(q.body.get("receiveMinor").asLong()).isEqualTo(22523);
        assertThat(q.body.get("totalMinor").asLong()).isEqualTo(1101);
        assertThat(q.body.get("fxRate").asText()).isEqualTo("22.5");
        // Changing the rate card does not mutate the locked quote.
        jdbc.update("UPDATE cib_core.fx_corridor SET rate=23 WHERE corporate_id='gulf-demo' AND source_currency='AED' AND destination_currency='INR'");
        try{
            var payment=submit(q.body.get("id").asText(),unique(),"gulf-maker","FX invoice");
            assertThat(payment.status).as(payment.toString()).isEqualTo(201);assertThat(payment.body.get("receiveMinor").asLong()).isEqualTo(22523);
            assertThat(available()).isEqualTo(before-1101);
            assertThat(decision(payment.body.get("id").asText(),"REJECT","gulf-checker").status).isEqualTo(200);
            assertThat(available()).isEqualTo(before);
            assertThat(quote("bahrain","india-supplier","1","gulf-maker").status).isEqualTo(400);
        }finally{jdbc.update("UPDATE cib_core.fx_corridor SET rate=22.5 WHERE corporate_id='gulf-demo' AND source_currency='AED' AND destination_currency='INR'");}
    }
}
