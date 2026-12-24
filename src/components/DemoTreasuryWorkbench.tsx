import {useEffect,useState} from 'react';
import {TreasuryWorkbench,type ErpDraft} from './TreasuryWorkbench';
import {fetchApiJson,apiErrorMessage} from '../lib/api-error';
import {tenantHeaders} from '../lib/cib-api';

type Scope={accounts:{id:string;name:string;currency:string;canDebit:boolean}[];beneficiaries:{id:string;name:string}[];actor:{id:string;role:string};corporate:{id:string}};
/** Use the same server-scoped entitlement response as the pilot, not the legacy workspace inventory. */
export function DemoTreasuryWorkbench({corporateId,actorId,mode,onDraft}:{corporateId:string;actorId:string;mode:'cash'|'erp'|'statement';onDraft:(draft:ErpDraft)=>void}){
 const [scope,setScope]=useState<Scope|null>(null),[error,setError]=useState('');
 useEffect(()=>{
   let active=true;
   fetchApiJson<Scope>('/api/pilot/v1/workspace',{headers:tenantHeaders(corporateId,actorId)}).then(data=>{
    if(active&&data.corporate.id===corporateId&&data.actor.id===actorId)setScope(data);
   }).catch(e=>{if(active)setError(apiErrorMessage(e,'Could not load the entitled workspace.'));});
   return ()=>{active=false;};
 },[corporateId,actorId]);
 if(error)return <p className="pilot-error" role="alert">{error}</p>;
 if(!scope)return <p>Loading entitled accounts…</p>;
 if(mode==='erp'&&(!scope.accounts.some(a=>a.canDebit)||!['MAKER','TREASURER','CORP_ADMIN'].includes(scope.actor.role)))return <section className="surface"><h2>ERP payment review</h2><p>ERP payment preparation requires a maker with debit-account rights.</p></section>;
 return <TreasuryWorkbench mode={mode} lang="en" accounts={scope.accounts} beneficiaries={scope.beneficiaries} onDraft={onDraft} apiHeaders={tenantHeaders(corporateId,actorId)} journalEnabled={false}/>;
}
