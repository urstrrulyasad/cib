import { DomainHttpError } from './approval-engine.ts';
import { strictAiAccounts } from './ai-service.ts';
import { fromMinor, minorDigits, parseMinor, positiveMoney } from './money.ts';
import { beneficiaries, ledgerEntries } from './store.ts';

const invalid=(message:string)=>new DomainHttpError(400,message);
function record(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid('Invalid row');
  return value as Record<string,unknown>;
}
function rows(input:unknown,limit:number){
  if(!Array.isArray(input)||input.length<1||input.length>limit)throw invalid('Provide 1 to '+limit+' rows');
  return input;
}
function accountFor(corporateId:string,actorId:string,id:unknown){
  const a=strictAiAccounts(corporateId,actorId).find(a=>a.id===id);
  if(!a)throw new DomainHttpError(403,'Account entitlement required');
  return a;
}
function isoDay(value:unknown):string {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw invalid('Use YYYY-MM-DD dates');
  const d=new Date(value+'T00:00:00Z');
  if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==value)throw invalid('Invalid calendar date');
  return value;
}
const day=(time:number)=>new Date(time).toISOString().slice(0,10);
const MS_DAY=86400000;
// Forecast is explicitly user-entered scenario arithmetic, not a predictive model or bank forecast.
export function planCash(corporateId:string,actorId:string,accountId:unknown,input:unknown,now=Date.now()){
  const account=accountFor(corporateId,actorId,accountId);
  const start=day(now),end=day(now+29*MS_DAY);
  const flows=new Map<string,bigint>();
  for(const raw of rows(input,200)){
    const r=record(raw),date=isoDay(r.date);
    if(date<start||date>end)throw invalid('Scenario date must fit the next 30 UTC calendar days');
    if(r.direction!=='IN'&&r.direction!=='OUT')throw invalid('Direction must be IN or OUT');
    const amount=positiveMoney(r.amount,account.currency),minor=parseMinor(amount,account.currency);
    flows.set(date,(flows.get(date)??0n)+(r.direction==='IN'?minor:-minor));
  }
  const opening=parseMinor(account.availableBalance.toFixed(minorDigits(account.currency)),account.currency);
  let current=opening,lowest=opening,firstShortfall:string|null=null;
  const daily=Array.from({length:30},(_,i)=>{
    const date=day(now+i*MS_DAY),net=flows.get(date)??0n;
    current+=net;if(current<lowest)lowest=current;if(current<0n&&!firstShortfall)firstShortfall=date;
    return {date,net:fromMinor(net,account.currency),closing:fromMinor(current,account.currency)};
  });
  return {accountId:account.id,currency:account.currency,start,end,opening:fromMinor(opening,account.currency),closing:fromMinor(current,account.currency),lowest:fromMinor(lowest,account.currency),firstShortfall,daily};
}
// ERP preview only: checks entitlement, approved counterparty, exact precision, duplicate references and
// principal availability. A selected row still goes through ordinary quote, MFA and maker-checker.
export function previewErp(corporateId:string,actor:{id:string;role:string},input:unknown){
  if(!['MAKER','TREASURER','CORP_ADMIN'].includes(actor.role))throw new DomainHttpError(403,'Maker role required');
  const scope=new Set(strictAiAccounts(corporateId,actor.id,'INITIATE_PAYMENT').map(a=>a.id));
  const visible=strictAiAccounts(corporateId,actor.id).filter(a=>scope.has(a.id));
  const batch=rows(input,100).map(record);
  const counts=new Map<string,number>();
  for(const r of batch){if(typeof r.reference==='string'){const key=r.reference.trim().toUpperCase();counts.set(key,(counts.get(key)??0)+1);}}
  return batch.map((r,index)=>{
    const reference=typeof r.reference==='string'?r.reference.trim():'';
    const error=(reason:string)=>({row:index+1,reference:reference.slice(0,64),status:'INVALID' as const,reason});
    if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(reference))return error('Invalid ERP reference');
    if((counts.get(reference.toUpperCase())??0)>1)return error('Duplicate reference in file');
    const account=visible.find(a=>a.id===r.accountId);
    if(!account)return error('Source account not available');
    const ben=beneficiaries.find(b=>b.id===r.beneficiaryId&&b.corporateId===corporateId&&b.status==='ACTIVE'&&b.sanctionsStatus==='CLEAR');
    if(!ben)return error('Approved beneficiary not available');
    const purpose=typeof r.purpose==='string'?r.purpose.trim():'';
    if(!purpose||purpose.length>140||/[\u0000-\u001f\u007f]/.test(purpose))return error('Payment purpose required (140 characters maximum)');
    let amount:number;
    try{amount=positiveMoney(r.amount,account.currency);}catch{return error('Invalid amount or currency precision');}
    if(amount>account.availableBalance)return error('Principal exceeds available funds');
    return {row:index+1,reference,status:'READY' as const,accountId:account.id,beneficiaryId:ben.id,beneficiaryName:ben.name,amount:amount.toFixed(minorDigits(account.currency)),currency:account.currency,purpose};
  });
}
export function statementRows(corporateId:string,actorId:string,accountId:unknown){
  const a=accountFor(corporateId,actorId,accountId);
  return ledgerEntries.filter(e=>e.corporateId===corporateId&&e.accountId===a.id).sort((x,y)=>y.createdAt.localeCompare(x.createdAt)).slice(0,500).map(e=>({
    reference:e.reference,direction:e.direction,amount:e.amount.toFixed(minorDigits(e.currency)),currency:e.currency,createdAt:e.createdAt,
  }));
}
