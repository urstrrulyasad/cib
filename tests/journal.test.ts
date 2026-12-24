import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DurableState,captureDomain,restoreDomain} from '../server/durable-state.ts';
import {accounts} from '../server/store.ts';
import {derivePaymentJournal,validateBalanced,type PaymentJournalEvent} from '../server/payment-journal.ts';
import {parseTable,csvCell} from '../src/lib/tabular.ts';
import {planCash} from '../server/treasury-workbench.ts';

test('journal migrates checkpoint with explicit baseline, rejects mutation and detects tampering on restart',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cib-journal-'));const file=path.join(dir,'checkpoint.db');
 const before=captureDomain();let state:DurableState|undefined;
 try{
   const legacy=new DatabaseSync(file);
   legacy.exec('CREATE TABLE banking_checkpoint(id INTEGER PRIMARY KEY,revision INTEGER,snapshot TEXT)');
   legacy.prepare('INSERT INTO banking_checkpoint VALUES(1,7,?)').run(before);legacy.close();
   state=new DurableState(file);assert.equal(state.journal('corp-gulf','acc-ae-ops').length,0);
   const probe=new DatabaseSync(file);
   const baseline=probe.prepare('SELECT revision,entries_json FROM banking_revisions').get();
   assert.deepEqual({...baseline},{revision:7,entries_json:'[]'});
   assert.throws(()=>probe.exec("UPDATE banking_revisions SET entries_json='[]'"));
   assert.throws(()=>probe.exec('DELETE FROM banking_revisions'));
   // Fail-closed rollback of an unbalanced, unexplained movement.
   assert.throws(()=>state!.transaction(()=>{accounts[0].availableBalance-=1;}),/Unexplained account balance change/);
   assert.equal(state.isHealthy(),false);assert.equal(captureDomain(),before);
   assert.equal(probe.prepare('SELECT revision FROM banking_checkpoint').get()!.revision,7);
   assert.equal(probe.prepare('SELECT count(*) AS n FROM banking_revisions').get()!.n,1);
   state.close();state=undefined;
   probe.prepare('UPDATE banking_checkpoint SET snapshot=?').run(before+' ');
   probe.close();
   assert.throws(()=>new DurableState(file),/integrity check failed/);
 }finally{state?.close();restoreDomain(before);fs.rmSync(dir,{recursive:true,force:true});}
});
test('journal rejects imbalance, removal, unexplained mutation, and rounding of subminor units',()=>{
 const event:PaymentJournalEvent={corporateId:'c',accountId:'a',paymentId:'p',currency:'AED',transition:'RESERVE',legs:[{bucket:'AVAILABLE',side:'DEBIT',minor:'100'},{bucket:'RESERVED',side:'CREDIT',minor:'99'}]};
 assert.throws(()=>validateBalanced(event),/Unbalanced/);
 const snap=captureDomain(),data=JSON.parse(snap);data.payments.pop();
 assert.throws(()=>derivePaymentJournal(snap,JSON.stringify(data)),/history cannot be removed/);
 const precision=JSON.parse(snap);precision.accounts[0].availableBalance+=0.001;
 assert.throws(()=>derivePaymentJournal(snap,JSON.stringify(precision)),/precision/);
});
test('strict CSV parser handles quoted fields, escaped quotes, CRLF and spreadsheet formulas safely',()=>{
 assert.deepEqual(parseTable('"reference","purpose"\r\n"INV-1","Supplier, ""milestone"""',['reference','purpose'],5),[{reference:'INV-1',purpose:'Supplier, "milestone"'}]);
 assert.throws(()=>parseTable('reference,purpose\nA,"unterminated',['reference','purpose'],5));
 assert.throws(()=>parseTable('reference,purpose\nA,B,C',['reference','purpose'],5));
 assert.throws(()=>parseTable('reference,purpose\nA,B\nC,D',['reference','purpose'],1));
 for(const cell of ['=SUM(1,2)',' +1','-55','@SUM(1)','\tcmd'])assert.ok(csvCell(cell).startsWith("\"'"));
 assert.equal(csvCell('hello"world'),'"hello""world"');
});
test('cash planner finds a shortfall without currency conversion or double subtraction of holds',()=>{
 const snapshot=captureDomain();
 try{
  const a=accounts.find(a=>a.id==='acc-ae-ops')!;a.availableBalance=100;
  const result=planCash('corp-gulf','usr-maker-1',a.id,[{date:'2026-12-24',direction:'OUT',amount:'100.01'},{date:'2026-12-25',direction:'IN',amount:'0.02'}],Date.parse('2026-12-24T21:00:00Z'));
  assert.equal(result.opening,100);assert.equal(result.firstShortfall,'2026-12-24');assert.equal(result.lowest,-0.01);assert.equal(result.closing,0.01);
 }finally{restoreDomain(snapshot);}
});
test('checkpoint write failure rolls back the already-inserted revision atomically',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cib-atomic-'));const file=path.join(dir,'checkpoint.db'),before=captureDomain();
 const state=new DurableState(file);const probe=new DatabaseSync(file);
 try{
   probe.exec("CREATE TRIGGER inject_failure BEFORE UPDATE ON banking_checkpoint BEGIN SELECT RAISE(ABORT,'simulated storage failure'); END");
   assert.throws(()=>state.transaction(()=>{accounts[0].updatedAt='2026-12-24T00:00:00Z';}),/simulated storage failure/);
   assert.equal(captureDomain(),before);assert.equal(state.isHealthy(),false);
   assert.equal(probe.prepare('SELECT revision FROM banking_checkpoint').get()!.revision,0);
   assert.equal(probe.prepare('SELECT count(*) AS n FROM banking_revisions').get()!.n,1);
 }finally{state.close();probe.close();restoreDomain(before);fs.rmSync(dir,{recursive:true,force:true});}
});
