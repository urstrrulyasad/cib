import crypto from 'node:crypto';
import fs from 'node:fs';
import * as oidc from 'openid-client';
import type { Request } from 'express';
import express from 'express';
import { issueBffSession, verifyBffSession, revokeBffSession } from './bff-aggregator.ts';
import { corporates, members } from './store.ts';

const SESSION_COOKIE = '__Host-cib-session';
const FLOW_COOKIE = '__Host-cib-login';
const MAX_FLOW_AGE = 5 * 60 * 1000;
const MAX_AUTH_AGE = 300;
export function authMode(): 'demo'|'oidc' {
  const mode=process.env.CIB_AUTH_MODE || 'demo';
  if (mode !== 'demo' && mode !== 'oidc') throw new Error('CIB_AUTH_MODE must be demo or oidc');
  return mode;
}
function cookie(req: Request, name: string): string|null {
  const matches=(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'='));
  return matches.length===1 ? matches[0].slice(name.length+1) : null;
}
export function pilotToken(req: Request):string|null { return cookie(req,SESSION_COOKIE); }
export function pilotSession(req: Request) {
  const token=pilotToken(req);
  return token ? verifyBffSession(token,'oidc') : null;
}
export function sameOrigin(req:Request, origin:string) { return req.headers.origin===origin; }

type Mapping = {subject:string; corporateId:string; actorId:string};
export interface PilotIdentityConfig {
  provider: oidc.Configuration;
  origin: string;
  acr: string;
  mapping: ReadonlyMap<string,Mapping>;
}
function required(name:string):string { const value=process.env[name]?.trim();if(!value)throw new Error(name+' is required in OIDC mode');return value; }
function httpsUrl(value:string, originOnly=false):URL {
  const url=new URL(value);
  if(url.protocol!=='https:' || url.username || url.password || url.hash || url.search || (originOnly&&url.pathname!=='/')) throw new Error('OIDC configuration requires HTTPS URLs without credentials or fragments');
  return url;
}
export async function loadPilotIdentityConfig():Promise<PilotIdentityConfig> {
  const origin = httpsUrl(required('CIB_PUBLIC_ORIGIN'),true).origin;
  const issuer = httpsUrl(required('CIB_OIDC_ISSUER'));
  const clientId=required('CIB_OIDC_CLIENT_ID');
  const secret=required('CIB_OIDC_CLIENT_SECRET');
  const acr=required('CIB_OIDC_REQUIRED_ACR');
  const input: unknown=JSON.parse(fs.readFileSync(required('CIB_OIDC_MAPPING_FILE'),'utf8'));
  if(!Array.isArray(input)||!input.length||input.length>10000)throw new Error('Invalid OIDC subject mapping');
  const mapping=new Map<string,Mapping>(); const actors=new Set<string>();
  for(const row of input) {
    if(!row || typeof row.subject!=='string' || !row.subject || row.subject.length>255 ||
       typeof row.corporateId!=='string' || typeof row.actorId!=='string' || mapping.has(row.subject) ||
       actors.has(row.actorId) || !members.some(m=>m.id===row.actorId&&m.corporateId===row.corporateId) ||
       !corporates.some(c=>c.id===row.corporateId)) throw new Error('Invalid or duplicate OIDC subject mapping');
    mapping.set(row.subject,{subject:row.subject,corporateId:row.corporateId,actorId:row.actorId});actors.add(row.actorId);
  }
  const provider=await oidc.discovery(issuer,clientId,{client_secret:secret,id_token_signed_response_alg:'RS256'},oidc.ClientSecretBasic(secret),{execute:[oidc.enableNonRepudiationChecks],timeout:10});
  const metadata=provider.serverMetadata();
  for(const endpoint of [metadata.authorization_endpoint,metadata.token_endpoint,metadata.jwks_uri]){
    if(typeof endpoint!=='string')throw new Error('OIDC metadata lacks a required endpoint');
    httpsUrl(endpoint);
  }
  if(!metadata.code_challenge_methods_supported?.includes('S256'))throw new Error('OIDC provider must advertise PKCE S256');
  provider.timeout=10;
  return {provider,origin,acr,mapping};
}
const cookieOpts={httpOnly:true,secure:true,sameSite:'lax' as const,path:'/'};
type Pending={state:string;nonce:string;verifier:string;expires:number};

