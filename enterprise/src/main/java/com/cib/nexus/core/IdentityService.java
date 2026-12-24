package com.cib.nexus.core;

import java.time.Instant;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;

@Service
class IdentityService {
    record Actor(String tenant,String id,String role) {}
    private final JdbcTemplate jdbc;
    private final String requiredAcr;
    IdentityService(JdbcTemplate jdbc,@Value("${cib.oidc.acr}") String requiredAcr){this.jdbc=jdbc;this.requiredAcr=requiredAcr;}
    Actor resolve(Jwt jwt){
        if(jwt==null||jwt.getIssuer()==null)throw BankingException.forbidden();
        List<Actor> rows=jdbc.query("""
            SELECT m.corporate_id,m.id,m.role FROM cib_core.member m JOIN cib_core.corporate c ON c.id=m.corporate_id
            WHERE m.issuer=? AND m.subject=? AND m.active AND c.active FOR SHARE OF m,c
            """,(rs,i)->new Actor(rs.getString(1),rs.getString(2),rs.getString(3)),jwt.getIssuer().toString(),jwt.getSubject());
        if(rows.size()!=1)throw BankingException.forbidden();
        return rows.getFirst();
    }
    void requireRecentMfa(Jwt jwt){
        if(!requiredAcr.equals(jwt.getClaims().get("acr")))throw BankingException.forbidden();
        Object raw=jwt.getClaims().get("auth_time");
        Instant auth;
        try{auth=raw instanceof Instant i?i:raw instanceof Number n?Instant.ofEpochSecond(n.longValue()):raw instanceof java.util.Date d?d.toInstant():null;}
        catch(RuntimeException ex){throw BankingException.forbidden();}
        Instant now=Instant.now();
        if(auth==null||auth.isBefore(now.minusSeconds(300))||auth.isAfter(now.plusSeconds(5)))throw BankingException.forbidden();
    }
}
