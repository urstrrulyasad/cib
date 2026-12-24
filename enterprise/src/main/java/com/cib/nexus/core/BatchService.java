package com.cib.nexus.core;

import static com.cib.nexus.core.BankingException.*;
import java.util.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

@Service
class BatchService {
    record QuoteLine(String beneficiaryId,String amount,String purpose){}
    record QuoteInstruction(String accountId,List<QuoteLine> lines){}
    record ReviewedLine(BankingService.Quote quote,String purpose){}
    record Item(UUID quoteId,String purpose){}
    record Instruction(String accountId,List<Item> items){}
    record Batch(UUID id,String accountId,List<BankingService.Payment> payments,boolean replay){}
    private final JdbcTemplate jdbc;
    private final BankingService bank;
    private final IdentityService identity;
    private final JsonMapper json=JsonMapper.builder().build();
    BatchService(JdbcTemplate jdbc,BankingService bank,IdentityService identity){this.jdbc=jdbc;this.bank=bank;this.identity=identity;}
    private static String digest(String data){
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data.getBytes(StandardCharsets.UTF_8)));}
        catch(NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
    private static void bounded(List<?> rows){if(rows==null||rows.isEmpty()||rows.size()>30||rows.stream().anyMatch(Objects::isNull))throw bad("Batch requires 1 to 30 items");}
    private static void purpose(String p){if(p==null||p.isBlank()||p.strip().length()>140||p.codePoints().anyMatch(Character::isISOControl))throw bad("Invalid payment purpose");}
    @Transactional
    public List<ReviewedLine> quote(Jwt jwt,QuoteInstruction instruction){
        if(instruction==null||instruction.accountId()==null)throw bad("Account required");
        bounded(instruction.lines());var a=identity.resolve(jwt);List<ReviewedLine> results=new ArrayList<>();long total=0;
        for(var line:instruction.lines()){purpose(line.purpose());var q=bank.quote(jwt,instruction.accountId(),line.beneficiaryId(),line.amount());total=Math.addExact(total,q.totalMinor());results.add(new ReviewedLine(q,line.purpose().strip()));}
        long available=bank.accounts(jwt).stream().filter(x->x.id().equals(instruction.accountId())).findFirst().orElseThrow(BankingException::missing).availableMinor();
        if(total>available)throw conflict("Batch total exceeds available funds");
        return results;
    }
    @Transactional
    public Batch submit(Jwt jwt,Instruction instruction,String key){
        var a=identity.resolve(jwt);identity.requireRecentMfa(jwt);
        if(instruction==null||instruction.accountId()==null||key==null||!key.matches("[A-Za-z0-9_-]{1,100}"))throw bad("Batch and idempotency key required");
        bounded(instruction.items());
        Set<UUID> quotes=new HashSet<>();
        for(var item:instruction.items()){purpose(item.purpose());if(item.quoteId()==null||!quotes.add(item.quoteId()))throw bad("Each batch item requires a unique quote");}
        String hash=digest(json.writeValueAsString(instruction));
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",(r,n)->r.getString(1),a.tenant()+":batch:"+a.id()+":"+key);
        var old=jdbc.query("SELECT id,digest,account_id FROM cib_core.payment_batch WHERE corporate_id=? AND maker_id=? AND idempotency_key=?",(r,n)->new String[]{r.getString(1),r.getString(2),r.getString(3)},a.tenant(),a.id(),key);
        if(!old.isEmpty()){
            var row=old.getFirst();if(!hash.equals(row[1]))throw conflict("Batch idempotency key already used");
            UUID bid=UUID.fromString(row[0]);var ids=jdbc.query("SELECT payment_id FROM cib_core.payment_batch_item WHERE corporate_id=? AND batch_id=? ORDER BY position",(r,n)->r.getObject(1,UUID.class),a.tenant(),bid);
            // Call submit in replay mode for each row so current initiation entitlement, maker role, and MFA still apply.
            List<BankingService.Payment> replay=new ArrayList<>();
            for(int i=0;i<ids.size();i++){var item=instruction.items().get(i);var payment=bank.submit(jwt,item.quoteId(),item.purpose(),digest("batch:"+key+":"+i)).payment();if(!payment.id().equals(ids.get(i)))throw conflict("Batch identity mismatch");replay.add(payment);}
            return new Batch(bid,row[2],replay,true);
        }
        // All quotes must belong to the same single source account. We lock the
        // account when reserving each item; any conflict aborts the entire batch.
        String acc=instruction.accountId();
        for(var item:instruction.items()){
            var matches=jdbc.query("SELECT account_id FROM cib_core.payment_quote WHERE corporate_id=? AND id=? AND maker_id=?",(r,n)->r.getString(1),a.tenant(),item.quoteId(),a.id());
            if(matches.size()!=1||!acc.equals(matches.getFirst()))throw missing();
        }
        // Sorted quote consumption isn't needed for distinct batches sharing one account:
        // competing standalone payments may still deadlock and PostgreSQL rolls back one transaction.
        UUID bid=UUID.randomUUID();jdbc.update("INSERT INTO cib_core.payment_batch(corporate_id,id,maker_id,account_id,idempotency_key,digest,item_count) VALUES(?,?,?,?,?,?,?)",a.tenant(),bid,a.id(),acc,key,hash,instruction.items().size());
        List<BankingService.Payment> results=new ArrayList<>();int i=0;
        for(var item:instruction.items()){
            var sub=bank.submit(jwt,item.quoteId(),item.purpose(),digest("batch:"+key+":"+i));
            if(sub.replay())throw conflict("Payment already submitted outside this batch");
            results.add(sub.payment());jdbc.update("INSERT INTO cib_core.payment_batch_item VALUES(?,?,?,?)",a.tenant(),bid,++i,sub.payment().id());
        }
        return new Batch(bid,acc,results,false);
    }
}