export function createPilotIdentityRouter(config?:PilotIdentityConfig) {
  const router=express.Router();
  const pending=new Map<string,Pending>();
  router.get('/status',(req,res)=>{
    const mode=authMode();
    const session=mode==='oidc'?pilotSession(req):null;
    const authenticated=!!session && members.some(m=>m.id===session.actorId&&m.corporateId===session.corporateId&&m.status==='ACTIVE')&&corporates.some(c=>c.id===session.corporateId&&c.status==='ACTIVE');
    res.json({mode,authenticated,simulationOnly:true});
  });
  router.get('/login',async(req,res)=>{
    if(authMode()!=='oidc'||!config){res.status(404).end();return;}
    try{
      for(const [k,f] of pending)if(f.expires<=Date.now())pending.delete(k);
      if(pending.size>=500){res.status(429).send('Too many sign-in requests. Try again later.');return;}
      const prior=cookie(req,FLOW_COOKIE);if(prior)pending.delete(prior);
      const flowId=crypto.randomBytes(32).toString('base64url');
      const state=oidc.randomState(), nonce=oidc.randomNonce(), verifier=oidc.randomPKCECodeVerifier();
      pending.set(flowId,{state,nonce,verifier,expires:Date.now()+MAX_FLOW_AGE});
      const url=oidc.buildAuthorizationUrl(config.provider,{
        redirect_uri:config.origin+'/api/auth/v1/callback',scope:'openid',response_type:'code',
        code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256',state,nonce,
        acr_values:config.acr,max_age:String(MAX_AUTH_AGE),
      });
      res.cookie(FLOW_COOKIE,flowId,{...cookieOpts,maxAge:MAX_FLOW_AGE});
      res.redirect(303,url.href);
    }catch{res.status(503).send('Sign-in service unavailable.');}
  });
  router.get('/callback',async(req,res)=>{
    if(authMode()!=='oidc'||!config){res.status(404).end();return;}
    const id=cookie(req,FLOW_COOKIE);
    const flow=id?pending.get(id):undefined;
    if(id)pending.delete(id);
    res.clearCookie(FLOW_COOKIE,cookieOpts);
    try{
      if(!flow||flow.expires<=Date.now())throw new Error('missing or expired login');
      const callback=new URL(config.origin+'/api/auth/v1/callback');
      // Use the configured origin/path, never a caller-controlled Host header.
      callback.search=new URL(req.originalUrl,'https://invalid.local').search;
      const tokens=await oidc.authorizationCodeGrant(config.provider,callback,{
        pkceCodeVerifier:flow.verifier,expectedNonce:flow.nonce,expectedState:flow.state,maxAge:MAX_AUTH_AGE,idTokenExpected:true,
      });
      const claims=tokens.claims();
      const mapping=claims&&typeof claims.sub==='string'?config.mapping.get(claims.sub):undefined;
      if(!claims||!mapping||claims.acr!==config.acr||typeof claims.exp!=='number'||typeof claims.auth_time!=='number')throw new Error('unapproved identity or authentication strength');
      const issued=issueBffSession(mapping.corporateId,mapping.actorId,'oidc',claims.exp*1000,claims.auth_time*1000);
      if(!issued)throw new Error('inactive membership');
      const old=pilotToken(req);if(old)revokeBffSession(old);
      res.cookie(SESSION_COOKIE,issued.sessionToken,{...cookieOpts,maxAge:Date.parse(issued.expiresAt)-Date.now()});
      res.redirect(303,'/');
    }catch{res.redirect(303,'/?signin=failed');}
  });
  router.post('/logout',(req,res)=>{
    if(authMode()!=='oidc'||!config||!sameOrigin(req,config.origin)){res.status(403).end();return;}
    const token=pilotToken(req);if(token)revokeBffSession(token);
    res.clearCookie(SESSION_COOKIE,cookieOpts);res.status(204).end();
  });
  return router;
}
