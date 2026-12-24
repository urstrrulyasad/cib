package com.cib.nexus.core;

import static com.cib.nexus.core.BankingException.*;
import java.util.*;
import java.time.OffsetDateTime;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

@Service
class GovernanceService {
    record Change(String kind,Map<String,Object> payload){}
    record Request(UUID id,String kind,String target,String payload,String makerId,String checkerId,String status,String createdAt,String expiresAt){}
    record Member(String id,String subject,String role,boolean active){}
    record Account(String id,String name,String currency,int minorDigits){}
    record Beneficiary(String id,String name,String country,String currency,boolean active){}
    record Entitlement(String memberId,String accountId,boolean canView,boolean canInitiate,boolean canApprove,long approvalLimitMinor){}
    record Policy(String accountId,long thresholdMinor,int slaMinutes,int approvals){}
    record Overview(List<Member> members,List<Account> accounts,List<Beneficiary> beneficiaries,List<Entitlement> entitlements,List<Policy> policies,List<Request> requests){}
    private final JdbcTemplate jdbc;
    private final IdentityService identity;
    private final String issuer;
    private final JsonMapper json=JsonMapper.builder().build();
    GovernanceService(JdbcTemplate jdbc,IdentityService identity,@Value("${cib.oidc.issuer}") String issuer){this.jdbc=jdbc;this.identity=identity;this.issuer=issuer;}
    private static void admin(IdentityService.Actor a){if(!Set.of("ADMIN_MAKER","ADMIN_CHECKER").contains(a.role()))throw forbidden();}
    private static Request row(java.sql.ResultSet r,int n)throws java.sql.SQLException{
        return new Request(r.getObject("id",UUID.class),r.getString("kind"),r.getString("target"),r.getString("payload"),r.getString("maker_id"),
          r.getString("checker_id"),r.getString("status"),r.getObject("created_at",OffsetDateTime.class).toInstant().toString(),r.getObject("expires_at",OffsetDateTime.class).toInstant().toString());
    }
    @Transactional
    public Overview overview(Jwt jwt){
        var a=identity.resolve(jwt);admin(a);String t=a.tenant();
        return new Overview(
          jdbc.query("SELECT id,subject,role,active FROM cib_core.member WHERE corporate_id=? ORDER BY id LIMIT 1000",(r,n)->new Member(r.getString(1),r.getString(2),r.getString(3),r.getBoolean(4)),t),
          jdbc.query("SELECT a.id,a.name,a.currency,c.minor_digits FROM cib_core.account a JOIN cib_core.currency c ON c.code=a.currency WHERE corporate_id=? ORDER BY a.id LIMIT 500",(r,n)->new Account(r.getString(1),r.getString(2),r.getString(3),r.getInt(4)),t),
          jdbc.query("SELECT id,name,country,currency,active FROM cib_core.beneficiary WHERE corporate_id=? ORDER BY id LIMIT 1000",(r,n)->new Beneficiary(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getBoolean(5)),t),
          jdbc.query("SELECT member_id,account_id,can_view,can_initiate,can_approve,approval_limit_minor FROM cib_core.entitlement WHERE corporate_id=? ORDER BY member_id,account_id LIMIT 2000",(r,n)->new Entitlement(r.getString(1),r.getString(2),r.getBoolean(3),r.getBoolean(4),r.getBoolean(5),r.getLong(6)),t),
          jdbc.query("SELECT account_id,second_approval_threshold_minor,sla_minutes,high_value_approvals FROM cib_core.approval_policy WHERE corporate_id=? ORDER BY account_id LIMIT 500",(r,n)->new Policy(r.getString(1),r.getLong(2),r.getInt(3),r.getInt(4)),t),
          jdbc.query("SELECT * FROM cib_core.governance_request WHERE corporate_id=? ORDER BY created_at DESC,id LIMIT 200",GovernanceService::row,t));
    }
    private static String string(Map<String,Object> p,String key,int max){
        if(!(p.get(key) instanceof String s)||s.isBlank()||s.length()>max||!s.equals(s.strip())||s.codePoints().anyMatch(Character::isISOControl))throw bad("Invalid "+key);
        return s;
    }
    private static String id(Map<String,Object> p,String key){String s=string(p,key,64);if(!s.matches("[A-Za-z0-9_-]{1,64}"))throw bad("Invalid identifier");return s;}
    private static boolean bool(Map<String,Object> p,String key){if(!(p.get(key) instanceof Boolean b))throw bad("Invalid "+key);return b;}
    private static long integer(Map<String,Object> p,String key,long min,long max){
        Object v=p.get(key);if(!(v instanceof Integer||v instanceof Long))throw bad("Invalid integer "+key);
        long n=((Number)v).longValue();if(n<min||n>max)throw bad("Invalid range "+key);return n;
    }
    private static void fields(Map<String,Object> p,String... keys){if(!p.keySet().equals(Set.of(keys)))throw bad("Invalid change fields");}
    private boolean exists(String sql,Object... args){return Boolean.TRUE.equals(jdbc.queryForObject(sql,Boolean.class,args));}
    @Transactional
    public Request stage(Jwt jwt,UUID requestId,Change change){
        var a=identity.resolve(jwt);if(!a.role().equals("ADMIN_MAKER"))throw forbidden();identity.requireRecentMfa(jwt);
        if(requestId==null||change==null||change.kind()==null||change.payload()==null)throw bad("Change required");
        var p=new LinkedHashMap<>(change.payload());String t=a.tenant(),target;
        switch(change.kind()){
          case "MEMBER" -> {
            fields(p,"id","subject","role","active");target=id(p,"id");string(p,"subject",250);bool(p,"active");
            if(!Set.of("MAKER","CHECKER","TREASURER","VIEWER").contains(string(p,"role",20)))throw bad("Role cannot be assigned");
            if(exists("SELECT EXISTS(SELECT 1 FROM cib_core.member WHERE corporate_id=? AND id=? AND (role IN ('ADMIN_MAKER','ADMIN_CHECKER') OR subject<>? OR issuer<>?))",t,target,p.get("subject"),issuer))throw conflict("Identity cannot be rebound");
            p.put("issuer",issuer);
          }
          case "ENTITLEMENT" -> {
            fields(p,"memberId","accountId","canView","canInitiate","canApprove","approvalLimitMinor");
            String m=id(p,"memberId"), acc=id(p,"accountId");target=m+":"+acc;
            boolean view=bool(p,"canView"),initiate=bool(p,"canInitiate"),approve=bool(p,"canApprove");
            long lim=integer(p,"approvalLimitMinor",0,9000000000000000L);
            if((!view&&(initiate||approve))||(!approve&&lim!=0)||(approve&&lim==0))throw bad("Invalid entitlement");
            if(!exists("SELECT EXISTS(SELECT 1 FROM cib_core.member WHERE corporate_id=? AND id=? AND active AND role NOT IN ('ADMIN_MAKER','ADMIN_CHECKER'))",t,m)
               ||!exists("SELECT EXISTS(SELECT 1 FROM cib_core.account WHERE corporate_id=? AND id=? AND active)",t,acc))throw missing();
          }
          case "BENEFICIARY" -> {
            fields(p,"id","name","country","currency","active");target=id(p,"id");string(p,"name",160);bool(p,"active");
            if(!string(p,"country",2).matches("[A-Z]{2}")||!exists("SELECT EXISTS(SELECT 1 FROM cib_core.currency WHERE code=?)",string(p,"currency",3)))throw bad("Invalid country or currency");
            if(exists("SELECT EXISTS(SELECT 1 FROM cib_core.beneficiary WHERE corporate_id=? AND id=? AND (name<>? OR country<>? OR currency<>?))",t,target,p.get("name"),p.get("country"),p.get("currency")))throw conflict("Beneficiary details cannot be replaced");
          }
          case "POLICY" -> {
            fields(p,"accountId","thresholdMinor","slaMinutes","approvals");target=id(p,"accountId");
            integer(p,"thresholdMinor",1,9000000000000000L);integer(p,"slaMinutes",1,10080);integer(p,"approvals",1,5);
            if(!exists("SELECT EXISTS(SELECT 1 FROM cib_core.account WHERE corporate_id=? AND id=? AND active)",t,target))throw missing();
          }
          default -> throw bad("Unsupported change");
        }
        String payload=json.writeValueAsString(p);
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",(r,n)->r.getString(1),t+":governance:"+requestId);
        List<Request> old=jdbc.query("SELECT * FROM cib_core.governance_request WHERE corporate_id=? AND id=? AND maker_id=? AND kind=? AND target=? AND payload=?::jsonb",GovernanceService::row,t,requestId,a.id(),change.kind(),target,payload);
        if(!old.isEmpty())return old.getFirst();
        jdbc.update("UPDATE cib_core.governance_request SET status='EXPIRED',decided_at=clock_timestamp() WHERE corporate_id=? AND kind=? AND target=? AND status='PENDING' AND expires_at<=clock_timestamp()",t,change.kind(),target);
        try{jdbc.update("INSERT INTO cib_core.governance_request(corporate_id,id,maker_id,kind,target,payload) VALUES(?,?,?,?,?,?::jsonb)",t,requestId,a.id(),change.kind(),target,payload);}
        catch(DataAccessException e){throw conflict("A change for this target or request already exists");}
        return jdbc.query("SELECT * FROM cib_core.governance_request WHERE corporate_id=? AND id=?",GovernanceService::row,t,requestId).getFirst();
    }
    @Transactional
    public Request decide(Jwt jwt,UUID id,String action){
        var a=identity.resolve(jwt);if(!a.role().equals("ADMIN_CHECKER"))throw forbidden();identity.requireRecentMfa(jwt);
        if(!"APPROVE".equals(action)&&!"REJECT".equals(action))throw bad("Invalid action");
        List<Request> rows=jdbc.query("SELECT * FROM cib_core.governance_request WHERE corporate_id=? AND id=?",GovernanceService::row,a.tenant(),id);
        if(rows.isEmpty())throw missing();
        if(!rows.getFirst().status().equals("PENDING"))throw conflict("Request already decided");
        try{jdbc.queryForObject("SELECT cib_core.decide_governance(?,?,?,?)",String.class,a.tenant(),id,a.id(),action);}
        catch(DataAccessException e){throw conflict("Change no longer satisfies approval requirements");}
        return jdbc.query("SELECT * FROM cib_core.governance_request WHERE corporate_id=? AND id=?",GovernanceService::row,a.tenant(),id).getFirst();
    }
}
