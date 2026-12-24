import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RequestHandler } from 'express';
import * as domain from './store.ts';

// Explicit inventory: synthetic banking data only; never persist credentials, tokens or inference prompts.
const arrays = [
  'corporates','departments','members','accounts','virtualAccounts','ledgerEntries','receivableInvoices',
  'approvalPolicies','payments','sweepRules','sweepExecutions','notionalPools','intercompanyLoans','fxConversionDeals',
  'tradeFacilities','tradeInstruments','tradeDocuments','tradeAmendments','tradeClaims','approvalRequests',
  'approvalDelegations','auditEvents','accountLinks','pendingAdminChanges','outboxEvents','cbaPostings',
  'notificationAlerts','notificationPreferences','beneficiaries','payrollBatches','billPayments',
] as const;
const maps=['idempotencyPayments','idempotencyDigests','lockedQuotes'] as const;
const sets=['idempotentOutboxConsumers'] as const;
const VERSION=1;
export function captureDomain():string {
  const data:Record<string,unknown>={version:VERSION};
  for(const k of arrays)data[k]=domain[k];
  for(const k of maps)data[k]=[...domain[k]];
  for(const k of sets)data[k]=[...domain[k]];
  return JSON.stringify(data);
}
export function restoreDomain(snapshot:string) {
  const data=JSON.parse(snapshot) as Record<string,unknown>;
  if(data.version!==VERSION || [...arrays,...maps,...sets].some(k=>!Array.isArray(data[k])))throw new Error('Unsupported or invalid banking checkpoint');
  for(const k of arrays) (domain[k] as unknown[]).splice(0,domain[k].length,...data[k] as unknown[]);
  for(const k of maps){const m=domain[k] as Map<string,unknown>;m.clear();for(const [id,v] of data[k] as [string,unknown][])m.set(id,v);}
  for(const k of sets){const s=domain[k];s.clear();for(const v of data[k] as string[])s.add(v);}
}
export class DurableState {
  private readonly db:DatabaseSync;
  private revision:number;
  private failed=false;
  constructor(filename:string) {
    // The database belongs to one process. Do not point replicas at the same file.
    if(filename!==':memory:'){
      const parent=path.dirname(path.resolve(filename));fs.mkdirSync(parent,{recursive:true,mode:0o700});
      if(!fs.existsSync(filename)){const fd=fs.openSync(filename,'wx',0o600);fs.closeSync(fd);}
      fs.chmodSync(filename,0o600);
    }
    this.db=new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS banking_checkpoint (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, snapshot TEXT NOT NULL)');
    const row=this.db.prepare('SELECT revision, snapshot FROM banking_checkpoint WHERE id=1').get() as {revision:number;snapshot:string}|undefined;
    if(row){restoreDomain(row.snapshot);this.revision=row.revision;}
    else{this.db.prepare('INSERT INTO banking_checkpoint VALUES (1,0,?)').run(captureDomain());this.revision=0;}
  }
  isHealthy(){return !this.failed;}
  commit(before:string){
    const after=captureDomain();
    if(after===before)return;
    if(this.failed)throw new Error('Banking checkpoint unavailable');
    try{
      const changed=this.db.prepare('UPDATE banking_checkpoint SET revision=revision+1,snapshot=? WHERE id=1 AND revision=?').run(after,this.revision);
      if(Number(changed.changes)!==1)throw new Error('Concurrent banking writer detected');
      this.revision++;
    }catch(e){this.failed=true;restoreDomain(before);throw e;}
  }
  transaction<T>(action:()=>T):T{
    if(this.failed)throw new Error('Banking checkpoint unavailable');
    const before=captureDomain();
    try{const result=action();this.commit(before);return result;}catch(e){restoreDomain(before);throw e;}
  }
  // ONLY attach to synchronous JSON routes with no external side effects. Commit before sending success.
  protect:RequestHandler=(_req,res,next)=>{
    if(!this.isHealthy()){res.status(503).json({detail:'Banking storage unavailable. Restart after operator review.'});return;}
    const before=captureDomain();
    const json=res.json.bind(res);
    res.json=(body:unknown)=>{
      res.json=json;
      if(res.statusCode>=400){restoreDomain(before);return json(body);}
      try{this.commit(before);}catch{return res.status(503).json({detail:'Banking storage unavailable. No successful instruction was confirmed.'});}
      return json(body);
    };
    next();
  };
  close(){this.db.close();}
}
