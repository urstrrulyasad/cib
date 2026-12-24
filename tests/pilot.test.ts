import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import * as oidc from 'openid-client';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {createCibApiRouter} from '../server/routes.ts';
import {DurableState,captureDomain,restoreDomain} from '../server/durable-state.ts';
import {positiveMoney,addMoney,subtractMoney,debitTotal,minorDigits} from '../server/money.ts';
import {accountLinks,accounts,payments,ledgerEntries} from '../server/store.ts';
import {processSandboxClearing} from '../server/sandbox-clearing.ts';
import {reconcileStatement} from '../server/reconciliation.ts';
import {issueBffSession} from '../server/bff-aggregator.ts';
import type {PilotIdentityConfig} from '../server/pilot-auth.ts';

const origin='https://pilot.example';
const dbDir=fs.mkdtempSync(path.join(os.tmpdir(),'cib-pilot-'));
const dbPath=path.join(dbDir,'state.db');
const seed=captureDomain();
let bank:Server,idp:Server,state:DurableState,config:PilotIdentityConfig,base:string,issuer:string;
let makerCookie='',checkerCookie='',asiaCookie='';
let assertionOptions:{subject?:string;acr?:string;nonce?:string;audience?:string;issuer?:string;expired?:boolean;invalidSignature?:boolean}={};
let tokenCalls=0;
const challenges=new Map<string,{challenge:string;nonce:string;subject:string}>();
async function listen(server:Server){await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));}
const address=(server:Server)=>'http://127.0.0.1:'+(server.address() as AddressInfo).port;
const close=(s:Server)=>new Promise<void>(r=>s.close(()=>r()));
const hash=(str:string)=>crypto.createHash('sha256').update(str).digest('base64url');
function setCookie(response:Response,name:string){return response.headers.getSetCookie().find(s=>s.startsWith(name+'='))?.split(';')[0]||'';}
async function get(path:string,cookie='',headers:Record<string,string>={}){
 return fetch(base+'/api'+path,{headers:{cookie,...headers},redirect:'manual'});
}
async function post(path:string,body:unknown,cookie='',headers:Record<string,string>={}){
 const response=await fetch(base+'/api'+path,{method:'POST',headers:{'content-type':'application/json',cookie,origin,...headers},body:JSON.stringify(body),redirect:'manual'});
 const raw=await response.text();let data:any;try{data=JSON.parse(raw)}catch{data=raw}
 return {status:response.status,data,response};
}
async function startBank(){
 const app=express().use('/api',createCibApiRouter({identity:config,state}));
 bank=createServer(app);await listen(bank);base=address(bank);
}
async function initiate(subject:string){
 const first=await get('/auth/v1/login');
 assert.equal(first.status,303);
 const cookie=setCookie(first,'__Host-cib-login');
 const auth=new URL(first.headers.get('location')!);
 assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
 assert.equal(auth.searchParams.get('acr_values'),'urn:test:mfa');
 assert.ok(cookie);
 const code=crypto.randomUUID();
 challenges.set(code,{challenge:auth.searchParams.get('code_challenge')!,nonce:auth.searchParams.get('nonce')!,subject});
 const callback='/auth/v1/callback?code='+encodeURIComponent(code)+'&state='+encodeURIComponent(auth.searchParams.get('state')!);
 return {cookie,callback};
}
async function login(subject:string){
 const flow=await initiate(subject);
 const result=await get(flow.callback,flow.cookie);
 assert.equal(result.status,303);
 assert.equal(result.headers.get('location'),'/');
 const cookie=setCookie(result,'__Host-cib-session');assert.ok(cookie);
 assert.ok(result.headers.getSetCookie().some(c=>c.includes('HttpOnly')&&c.includes('Secure')&&c.includes('SameSite=Lax')));
 return cookie;
}
before(async()=>{
 process.env.CIB_AUTH_MODE='oidc';
 process.env.CIB_AI_PROVIDER='disabled';
 const {privateKey,publicKey}=await generateKeyPair('RS256');
 const other=await generateKeyPair('RS256');
 const jwk=await exportJWK(publicKey);
 idp=createServer(async(req,res)=>{
   if(req.url==='/jwks'){res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[{...jwk,kid:'test-key',alg:'RS256',use:'sig'}]}));return;}
   if(req.url!=='/token'){res.statusCode=404;res.end();return;}
   tokenCalls++;
   let body='';for await(const chunk of req)body+=chunk;
   const input=new URLSearchParams(body),code=input.get('code')||'',flow=challenges.get(code);challenges.delete(code);
   if(!flow||hash(input.get('code_verifier')||'')!==flow.challenge||input.get('redirect_uri')!==origin+'/api/auth/v1/callback'){res.writeHead(400,{'content-type':'application/json'}).end('{"error":"invalid_grant"}');return;}
   const iat=Math.floor(Date.now()/1000),opts=assertionOptions;
   const jwt=await new SignJWT({nonce:opts.nonce??flow.nonce,acr:opts.acr??'urn:test:mfa',auth_time:iat})
     .setProtectedHeader({alg:'RS256',kid:'test-key'}).setSubject(opts.subject??flow.subject)
     .setIssuer(opts.issuer??issuer).setAudience(opts.audience??'cib-test')
     .setIssuedAt(iat).setExpirationTime(opts.expired?iat-60:iat+600).sign(opts.invalidSignature?other.privateKey:privateKey);
   res.setHeader('content-type','application/json');res.end(JSON.stringify({access_token:'test-access-token',token_type:'Bearer',expires_in:600,id_token:jwt}));
 });
 await listen(idp);issuer=address(idp);
 const provider=new oidc.Configuration({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',code_challenge_methods_supported:['S256'],id_token_signing_alg_values_supported:['RS256']},'cib-test',{client_secret:'test-secret',id_token_signed_response_alg:'RS256'},oidc.ClientSecretBasic('test-secret'));
 oidc.allowInsecureRequests(provider); // test mock only, the production loader requires HTTPS.
 oidc.enableNonRepudiationChecks(provider);
 config={provider,origin,acr:'urn:test:mfa',mapping:new Map([
   ['maker',{subject:'maker',corporateId:'corp-gulf',actorId:'usr-maker-1'}],
   ['checker',{subject:'checker',corporateId:'corp-gulf',actorId:'usr-checker-1'}],
   ['asia',{subject:'asia',corporateId:'corp-asia',actorId:'usr-sg-maker'}],
 ])};
 state=new DurableState(dbPath);await startBank();
});
after(async()=>{await close(bank);await close(idp);state.close();restoreDomain(seed);fs.rmSync(dbDir,{recursive:true,force:true});delete process.env.CIB_AUTH_MODE;});
test('pilot refuses anonymous workspaces, demo issuance, and legacy identity & clearing',async()=>{
 assert.equal((await get('/pilot/v1/workspace')).status,401);
 assert.equal((await post('/bff/v1/session/issue',{corporateId:'corp-gulf',actorId:'usr-maker-1'})).status,404);
 assert.equal((await post('/identity/v1/credentials/claim',{passphrase:'anything'})).status,404);
 const demo=issueBffSession('corp-gulf','usr-maker-1')!;
 assert.equal((await get('/pilot/v1/workspace','__Host-cib-session='+demo.sessionToken)).status,401);
});
test('real signed OIDC token is mapped to a fixed persona; role and tenant cannot be forged',async()=>{
 makerCookie=await login('maker');checkerCookie=await login('checker');asiaCookie=await login('asia');
 const res=await get('/pilot/v1/workspace',makerCookie);assert.equal(res.status,200);
 const data=await res.json();assert.equal(data.actor.id,'usr-maker-1');assert.equal(data.corporate.id,'corp-gulf');
 assert.ok(data.accounts.every((a:any)=>a.corporateId==='corp-gulf'));
 assert.equal((await get('/pilot/v1/workspace',makerCookie,{'x-corporate-id':'corp-asia'})).status,404);
 assert.equal((await get('/pilot/v1/workspace',makerCookie,{'x-actor-id':'usr-checker-1'})).status,404);
 assert.equal((await get('/cib/v1/workspace',makerCookie)).status,404);
 assert.equal((await post('/cib/v1/payments/pay-test/clearing-callback',{},makerCookie)).status,404);
});
test('state, browser cookie, nonce and one-time callback enforced',async()=>{
 const flow=await initiate('maker');const before=tokenCalls;
 const wrong=await get(flow.callback.replace(/state=[^&]+/,'state=wrong'),flow.cookie);assert.equal(wrong.headers.get('location'),'/?signin=failed');assert.equal(tokenCalls,before);
 const reused=await get(flow.callback,flow.cookie);assert.equal(reused.headers.get('location'),'/?signin=failed');
 const separate=await initiate('maker');assert.equal((await get(separate.callback)).headers.get('location'),'/?signin=failed');
 assertionOptions={nonce:'wrong'};try{const f=await initiate('maker');assert.equal((await get(f.callback,f.cookie)).headers.get('location'),'/?signin=failed');}finally{assertionOptions={}}
});
test('signed-token issuer, audience, MFA assurance, signature and expiry checked',async()=>{
 for(const opts of [{issuer:issuer+'/wrong'},{audience:'wrong'},{acr:'password-only'},{expired:true},{invalidSignature:true},{subject:'unmapped'}]){
  assertionOptions=opts;const f=await initiate('maker');const r=await get(f.callback,f.cookie);assert.equal(r.headers.get('location'),'/?signin=failed',JSON.stringify(opts));assert.equal(setCookie(r,'__Host-cib-session'),'');
 }
 assertionOptions={};
});
test('mutation requires same origin; account scope applies to workspace and reconciliation',async()=>{
 assert.equal((await post('/cib/v1/payments/quote',{},makerCookie,{origin:'https://evil.example'})).status,403);
 assert.equal((await post('/pilot/v1/reconcile',{accountId:'acc-ae-ops',rows:[]},asiaCookie)).status,403);
 const removed=accountLinks.find(a=>a.memberId==='usr-maker-1'&&a.accountId==='acc-ae-ops')!;
 const old=removed.status;removed.status='SUSPENDED';try{
   const res=await get('/pilot/v1/workspace',makerCookie),data=await res.json();assert.ok(!data.accounts.some((a:any)=>a.id==='acc-ae-ops'));assert.ok(!data.payments.some((p:any)=>p.fromAccountId==='acc-ae-ops'));
 }finally{removed.status=old;}
});
test('pilot payment is persisted before reply and remains idempotent after restart',async()=>{
 const payer=accounts.find(a=>a.id==='acc-ae-ops')!,before=payer.availableBalance;
 const quote=await post('/cib/v1/payments/quote',{fromAccountId:payer.id,toCountry:'IN',amount:'100.00',chargeBearer:'OUR'},makerCookie);
 assert.equal(quote.status,201,JSON.stringify(quote.data));
 const body={fromAccountId:payer.id,toCountry:'IN',beneficiaryId:'ben-gulf-1',amount:'100.00',purpose:'Synthetic supplier invoice',quoteId:quote.data.quoteId,chargeBearer:'OUR'};
 const headers={'idempotency-key':'pilot-restart-test'};
 const created=await post('/cib/v1/payments',body,makerCookie,headers);assert.equal(created.status,201,JSON.stringify(created.data));
 const paymentId=created.data.payment.id,approvalId=created.data.approval.id;
 assert.equal(payer.availableBalance,subtractMoney(before,quote.data.totalDebitAmount,'AED'));
 assert.equal((await post('/cib/v1/payments',body,makerCookie,{'idempotency-key':'another-key'})).status,409);
 // Recreate server AND database from disk; reset in-memory domain state to prove restoration.
 await close(bank);state.close();restoreDomain(seed);state=new DurableState(dbPath);await startBank();
 assert.ok(payments.some(p=>p.id===paymentId));assert.equal(accounts.find(a=>a.id===payer.id)!.availableBalance,subtractMoney(before,quote.data.totalDebitAmount,'AED'));
 makerCookie=await login('maker');checkerCookie=await login('checker');
 const replay=await post('/cib/v1/payments',body,makerCookie,headers);assert.equal(replay.status,200,JSON.stringify(replay.data));assert.equal(replay.data.payment.id,paymentId);
 assert.equal((await post('/cib/v1/approvals/'+approvalId+'/decision',{action:'APPROVE'},makerCookie)).status,403);
 const denied=await post('/cib/v1/approvals/'+approvalId+'/decision',{action:'REJECT'},asiaCookie);assert.equal(denied.status,404);
 const rejected=await post('/cib/v1/approvals/'+approvalId+'/decision',{action:'REJECT',comment:'Test'},checkerCookie);assert.equal(rejected.status,200,JSON.stringify(rejected.data));
 assert.equal(accounts.find(a=>a.id===payer.id)!.availableBalance,before);
});
test('quote cannot be reused by another actor, missing quote refused',async()=>{
 const quote=await post('/cib/v1/payments/quote',{fromAccountId:'acc-ae-ops',toCountry:'IN',amount:200,chargeBearer:'OUR'},makerCookie);assert.equal(quote.status,201);
 const treasurer=issueBffSession('corp-gulf','usr-treasurer-1','oidc')!;
 const body={fromAccountId:'acc-ae-ops',toCountry:'IN',beneficiaryId:'ben-gulf-1',amount:200,purpose:'Test invoice',chargeBearer:'OUR'};
 assert.equal((await post('/cib/v1/payments',body,makerCookie,{'idempotency-key':'missing'})).status,400);
 assert.equal((await post('/cib/v1/payments',{...body,quoteId:quote.data.quoteId},'__Host-cib-session='+treasurer.sessionToken,{'idempotency-key':'wrong-actor'})).status,404);
});
test('reconciliation uses exact reference, direction and amount; duplicate rows ambiguous',async()=>{
 const ledger=ledgerEntries.find(e=>e.corporateId==='corp-gulf'&&e.accountId==='acc-ae-ops')!;
 assert.ok(ledger);
 const row={reference:ledger.reference,direction:ledger.direction,currency:ledger.currency,amount:ledger.amount};
 const before=payments.length;
 assert.equal(reconcileStatement('corp-gulf',{id:'usr-maker-1'},ledger.accountId,[row])[0].status,'MATCHED');
 assert.ok(reconcileStatement('corp-gulf',{id:'usr-maker-1'},ledger.accountId,[row,row]).every(r=>r.status==='AMBIGUOUS'));
 assert.equal(reconcileStatement('corp-gulf',{id:'usr-maker-1'},ledger.accountId,[{...row,amount:ledger.amount+1}])[0].status,'UNMATCHED');
 assert.equal(payments.length,before);
});
test('country precision and integer payment totals',()=>{
 assert.equal(minorDigits('BHD'),3);assert.equal(positiveMoney('1.001','KWD'),1.001);
 assert.throws(()=>positiveMoney('1.001','AED'));assert.throws(()=>positiveMoney('0.0001','OMR'));
 assert.equal(addMoney(0.1,0.2,'AED'),0.3);assert.equal(debitTotal(100,2,'SHA','AED'),102);assert.equal(debitTotal(100,2,'BEN','AED'),100);
});
test('failed transaction restores banking state and does not checkpoint changes',()=>{
 const before=captureDomain();
 assert.throws(()=>state.transaction(()=>{accounts[0].availableBalance=0;throw new Error('forced failure');}));
 assert.equal(captureDomain(),before);
});
test('logout invalidates session and CSRF is rejected',async()=>{
 assert.equal((await post('/auth/v1/logout',{},makerCookie,{origin:'https://evil.example'})).status,403);
 assert.equal((await post('/auth/v1/logout',{},makerCookie)).status,204);
 assert.equal((await get('/pilot/v1/workspace',makerCookie)).status,401);
});
test('recent MFA required for submission; checker settlement debits the exact reserved SHA amount',async()=>{
 makerCookie=await login('maker');checkerCookie=await login('checker');
 const quote=await post('/cib/v1/payments/quote',{fromAccountId:'acc-ae-ops',toCountry:'IN',amount:'200.25',chargeBearer:'SHA'},makerCookie);assert.equal(quote.status,201);
 const body={fromAccountId:'acc-ae-ops',toCountry:'IN',beneficiaryId:'ben-gulf-1',amount:'200.25',purpose:'Synthetic settlement',quoteId:quote.data.quoteId,chargeBearer:'SHA'};
 const old=issueBffSession('corp-gulf','usr-maker-1','oidc',Date.now()+600000,Date.now()-301000)!;
 assert.equal((await post('/cib/v1/payments',body,'__Host-cib-session='+old.sessionToken,{'idempotency-key':'stale-mfa'})).status,403);
 const before=accounts.find(a=>a.id==='acc-ae-ops')!.ledgerBalance;
 const created=await post('/cib/v1/payments',body,makerCookie,{'idempotency-key':'sha-exact-test'});assert.equal(created.status,201,JSON.stringify(created.data));
 const approved=await post('/cib/v1/approvals/'+created.data.approval.id+'/decision',{action:'APPROVE',comment:'Test settlement'},checkerCookie);assert.equal(approved.status,200,JSON.stringify(approved.data));
 assert.equal(payments.find(p=>p.id===created.data.payment.id)?.status,'SENT_TO_CBA');
 assert.equal(accounts.find(a=>a.id==='acc-ae-ops')!.ledgerBalance,before);
 await close(bank);state.close();restoreDomain(seed);state=new DurableState(dbPath);await startBank();
 assert.equal(state.transaction(()=>processSandboxClearing(Date.now()+3000)),1);
 assert.equal(state.transaction(()=>processSandboxClearing(Date.now()+3000)),0);
 assert.equal(payments.find(p=>p.id===created.data.payment.id)?.status,'SETTLED');
 const events=state.journal('corp-gulf','acc-ae-ops').filter(e=>e.paymentId===created.data.payment.id);
 assert.deepEqual(events.map(e=>e.transition),['SETTLE','RESERVE']);
 assert.ok(events[0].legs.some(l=>l.bucket==='FEE'));
 assert.equal(state.journal('corp-asia','acc-ae-ops').length,0);
 assert.equal(accounts.find(a=>a.id==='acc-ae-ops')!.ledgerBalance,subtractMoney(before,quote.data.totalDebitAmount,'AED'));
 assert.ok(ledgerEntries.some(e=>e.reference===created.data.payment.id.toUpperCase()&&e.amount===quote.data.totalDebitAmount));
});
test('cash planning, ERP and activity endpoints enforce tenant scope without mutating funds',async()=>{
 makerCookie=await login('maker');checkerCookie=await login('checker');asiaCookie=await login('asia');
 const before=captureDomain(),today=new Date().toISOString().slice(0,10),accountId='acc-ae-ops';
 const raw={accountId,rows:[{date:today,direction:'IN',amount:'0.10'},{date:today,direction:'OUT',amount:'0.20'}]};
 const planned=await post('/pilot/v1/cash-plan',raw,makerCookie);
 assert.equal(planned.status,200,JSON.stringify(planned.data));assert.equal(planned.data.daily.length,30);
 assert.equal(planned.data.daily[0].net,-0.1);
 assert.equal((await post('/pilot/v1/cash-plan',raw,asiaCookie)).status,403);
 assert.equal((await post('/pilot/v1/cash-plan',{...raw,rows:[{date:'2026-02-30',direction:'IN',amount:'10'}]},makerCookie)).status,400);
 assert.equal((await post('/pilot/v1/cash-plan',{...raw,rows:[{date:today,direction:'IN',amount:'1.001'}]},makerCookie)).status,400);
 const row={reference:'INV-123',accountId,beneficiaryId:'ben-gulf-1',amount:'10.00',purpose:'Synthetic ERP preview'};
 const preview=await post('/pilot/v1/erp-preview',{rows:[row,{...row,reference:'INV-456',beneficiaryId:'missing'}]},makerCookie);
 assert.equal(preview.status,200,JSON.stringify(preview.data));assert.deepEqual(preview.data.map((r:any)=>r.status),['READY','INVALID']);
 const duplicate=await post('/pilot/v1/erp-preview',{rows:[row,{...row,reference:'inv-123'}]},makerCookie);
 assert.ok(duplicate.data.every((r:any)=>r.status==='INVALID'));
 assert.equal((await post('/pilot/v1/erp-preview',{rows:[row]},checkerCookie)).status,403);
 assert.equal((await post('/pilot/v1/erp-preview',{rows:[row]},asiaCookie)).data[0].status,'INVALID');
 for(const endpoint of ['statement','journal']){
   assert.equal((await get('/pilot/v1/'+endpoint+'?accountId='+accountId,asiaCookie)).status,403);
   assert.equal((await get('/pilot/v1/'+endpoint+'?accountId='+accountId)).status,401);
   const response=await get('/pilot/v1/'+endpoint+'?accountId='+accountId,makerCookie);assert.equal(response.status,200);
   assert.ok(Array.isArray(await response.json()));
 }
 assert.equal(captureDomain(),before);
});
test('sandbox clearing failure releases exact reserved funds and cannot replay',async()=>{
 const account=accounts.find(a=>a.id==='acc-ae-ops')!,opening=account.availableBalance,ledger=account.ledgerBalance;
 const q=await post('/cib/v1/payments/quote',{fromAccountId:account.id,toCountry:'IN',amount:'120.50',chargeBearer:'BEN'},makerCookie);
 assert.equal(q.status,201,JSON.stringify(q.data));
 const body={fromAccountId:account.id,toCountry:'IN',beneficiaryId:'ben-gulf-1',amount:'120.50',purpose:'Synthetic rejection test',quoteId:q.data.quoteId,chargeBearer:'BEN'};
 const created=await post('/cib/v1/payments',body,makerCookie,{'idempotency-key':'sandbox-failure-test'});
 assert.equal(created.status,201,JSON.stringify(created.data));
 assert.equal(account.availableBalance,subtractMoney(opening,120.50,'AED'));
 const approved=await post('/cib/v1/approvals/'+created.data.approval.id+'/decision',{action:'APPROVE'},checkerCookie);
 assert.equal(approved.status,200,JSON.stringify(approved.data));
 assert.equal(state.transaction(()=>processSandboxClearing(Date.now()+3000,'FAILED')),1);
 assert.equal(state.transaction(()=>processSandboxClearing(Date.now()+3000,'FAILED')),0);
 assert.equal(account.availableBalance,opening);assert.equal(account.ledgerBalance,ledger);
 assert.equal(payments.find(p=>p.id===created.data.payment.id)?.status,'FAILED');
 assert.deepEqual(state.journal('corp-gulf',account.id).filter(e=>e.paymentId===created.data.payment.id).map(e=>e.transition),['RELEASE','RESERVE']);
 assert.ok(!ledgerEntries.some(e=>e.reference===created.data.payment.id.toUpperCase()));
});
