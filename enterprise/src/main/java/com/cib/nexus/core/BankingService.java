package com.cib.nexus.core;

import static com.cib.nexus.core.BankingException.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class BankingService {
    record Account(String id,String name,String currency,int minorDigits,long ledgerMinor,long availableMinor,long reservedMinor,long version) {}
    record Beneficiary(String id,String name,String country,String currency) {}
    record Quote(UUID id,String accountId,String beneficiaryId,String currency,int minorDigits,long principalMinor,long feeMinor,long totalMinor,String expiresAt) {}
    record QuoteLock(Quote quote,String maker,boolean valid) {}
    record Payment(UUID id,String accountId,String beneficiaryId,String currency,long principalMinor,long feeMinor,long totalMinor,
                   String purpose,String status,int requiredApprovals,String makerId,String checkerId,UUID quoteId,long version,String createdAt,String approvalExpiresAt) {}
    record Submission(Payment payment,boolean replay) {}
    record Posting(long sequence,UUID paymentId,String kind,String currency,String debitBucket,String creditBucket,long debitMinor,long creditMinor,long feeCreditMinor,String createdAt) {}
    record Statement(UUID paymentId,String currency,String direction,long amountMinor,String createdAt) {}
    record Scope(Account account,boolean initiate,boolean approve,long limit) {}
    record Policy(long threshold,int slaMinutes) {}
    private static final String ACCOUNT_FIELDS="a.id,a.name,a.currency,c.minor_digits,a.ledger_minor,a.available_minor,a.reserved_minor,a.version";
    private static final String PAYMENT_FIELDS="id,account_id,beneficiary_id,currency,principal_minor,fee_minor,total_minor,purpose,status,required_approvals,maker_id,checker_id,quote_id,version,created_at,approval_expires_at";
    private final JdbcTemplate jdbc;
    private final IdentityService identity;
    BankingService(JdbcTemplate jdbc,IdentityService identity){this.jdbc=jdbc;this.identity=identity;}

    private static Account account(ResultSet r)throws SQLException{
        return new Account(r.getString(1),r.getString(2),r.getString(3),r.getInt(4),r.getLong(5),r.getLong(6),r.getLong(7),r.getLong(8));
    }
    private static String time(ResultSet r,String column)throws SQLException{return r.getObject(column,OffsetDateTime.class).toInstant().toString();}
    private static Payment payment(ResultSet r,int n)throws SQLException{
        return new Payment(r.getObject("id",UUID.class),r.getString("account_id"),r.getString("beneficiary_id"),r.getString("currency"),
            r.getLong("principal_minor"),r.getLong("fee_minor"),r.getLong("total_minor"),r.getString("purpose"),r.getString("status"),r.getInt("required_approvals"),
            r.getString("maker_id"),r.getString("checker_id"),r.getObject("quote_id",UUID.class),r.getLong("version"),time(r,"created_at"),time(r,"approval_expires_at"));
    }
    private static <T> T found(List<T> rows){if(rows.size()!=1)throw missing();return rows.getFirst();}
    private static void maker(IdentityService.Actor a){if(!List.of("MAKER","TREASURER").contains(a.role()))throw forbidden();}
    private static void checker(IdentityService.Actor a){if(!List.of("CHECKER","TREASURER").contains(a.role()))throw forbidden();}
    private static void changed(int rows){if(rows!=1)throw conflict("Banking state changed; no instruction completed");}
    private Scope scope(IdentityService.Actor actor,String id,boolean lock){
        return found(jdbc.query("SELECT "+ACCOUNT_FIELDS+",e.can_initiate,e.can_approve,e.approval_limit_minor "+
          "FROM cib_core.account a JOIN cib_core.currency c ON c.code=a.currency JOIN cib_core.entitlement e "+
          "ON e.corporate_id=a.corporate_id AND e.account_id=a.id "+
          "WHERE a.corporate_id=? AND a.id=? AND e.member_id=? AND a.active AND e.can_view FOR SHARE OF e"+(lock?" FOR UPDATE OF a":""),
          (r,n)->new Scope(account(r),r.getBoolean(9),r.getBoolean(10),r.getLong(11)),actor.tenant(),id,actor.id()));
    }
    private Beneficiary beneficiary(String tenant,String id){
        return found(jdbc.query("SELECT id,name,country,currency FROM cib_core.beneficiary WHERE corporate_id=? AND id=? AND active FOR SHARE",
            (r,n)->new Beneficiary(r.getString(1),r.getString(2),r.getString(3),r.getString(4)),tenant,id));
    }
    @Transactional
    public List<Account> accounts(Jwt jwt){
        var a=identity.resolve(jwt);
        return jdbc.query("SELECT "+ACCOUNT_FIELDS+" FROM cib_core.account a JOIN cib_core.currency c ON c.code=a.currency "+
          "JOIN cib_core.entitlement e ON e.corporate_id=a.corporate_id AND e.account_id=a.id WHERE a.corporate_id=? AND e.member_id=? AND e.can_view AND a.active ORDER BY a.id",
          (r,n)->account(r),a.tenant(),a.id());
    }
    @Transactional
    public List<Beneficiary> beneficiaries(Jwt jwt){
        var a=identity.resolve(jwt);
        // Corporate allowlist only; no account coordinates or real sanctions approval.
        return jdbc.query("SELECT id,name,country,currency FROM cib_core.beneficiary WHERE corporate_id=? AND active ORDER BY id LIMIT 200",
            (r,n)->new Beneficiary(r.getString(1),r.getString(2),r.getString(3),r.getString(4)),a.tenant());
    }
    @Transactional
    public Quote quote(Jwt jwt,String accountId,String beneficiaryId,String amount){
        var a=identity.resolve(jwt);maker(a);
        var s=scope(a,accountId,false);if(!s.initiate())throw forbidden();
        var b=beneficiary(a.tenant(),beneficiaryId);
        var acc=s.account();
        if(!acc.currency().equals(b.currency()))throw bad("Only same-currency synthetic quotes are enabled");
        long principal=Money.positiveMinor(amount,acc.minorDigits()),fee=Money.fee(acc.minorDigits()),total=Math.addExact(principal,fee);
        if(total>acc.availableMinor())throw conflict("Insufficient available funds");
        UUID id=UUID.randomUUID();
        String expires=jdbc.queryForObject("""
          INSERT INTO cib_core.payment_quote(corporate_id,id,maker_id,account_id,beneficiary_id,currency,principal_minor,fee_minor,total_minor,expires_at)
          VALUES(?,?,?,?,?,?,?,?,?,clock_timestamp()+interval '5 minutes') RETURNING expires_at
          """,(r,n)->time(r,"expires_at"),a.tenant(),id,a.id(),acc.id(),b.id(),acc.currency(),principal,fee,total);
        return new Quote(id,acc.id(),b.id(),acc.currency(),acc.minorDigits(),principal,fee,total,expires);
    }
    private QuoteLock lockedQuote(String tenant,UUID id){
        return found(jdbc.query("""
          SELECT q.*,c.minor_digits, q.expires_at>clock_timestamp() AS valid
          FROM cib_core.payment_quote q JOIN cib_core.currency c ON c.code=q.currency
          WHERE q.corporate_id=? AND q.id=? FOR UPDATE OF q
          """,(r,n)->new QuoteLock(new Quote(r.getObject("id",UUID.class),r.getString("account_id"),r.getString("beneficiary_id"),r.getString("currency"),
            r.getInt("minor_digits"),r.getLong("principal_minor"),r.getLong("fee_minor"),r.getLong("total_minor"),time(r,"expires_at")),
            r.getString("maker_id"),r.getBoolean("valid")),tenant,id));
    }
    private static String digest(UUID quoteId,String purpose){
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest((quoteId+"\n"+purpose).getBytes(StandardCharsets.UTF_8)));}
        catch(NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
    @Transactional
    public Submission submit(Jwt jwt,UUID quoteId,String rawPurpose,String key){
        var a=identity.resolve(jwt);maker(a);identity.requireRecentMfa(jwt);
        if(quoteId==null||key==null||!key.matches("[A-Za-z0-9_-]{1,100}"))throw bad("Quote and valid Idempotency-Key are required");
        if(rawPurpose==null||rawPurpose.isBlank()||rawPurpose.strip().length()>140||rawPurpose.codePoints().anyMatch(Character::isISOControl))throw bad("Purpose must be 1–140 characters");
        String purpose=rawPurpose.strip(),hash=digest(quoteId,purpose);
        // Lock only the caller's idempotency scope. Collisions serialize, never bypass uniqueness.
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",(r,n)->r.getString(1),a.tenant()+":"+a.id()+":"+key);
        List<Payment> old=jdbc.query("SELECT "+PAYMENT_FIELDS+" FROM cib_core.payment WHERE corporate_id=? AND maker_id=? AND idempotency_key=?",BankingService::payment,a.tenant(),a.id(),key);
        if(!old.isEmpty()){
            Payment p=old.getFirst();
            if(!scope(a,p.accountId(),false).initiate())throw forbidden();
            String stored=jdbc.queryForObject("SELECT request_digest FROM cib_core.payment WHERE corporate_id=? AND id=?",String.class,a.tenant(),p.id());
            if(!hash.equals(stored))throw conflict("Idempotency key already used for a different instruction");
            return new Submission(p,true);
        }
        var q=lockedQuote(a.tenant(),quoteId);
        if(!q.maker().equals(a.id()))throw missing();
        if(!q.valid())throw conflict("Quote expired");
        Quote v=q.quote();
        if(!scope(a,v.accountId(),true).initiate())throw forbidden();
        if(!beneficiary(a.tenant(),v.beneficiaryId()).currency().equals(v.currency()))throw conflict("Beneficiary changed; request a fresh quote");
        if(Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM cib_core.payment WHERE corporate_id=? AND quote_id=?)",Boolean.class,a.tenant(),quoteId)))throw conflict("Quote already used");
        Policy policy=found(jdbc.query("SELECT second_approval_threshold_minor,sla_minutes FROM cib_core.approval_policy WHERE corporate_id=? AND account_id=? FOR SHARE",
            (r,n)->new Policy(r.getLong(1),r.getInt(2)),a.tenant(),v.accountId()));
        int required=v.totalMinor()>=policy.threshold()?2:1;
        UUID id=UUID.randomUUID();
        jdbc.update("""
          INSERT INTO cib_core.payment(corporate_id,id,quote_id,account_id,beneficiary_id,maker_id,currency,principal_minor,fee_minor,total_minor,purpose,idempotency_key,request_digest,required_approvals,status,approval_expires_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING_APPROVAL',clock_timestamp()+?*interval '1 minute')
          """,a.tenant(),id,quoteId,v.accountId(),v.beneficiaryId(),a.id(),v.currency(),v.principalMinor(),v.feeMinor(),v.totalMinor(),purpose,key,hash,required,policy.slaMinutes());
        changed(jdbc.update("""
          UPDATE cib_core.account SET available_minor=available_minor-?,reserved_minor=reserved_minor+?,version=version+1
          WHERE corporate_id=? AND id=? AND active AND available_minor>=?
          """,v.totalMinor(),v.totalMinor(),a.tenant(),v.accountId(),v.totalMinor()));
        Payment p=load(a.tenant(),id,false);
        posting(a.tenant(),p,"RESERVE");event(a.tenant(),p.id(),a.id(),"SUBMITTED");
        return new Submission(p,false);
    }
    Payment load(String tenant,UUID id,boolean lock){
        return found(jdbc.query("SELECT "+PAYMENT_FIELDS+" FROM cib_core.payment WHERE corporate_id=? AND id=?"+(lock?" FOR UPDATE":""),BankingService::payment,tenant,id));
    }
    @Transactional
    public Payment get(Jwt jwt,UUID id){
        var a=identity.resolve(jwt);Payment p=load(a.tenant(),id,false);
        scope(a,p.accountId(),false);return p;
    }
    @Transactional
    public List<Payment> payments(Jwt jwt,String accountId){
        var a=identity.resolve(jwt);scope(a,accountId,false);
        return jdbc.query("SELECT "+PAYMENT_FIELDS+" FROM cib_core.payment WHERE corporate_id=? AND account_id=? ORDER BY created_at DESC,id LIMIT 200",BankingService::payment,a.tenant(),accountId);
    }
    @Transactional
    public Payment decide(Jwt jwt,UUID id,String action){
        var a=identity.resolve(jwt);checker(a);identity.requireRecentMfa(jwt);
        if(!"APPROVE".equals(action)&&!"REJECT".equals(action))throw bad("Action must be APPROVE or REJECT");
        Payment p=load(a.tenant(),id,true);
        Scope s=scope(a,p.accountId(),false);
        if(!s.approve()||a.id().equals(p.makerId())||p.totalMinor()>s.limit())throw forbidden();
        if(!"PENDING_APPROVAL".equals(p.status()))throw conflict("Payment is not pending approval");
        boolean fresh=Boolean.TRUE.equals(jdbc.queryForObject("SELECT approval_expires_at>clock_timestamp() FROM cib_core.payment WHERE corporate_id=? AND id=?",Boolean.class,a.tenant(),id));
        if(!fresh)throw conflict("Approval expired");
        if(Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM cib_core.payment_decision WHERE corporate_id=? AND payment_id=? AND actor_id=?)",Boolean.class,a.tenant(),id,a.id())))
            throw conflict("Checker has already decided this instruction");
        if("APPROVE".equals(action))beneficiary(a.tenant(),p.beneficiaryId());
        jdbc.update("INSERT INTO cib_core.payment_decision(corporate_id,payment_id,actor_id,action) VALUES(?,?,?,?)",a.tenant(),id,a.id(),action);
        if("APPROVE".equals(action)){
            int decisions=jdbc.queryForObject("SELECT count(*) FROM cib_core.payment_decision WHERE corporate_id=? AND payment_id=? AND action='APPROVE'",Integer.class,a.tenant(),id);
            if(decisions<p.requiredApprovals()){
                event(a.tenant(),id,a.id(),"STAGE_APPROVED");return load(a.tenant(),id,false);
            }
            transition(a.tenant(),p,"WAITING_CLEARING",a.id());
            jdbc.update("INSERT INTO cib_core.clearing_outbox(id,corporate_id,payment_id,state) VALUES(?,?,?,'PENDING')",UUID.randomUUID(),a.tenant(),id);
            event(a.tenant(),id,a.id(),"APPROVED");
        }else{
            release(a.tenant(),p);transition(a.tenant(),p,"REJECTED",a.id());event(a.tenant(),id,a.id(),"REJECTED");
        }
        return load(a.tenant(),id,false);
    }
    void transition(String tenant,Payment p,String status,String checkerId){
        changed(jdbc.update("UPDATE cib_core.payment SET status=?,checker_id=?,version=version+1,updated_at=clock_timestamp() WHERE corporate_id=? AND id=? AND version=? AND status=?",
            status,checkerId,tenant,p.id(),p.version(),p.status()));
    }
    void release(String tenant,Payment p){
        changed(jdbc.update("UPDATE cib_core.account SET available_minor=available_minor+?,reserved_minor=reserved_minor-?,version=version+1 WHERE corporate_id=? AND id=? AND reserved_minor>=?",
            p.totalMinor(),p.totalMinor(),tenant,p.accountId(),p.totalMinor()));
        posting(tenant,p,"RELEASE");
    }
    void settle(String tenant,Payment p){
        changed(jdbc.update("UPDATE cib_core.account SET ledger_minor=ledger_minor-?,reserved_minor=reserved_minor-?,version=version+1 WHERE corporate_id=? AND id=? AND reserved_minor>=? AND ledger_minor>=?",
            p.totalMinor(),p.totalMinor(),tenant,p.accountId(),p.totalMinor(),p.totalMinor()));
        posting(tenant,p,"SETTLE");
    }
    private void posting(String tenant,Payment p,String kind){
        String debit=kind.equals("RESERVE")?"AVAILABLE":"RESERVED",credit=kind.equals("RESERVE")?"RESERVED":kind.equals("RELEASE")?"AVAILABLE":"CLEARING";
        long fee=kind.equals("SETTLE")?p.feeMinor():0,creditMinor=p.totalMinor()-fee;
        jdbc.update("INSERT INTO cib_core.payment_journal(corporate_id,payment_id,kind,currency,debit_bucket,credit_bucket,debit_minor,credit_minor,fee_credit_minor) VALUES(?,?,?,?,?,?,?,?,?)",
            tenant,p.id(),kind,p.currency(),debit,credit,p.totalMinor(),creditMinor,fee);
    }
    void event(String tenant,UUID id,String actor,String kind){
        jdbc.update("INSERT INTO cib_core.payment_event(corporate_id,payment_id,actor_id,event_type) VALUES(?,?,?,?)",tenant,id,actor,kind);
    }
    @Transactional
    public List<Posting> journal(Jwt jwt,String accountId){
        var a=identity.resolve(jwt);scope(a,accountId,false);
        return jdbc.query("""
          SELECT j.* FROM cib_core.payment_journal j JOIN cib_core.payment p ON p.corporate_id=j.corporate_id AND p.id=j.payment_id
          WHERE j.corporate_id=? AND p.account_id=? ORDER BY j.sequence DESC LIMIT 500
          """,(r,n)->new Posting(r.getLong("sequence"),r.getObject("payment_id",UUID.class),r.getString("kind"),r.getString("currency"),
          r.getString("debit_bucket"),r.getString("credit_bucket"),r.getLong("debit_minor"),r.getLong("credit_minor"),r.getLong("fee_credit_minor"),time(r,"created_at")),a.tenant(),accountId);
    }
    @Transactional
    public List<Statement> statement(Jwt jwt,String accountId){
        var a=identity.resolve(jwt);scope(a,accountId,false);
        return jdbc.query("""
          SELECT j.payment_id,j.currency,j.debit_minor,j.created_at FROM cib_core.payment_journal j
          JOIN cib_core.payment p ON p.corporate_id=j.corporate_id AND p.id=j.payment_id
          WHERE j.corporate_id=? AND p.account_id=? AND j.kind='SETTLE' ORDER BY j.sequence DESC LIMIT 500
          """,(r,n)->new Statement(r.getObject("payment_id",UUID.class),r.getString("currency"),"DEBIT",r.getLong("debit_minor"),time(r,"created_at")),a.tenant(),accountId);
    }
}
