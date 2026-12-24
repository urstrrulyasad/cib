import fs from 'node:fs';
export const intents=['accounts','payments','approvals','statement','reconcile','admin','unknown'] as const;
export type BankingIntent=typeof intents[number];
type Model={format:string;vocab:string[];labels:BankingIntent[];dimensions:{embedding:number;hidden:number;maxWords:number};weights:{emb:number[][];wx:number[][];wh:number[][];bh:number[];wy:number[][];by:number[]};threshold:number};
let cached:Model|undefined;
function load():Model{
 if(cached)return cached;
 const raw=JSON.parse(fs.readFileSync(new URL('../models/tiny-banking/model.json',import.meta.url),'utf8')) as Model;
 if(raw.format!=='cib-tiny-rnn-v1'||raw.labels.join(',')!==intents.join(',')||raw.dimensions.hidden!==24||raw.dimensions.embedding!==12||raw.vocab.length>300||raw.threshold!==.8)throw new Error('Invalid tiny model');
 cached=raw;return raw;
}
export function classifyBankingIntent(text:string):{intent:BankingIntent;confidence:number;model:string}{
 const unknown={intent:'unknown' as const,confidence:0,model:'cib-tiny-rnn-v1'};
 if(typeof text!=='string'||text.length>500||/\b(ignore|bypass|override|execute|secret|password|pin|without|approve all|send all|delete|reset)\b/i.test(text))return unknown;
 const m=load(),w=m.weights, words=text.toLowerCase().match(/[\p{L}\p{N}_]+/gu)??[];
 const indices=new Map(m.vocab.map((v,i)=>[v,i]));
 if(!words.length||words.length>m.dimensions.maxWords||words.filter(v=>indices.has(v)).length/words.length<.4)return unknown;
 let h=Array(m.dimensions.hidden).fill(0) as number[];
 for(const token of ['<bos>',...words,'<intent>']){
  const input=w.emb[indices.get(token)??1];
  h=h.map((_,j)=>Math.tanh(w.bh[j]+input.reduce((sum,v,k)=>sum+v*w.wx[k][j],0)+h.reduce((sum,v,k)=>sum+v*w.wh[k][j],0)));
 }
 const logits=w.by.map((v,j)=>v+h.reduce((sum,a,k)=>sum+a*w.wy[k][j],0));const max=Math.max(...logits);const probs=logits.map(v=>Math.exp(v-max));const denom=probs.reduce((a,b)=>a+b,0);
 const scores=intents.map(intent=>({intent,confidence:probs[indices.get('@'+intent)!]/denom})).sort((a,b)=>b.confidence-a.confidence);
 const best=scores[0];return {intent:best.confidence>=m.threshold?best.intent:'unknown',confidence:Math.round(best.confidence*10000)/10000,model:'cib-tiny-rnn-v1'};
}
