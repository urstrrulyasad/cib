import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { derivePaymentJournal,validateBalanced,type PaymentJournalEvent } from './payment-journal.ts';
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
type Revision={revision:number;previous_hash:string;snapshot_hash:string;entries_json:string;created_at:string;event_hash:string};
const ZERO_HASH='0'.repeat(64);
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const eventHash=(r:Omit<Revision,'event_hash'>)=>sha(JSON.stringify([r.revision,r.previous_hash,r.snapshot_hash,r.entries_json,r.created_at]));
export class DurableState {
  private readonly db:DatabaseSync;
  private revision:number;
  private failed=false;
  private head=ZERO_HASH;
  constructor(filename:string) {
    // The database belongs to one process. Do not point replicas at the same file.
    if(filename!==':memory:'){
      const parent=path.dirname(path.resolve(filename));fs.mkdirSync(parent,{recursive:true,mode:0o700});
      if(!fs.existsSync(filename)){const fd=fs.openSync(filename,'wx',0o600);fs.closeSync(fd);}
      fs.chmodSync(filename,0o600);
    }
    this.db=new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS banking_checkpoint (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, snapshot TEXT NOT NULL)');
    try{
      this.db.exec('BEGIN IMMEDIATE');
      const exists=!!this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='banking_revisions'").get();
      this.db.exec(`CREATE TABLE IF NOT EXISTS banking_revisions (revision INTEGER PRIMARY KEY,previous_hash TEXT NOT NULL,snapshot_hash TEXT NOT NULL,entries_json TEXT NOT NULL,created_at TEXT NOT NULL,event_hash TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS banking_revisions_no_update BEFORE UPDATE ON banking_revisions BEGIN SELECT RAISE(ABORT,'Immutable payment journal'); END;
        CREATE TRIGGER IF NOT EXISTS banking_revisions_no_delete BEFORE DELETE ON banking_revisions BEGIN SELECT RAISE(ABORT,'Immutable payment journal'); END;`);
      let row=this.db.prepare('SELECT revision, snapshot FROM banking_checkpoint WHERE id=1').get() as {revision:number;snapshot:string}|undefined;
      if(!row){
        if(exists)throw new Error('Missing banking checkpoint');
        row={revision:0,snapshot:captureDomain()};
        this.db.prepare('INSERT INTO banking_checkpoint VALUES (1,0,?)').run(row.snapshot);
      }
      this.revision=row.revision;
      // Existing version-1 checkpoints become an explicit baseline, not fabricated historic entries.
      if(!exists)this.appendRevision(row.revision,row.snapshot,[]);
      this.head=this.verifyChain(row);
      restoreDomain(row.snapshot);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');this.db.close();throw e;}
  }
  private appendRevision(revision:number,snapshot:string,events:PaymentJournalEvent[]){
    const row={revision,previous_hash:this.head,snapshot_hash:sha(snapshot),entries_json:JSON.stringify(events),created_at:new Date().toISOString()};
    const hash=eventHash(row);
    this.db.prepare('INSERT INTO banking_revisions VALUES (?,?,?,?,?,?)').run(row.revision,row.previous_hash,row.snapshot_hash,row.entries_json,row.created_at,hash);
    return hash;
  }
  private verifyChain(checkpoint:{revision:number;snapshot:string}){
    const rows=this.db.prepare('SELECT * FROM banking_revisions ORDER BY revision').all() as unknown as Revision[];
    let previous=ZERO_HASH,last:number|undefined;
    for(const row of rows){
      if(row.previous_hash!==previous||row.event_hash!==eventHash(row)||(last!==undefined&&row.revision!==last+1))throw new Error('Banking journal integrity check failed');
      const entries=JSON.parse(row.entries_json) as PaymentJournalEvent[];
      if(!Array.isArray(entries)||(last===undefined&&entries.length!==0))throw new Error('Invalid journal baseline');
      entries.forEach(validateBalanced);previous=row.event_hash;last=row.revision;
    }
    if(last!==checkpoint.revision||rows.at(-1)?.snapshot_hash!==sha(checkpoint.snapshot))throw new Error('Banking checkpoint integrity check failed');
    return previous;
  }
  journal(corporateId:string,accountId:string){
    if(!this.isHealthy())throw new Error('Banking journal unavailable');
    const rows=this.db.prepare('SELECT revision,created_at,entries_json FROM banking_revisions ORDER BY revision DESC').all() as unknown as Pick<Revision,'revision'|'created_at'|'entries_json'>[];
    return rows.flatMap(r=>(JSON.parse(r.entries_json) as PaymentJournalEvent[]).filter(e=>e.corporateId===corporateId&&e.accountId===accountId).map(e=>({...e,revision:r.revision,createdAt:r.created_at}))).slice(0,200);
  }
  isHealthy(){return !this.failed;}
  commit(before:string){
    const after=captureDomain();
    if(after===before)return;
    if(this.failed)throw new Error('Banking checkpoint unavailable');
    try{
      this.db.exec('BEGIN IMMEDIATE');
      const persisted=this.db.prepare('SELECT revision,snapshot FROM banking_checkpoint WHERE id=1').get() as {revision:number;snapshot:string};
      if(persisted.revision!==this.revision||sha(persisted.snapshot)!==sha(before))throw new Error('Concurrent or uncheckpointed banking mutation');
      const entries=derivePaymentJournal(before,after);
      const head=this.appendRevision(this.revision+1,after,entries);
      const changed=this.db.prepare('UPDATE banking_checkpoint SET revision=revision+1,snapshot=? WHERE id=1 AND revision=?').run(after,this.revision);
      if(Number(changed.changes)!==1)throw new Error('Concurrent banking writer detected');
      this.db.exec('COMMIT');this.revision++;this.head=head;
    }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');this.failed=true;restoreDomain(before);throw e;}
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
