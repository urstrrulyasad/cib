import { DomainHttpError } from './approval-engine.ts';
import { strictAiAccounts } from './ai-service.ts';
import { ledgerEntries } from './store.ts';
import { parseMinor } from './money.ts';

// Read-only upload-free reconciliation, never creates a posting or marks a statement settled.
export function reconcileStatement(corporateId:string,actor:{id:string},accountId:string,input:unknown){
 const account=strictAiAccounts(corporateId,actor.id,'VIEW_BALANCE').find(a=>a.id===accountId);
 if(!account)throw new DomainHttpError(403,'Statement account entitlement required');
 if(!Array.isArray(input)||input.length===0||input.length>200)throw new DomainHttpError(400,'Provide 1 to 200 statement rows');
 const ledger=ledgerEntries.filter(e=>e.corporateId===corporateId&&e.accountId===accountId);
 const used=new Set<string>();
 const normalized=input.map((raw,i)=>{
   if(!raw||typeof raw!=='object'||typeof raw.reference!=='string'||raw.reference.length>100||!raw.reference.trim()||raw.currency!==account.currency||!['DEBIT','CREDIT'].includes(raw.direction))throw new DomainHttpError(400,'Invalid statement row '+(i+1));
   const minor=parseMinor(raw.amount,account.currency);
   if(minor<=0n)throw new DomainHttpError(400,'Positive statement amount required');
   return {row:i+1,reference:raw.reference.trim().toUpperCase(),direction:raw.direction,currency:raw.currency,minor};
 });
 const count=new Map<string,number>();
 const key=(r:typeof normalized[number])=>[r.reference,r.direction,r.currency,String(r.minor)].join('|');
 for(const r of normalized)count.set(key(r),(count.get(key(r))??0)+1);
 return normalized.map(row=>{
   const candidates=ledger.filter(e=>e.reference.toUpperCase()===row.reference&&e.direction===row.direction&&e.currency===row.currency&&parseMinor(e.amount,e.currency)===row.minor);
   if((count.get(key(row))??0)>1 || candidates.length>1 || (candidates.length===1&&used.has(candidates[0].id)))return {row:row.row,reference:row.reference,status:'AMBIGUOUS'};
   if(!candidates.length)return {row:row.row,reference:row.reference,status:'UNMATCHED'};
   used.add(candidates[0].id);return {row:row.row,reference:row.reference,status:'MATCHED',ledgerEntryId:candidates[0].id};
 });
}
