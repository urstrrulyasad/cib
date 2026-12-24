import type { Account, PaymentOrder } from './types.ts';
import { minorDigits } from './money.ts';

type Bucket='AVAILABLE'|'RESERVED'|'CLEARING'|'FEE';
type Leg={bucket:Bucket;side:'DEBIT'|'CREDIT';minor:string};
export type PaymentJournalEvent={corporateId:string;accountId:string;paymentId:string;currency:string;transition:'RESERVE'|'RELEASE'|'SETTLE';legs:Leg[]};
type Snapshot={accounts:Account[];payments:PaymentOrder[]};
const held=(status:PaymentOrder['status'])=>status==='PENDING_APPROVAL'||status==='SENT_TO_CBA'||status==='APPROVED';
const minor=(value:number,currency:string)=>{
  const factor=10**minorDigits(currency),rounded=Math.round(value*factor);
  if(!Number.isSafeInteger(rounded)||rounded<0||Math.abs(value*factor-rounded)>0.00001)throw new Error('Invalid stored monetary precision');
  return BigInt(rounded);
};
export function validateBalanced(event:PaymentJournalEvent){
  let sum=0n;
  for(const leg of event.legs){
    if(!/^[1-9]\d*$/.test(leg.minor)||!['AVAILABLE','RESERVED','CLEARING','FEE'].includes(leg.bucket)||!['DEBIT','CREDIT'].includes(leg.side))throw new Error('Invalid journal leg');
    sum+=(leg.side==='DEBIT'?1n:-1n)*BigInt(leg.minor);
  }
  if(sum!==0n||event.legs.length<2)throw new Error('Unbalanced payment journal');
}
// A source-currency control-account journal. Baseline balances are not historical postings.
// Validate all account balance deltas against the derived posting transitions before persistence.
export function derivePaymentJournal(beforeJson:string,afterJson:string):PaymentJournalEvent[]{
  const before=JSON.parse(beforeJson) as Snapshot,after=JSON.parse(afterJson) as Snapshot;
  const oldPayments=new Map(before.payments.map(p=>[p.id,p]));
  const oldAccounts=new Map(before.accounts.map(a=>[a.id,a]));
  const changes=new Map<string,{available:bigint;reserved:bigint;ledger:bigint}>();
  const events:PaymentJournalEvent[]=[];
  for(const p of after.payments){
    const old=oldPayments.get(p.id);
    if(old&&JSON.stringify([old.corporateId,old.fromAccountId,old.currency,old.amount,old.feeAmount,old.chargeBearer])!==JSON.stringify([p.corporateId,p.fromAccountId,p.currency,p.amount,p.feeAmount,p.chargeBearer]))throw new Error('Payment posting attributes changed');
    const account=oldAccounts.get(p.fromAccountId);
    if(!old && !held(p.status))throw new Error('New payment must reserve funds');
    let transition:PaymentJournalEvent['transition']|undefined;
    if(!old&&held(p.status))transition='RESERVE';
    else if(old&&held(old.status)&&p.status==='SETTLED')transition='SETTLE';
    else if(old&&held(old.status)&&(p.status==='FAILED'||p.status==='REJECTED'))transition='RELEASE';
    else if(old&&old.status!==p.status&&!(held(old.status)&&held(p.status)))throw new Error('Invalid payment journal transition');
    if(!transition)continue;
    if(!account||account.corporateId!==p.corporateId||account.currency!==p.currency)throw new Error('Payment source account mismatch');
    const amount=minor(p.amount,p.currency),fee=minor(p.feeAmount??0,p.currency),total=amount+(p.chargeBearer==='BEN'?0n:fee);
    const clearing=total-fee;
    if(amount<=0n||clearing<=0n)throw new Error('Invalid principal/fee posting');
    const legs:Leg[]=[];
    const leg=(bucket:Bucket,side:Leg['side'],value:bigint)=>{if(value>0n)legs.push({bucket,side,minor:String(value)});};
    const d=changes.get(account.id)??{available:0n,reserved:0n,ledger:0n};
    if(transition==='RESERVE'){leg('AVAILABLE','DEBIT',total);leg('RESERVED','CREDIT',total);d.available-=total;d.reserved+=total;}
    if(transition==='RELEASE'){leg('RESERVED','DEBIT',total);leg('AVAILABLE','CREDIT',total);d.available+=total;d.reserved-=total;}
    if(transition==='SETTLE'){leg('RESERVED','DEBIT',total);leg('CLEARING','CREDIT',clearing);leg('FEE','CREDIT',fee);d.reserved-=total;d.ledger-=total;}
    changes.set(account.id,d);
    const e:PaymentJournalEvent={corporateId:p.corporateId,accountId:p.fromAccountId,paymentId:p.id,currency:p.currency,transition,legs};
    validateBalanced(e);events.push(e);
  }
  if(after.payments.length<before.payments.length||before.payments.some(p=>!after.payments.some(q=>q.id===p.id)))throw new Error('Payment history cannot be removed');
  if(after.accounts.length!==before.accounts.length)throw new Error('Unexpected account inventory change');
  for(const account of after.accounts){
    const old=oldAccounts.get(account.id),d=changes.get(account.id)??{available:0n,reserved:0n,ledger:0n};
    if(!old||old.currency!==account.currency||old.corporateId!==account.corporateId||
      minor(account.availableBalance,account.currency)-minor(old.availableBalance,account.currency)!==d.available||
      minor(account.holdAmount,account.currency)-minor(old.holdAmount,account.currency)!==d.reserved||
      minor(account.ledgerBalance,account.currency)-minor(old.ledgerBalance,account.currency)!==d.ledger)throw new Error('Unexplained account balance change');
  }
  return events;
}
