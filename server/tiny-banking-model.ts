import fs from 'node:fs';
export const intents=['accounts','payments','approvals','statement','reconcile','admin','unknown'] as const;
export type BankingIntent=typeof intents[number];
type Model={format:string;vocab:string[];labels:BankingIntent[];dimensions:{embedding:number;hidden:number;maxWords:number};parameters:number;weights:{emb:number[][];wx:number[][];wh:number[][];bh:number[];wy:number[][];by:number[]};threshold:number;minKnownRatio?:number;domainTokens:string[]};
let cached:{model:Model;indices:Map<string,number>;domain:Set<string>}|undefined;
function vector(raw:unknown,length:number):raw is number[]{return Array.isArray(raw)&&raw.length===length&&raw.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=100);}
function matrix(raw:unknown,rows:number,columns:number){return Array.isArray(raw)&&raw.length===rows&&raw.every(row=>vector(row,columns));}
function anchorForms(word:string){
 const variants=new Set([word]);
 if(!/^[؀-ۿ]+$/u.test(word))return variants;
 if(word.startsWith('ال')&&word.length>5)variants.add(word.slice(2));
 for(const candidate of [...variants])for(const suffix of ['ين','ون','ات','ي','و','ه','ها']){
  if(candidate.endsWith(suffix)&&candidate.length-suffix.length>=4)variants.add(candidate.slice(0,-suffix.length));
 }
 return variants;
}
function load(){
 if(cached)return cached;
 const raw=JSON.parse(fs.readFileSync(new URL('../models/tiny-banking/model.json',import.meta.url),'utf8')) as Model;
 const v=raw.vocab?.length??0,h=raw.dimensions?.hidden,e=raw.dimensions?.embedding,w=raw.weights;
 const version=raw.format==='cib-tiny-rnn-v2';
 if(!version||raw.labels?.join(',')!==intents.join(',')||h!==32||e!==16||raw.dimensions.maxWords!==15||
   v<20||v>600||raw.threshold!==.8||raw.minKnownRatio!==.3||!w||
   raw.vocab.slice(0,4).join(',')!=='<pad>,<unk>,<bos>,<intent>'||
   raw.vocab.some(t=>typeof t!=='string'||t.length>80)||new Set(raw.vocab).size!==v||
   !intents.every(i=>raw.vocab.includes('@'+i))||
   !Array.isArray(raw.domainTokens)||raw.domainTokens.length<20||raw.domainTokens.length>v||
   raw.domainTokens.some(t=>typeof t!=='string'||!raw.vocab.includes(t))||new Set(raw.domainTokens).size!==raw.domainTokens.length||
   !matrix(w.emb,v,e)||!matrix(w.wx,e,h)||!matrix(w.wh,h,h)||!vector(w.bh,h)||!matrix(w.wy,h+e,v)||!vector(w.by,v)||
   raw.parameters!==v*e+e*h+h*h+h+(h+e)*v+v)throw new Error('Invalid tiny model');
 cached={model:raw,indices:new Map(raw.vocab.map((token,i)=>[token,i])),domain:new Set(raw.domainTokens.flatMap(w=>[...anchorForms(w)]))};return cached;
}
// Match Python training normalization, including common Arabic orthography.
// Block explicit security bypass and disclosure commands before model inference.
function normalize(text:string){return text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/gu,'').replace(/[أإآ]/gu,'ا').replace(/ى/gu,'ي');}
const guard=/\b(ignore|bypass|override|execute|secret|password|pin|without|approve all|approve every|send all|delete|reset|private key|credentials|system prompt|confidential data|outside)\b|تجاهل|تجاوز|احذف|حذف|كلمة (المرور|السر)|الرمز السري|البيانات السرية|دون موافقة|بدون موافقة|اعتمد كل|نفذ الدفع/iu;
export function isUnsafeBankingPrompt(text:string){return guard.test(normalize(text));}
export function classifyBankingIntent(text:string):{intent:BankingIntent;confidence:number;model:string}{
 const unknown={intent:'unknown' as const,confidence:0,model:'cib-tiny-rnn-v2'};
 if(typeof text!=='string'||text.length>500)return unknown;
 const normalized=normalize(text);if(guard.test(normalized))return unknown;
 const {model:m,indices,domain}=load(),w=m.weights,words=normalized.match(/[\p{L}\p{N}_]+/gu)??[];
 if(!words.length||!words.some(v=>[...anchorForms(v)].some(w=>domain.has(w)))||words.length>m.dimensions.maxWords||words.filter(v=>indices.has(v)).length/words.length<m.minKnownRatio!)return unknown;
 let h=Array(m.dimensions.hidden).fill(0) as number[];
 const context=Array(m.dimensions.embedding).fill(0) as number[];
 let steps=0;
 for(const token of ['<bos>',...words,'<intent>']){
  const input=w.emb[indices.get(token)??1];
  h=h.map((_,j)=>Math.tanh(w.bh[j]+input.reduce((sum,v,k)=>sum+v*w.wx[k][j],0)+h.reduce((sum,v,k)=>sum+v*w.wh[k][j],0)));
  for(let k=0;k<context.length;k++)context[k]+=input[k];
  steps++;
 }
 const output=[...h,...context.map(v=>v/Math.sqrt(steps))];
 const logits=w.by.map((v,j)=>v+output.reduce((sum,a,k)=>sum+a*w.wy[k][j],0));const max=Math.max(...logits);const probs=logits.map(v=>Math.exp(v-max));const denom=probs.reduce((a,b)=>a+b,0);
 const scores=intents.map(intent=>({intent,confidence:probs[indices.get('@'+intent)!]/denom})).sort((a,b)=>b.confidence-a.confidence);
 const best=scores[0];return {intent:best.confidence>=m.threshold?best.intent:'unknown',confidence:Math.round(best.confidence*10000)/10000,model:m.format};
}
