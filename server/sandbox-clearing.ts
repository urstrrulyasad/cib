import { createHash } from 'node:crypto';
import { approvalRequests, cbaPostings, payments } from './store.ts';
import { applyPaymentClearingCallback } from './payment-factory-service.ts';
// Internal, deterministic synthetic clearing. Never calls a bank or external network.
// One durable transaction per batch; restart scans pending instructions, not volatile timers.
export function processSandboxClearing(now=Date.now(), outcome:'SETTLED'|'FAILED'='SETTLED'){
  let processed=0;
  for(const p of payments.filter(p=>p.deferredClearing&&p.status==='SENT_TO_CBA').slice(0,10)){
    if(Date.parse(p.updatedAt)>now-1500)continue;
    const approval=approvalRequests.find(a=>a.id===p.approvalRequestId&&a.corporateId===p.corporateId&&a.entityId===p.id&&a.domain==='PAYMENT');
    if(approval?.status!=='APPROVED'||!approval.callbackVerified||approval.tamperDetected||!cbaPostings.some(c=>c.paymentId===p.id&&c.corporateId===p.corporateId&&c.reconciliationStatus==='PENDING'))throw new Error('Unverified pending clearing instruction');
    const ref='SIM-'+(p.fromCountry===p.toCountry?'LOCAL':'CROSS')+'-'+createHash('sha256').update(p.id).digest('hex').slice(0,24).toUpperCase();
    applyPaymentClearingCallback({corporateId:p.corporateId,actor:{id:'system-sandbox-clearing',name:'Synthetic clearing worker'},paymentId:p.id,outcome,clearingReference:ref,correlationId:ref,simulated:true});
    processed++;
  }
  return processed;
}
