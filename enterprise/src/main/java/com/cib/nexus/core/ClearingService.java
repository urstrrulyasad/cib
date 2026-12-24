package com.cib.nexus.core;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class ClearingService {
    record Work(UUID id,String tenant,UUID paymentId){}
    private final JdbcTemplate jdbc;
    private final BankingService bank;
    ClearingService(JdbcTemplate jdbc,BankingService bank){this.jdbc=jdbc;this.bank=bank;}

    // The outbox and transfer are committed together. This worker is strictly synthetic,
    // no remote side effects and no caller-controlled settlement endpoint.
    @Transactional
    public boolean processOne(boolean simulateFailure){
        List<Work> rows=jdbc.query("""
          SELECT id,corporate_id,payment_id FROM cib_core.clearing_outbox
          WHERE state='PENDING' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
          """,(r,n)->new Work(r.getObject(1,UUID.class),r.getString(2),r.getObject(3,UUID.class)));
        if(rows.isEmpty())return false;
        var w=rows.getFirst();var p=bank.load(w.tenant(),w.paymentId(),true);
        if(!"WAITING_CLEARING".equals(p.status())||p.checkerId()==null||p.checkerId().equals(p.makerId()))throw new IllegalStateException("invalid clearing instruction");
        boolean active=Boolean.TRUE.equals(jdbc.queryForObject("""
          SELECT EXISTS(SELECT 1 FROM cib_core.beneficiary WHERE corporate_id=? AND id=? AND active)
          AND EXISTS(SELECT 1 FROM cib_core.account WHERE corporate_id=? AND id=? AND active)
          AND EXISTS(SELECT 1 FROM cib_core.corporate WHERE id=? AND active)
          """,Boolean.class,w.tenant(),p.beneficiaryId(),w.tenant(),p.accountId(),w.tenant()));
        boolean fail=simulateFailure||!active;
        if(fail)bank.release(w.tenant(),p);else bank.settle(w.tenant(),p);
        String status=fail?"FAILED":"SETTLED";
        bank.transition(w.tenant(),p,status,p.checkerId());
        bank.event(w.tenant(),p.id(),"system-clearing","SYNTHETIC_"+status);
        int updated=jdbc.update("UPDATE cib_core.clearing_outbox SET state='DONE',completed_at=clock_timestamp(),clearing_reference=? WHERE id=? AND state='PENDING'","SIM-"+w.id(),w.id());
        if(updated!=1)throw new IllegalStateException("outbox update failed");
        return true;
    }
    @Transactional
    public boolean expireOne(){
        List<Work> rows=jdbc.query("""
          SELECT id,corporate_id FROM cib_core.payment WHERE status='PENDING_APPROVAL' AND approval_expires_at<=clock_timestamp()
          ORDER BY approval_expires_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
          """,(r,n)->new Work(null,r.getString(2),r.getObject(1,UUID.class)));
        if(rows.isEmpty())return false;
        var w=rows.getFirst();var p=bank.load(w.tenant(),w.paymentId(),true);
        bank.release(w.tenant(),p);bank.transition(w.tenant(),p,"EXPIRED",null);bank.event(w.tenant(),p.id(),"system-expiry","EXPIRED");
        return true;
    }
}
