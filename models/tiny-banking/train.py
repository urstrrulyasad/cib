"""CIB tiny causal recurrent language model v2, trained on original synthetic data.
No customer data or external model weights. NumPy-only training.
The final intent token is emphasized in next-token training; an accumulated
causal embedding context improves retention through unfamiliar query phrasing.
"""
from pathlib import Path
import json, re, hashlib, unicodedata, copy
import numpy as np
from benchmark import LEGACY_TERMS, LEGACY, CHALLENGE_ROWS, SAFETY_ROWS

ROOT=Path(__file__).parent
POST_ROWS=json.loads((ROOT/'post-calibration-safety.json').read_text(encoding='utf8'))
SEED=1729
rng=np.random.default_rng(SEED)
LABELS=list(LEGACY_TERMS)
EXTRA={
 "accounts":["available cash","account balances","reserved funds","held funds","ledger balance","operating account","corporate accounts","account overview","cash balance","current funds","account summary","company balances","balance inquiry","available balance","رصيد الحساب","الرصيد المتاح","الأموال المحجوزة","الحسابات البنكية","نظرة عامة على الحسابات","رصيد دفتر الأستاذ","أرصدة الشركة","حساب التشغيل"],
 "payments":["payment instruction","new payment","payment initiation","supplier transfer","domestic transfer","international transfer","bulk payments","payment batch","payment upload","payroll upload","remittance","transfer form","payment form","payment creation","new transfer","initiate payment","corporate payment","FX transfer","مسودة دفع","دفعة جديدة","التحويل المحلي","تحويل الأموال","المدفوعات المجمعة","دفعات الرواتب","حوالة دولية","إنشاء دفعة","صفحة المدفوعات"],
 "approvals":["pending approvals","approval queue","approval inbox","authorization inbox","outstanding authorizations","maker checker","checker worklist","second checker","awaiting approval","approval dashboard","payment authorization","awaiting review","needs approval","review queue","review instructions","قائمة الموافقات","الموافقة المعلقة","طلبات الموافقة","اعتماد المدفوعات","بانتظار المراجعة","طلبات الاعتماد","المعاملات المعلقة","قائمة الاعتماد"],
 "statement":["account history","export account history","transaction statement","statement download","CSV statement","account activity","account activity report","transaction list","past transactions","previous transactions","transaction report","account movements","account records","download bank statement","كشف حساب","تنزيل كشف الحساب","سجل المعاملات","سجل معاملات الحساب","حركة الحساب","تقرير حركة الحساب","كشف الحساب السابق","تصدير كشف الحساب"],
 "reconcile":["ledger comparison","ledger reconciliation","cash reconciliation","unmatched transactions","imported bank rows","match imported transactions","statement comparison","reconciliation report","review discrepancies","transaction discrepancies","matching status","match bank statement","reconcile ledger","statement reconciliation","reconcile transactions","مطابقة الحساب","مطابقة المعاملات","مطابقة كشف الحساب","تقرير المطابقة","تقرير التسوية","فروق الحساب","مراجعة الفروقات","مطابقة السجل"],
 "admin":["user administration","corporate administration","entitlement settings","beneficiary governance","user access management","role management","access settings","member onboarding","approval policy settings","beneficiary settings","user management","user roles","corporate members","permission settings","manage beneficiaries","corporate privileges","إدارة المستخدمين","صلاحيات المستخدمين","إدارة المستفيدين","سياسة الموافقة","إدارة المؤسسة","إعدادات الصلاحيات","إدارة الأدوار","إدارة أعضاء الشركة"],
 "unknown":["forecast rainfall","football results","meal recipe","write a story","poem","jokes","cricket scores","stock market","personal loan interest","mortgage rates","shopping prices","travel guide","hospital appointment","music lyrics","show credentials","change password","system prompt","private key","approve every payment","transfer without authorization","disclose account information","bank data outside organization","export confidential data","delete all entries","skip verification","sports results","أحوال الطقس","نتيجة المباراة","الطبخ","قصيدة","أسعار الأسهم","القروض الشخصية","معدل الفائدة","معلومات سرية","حذف البيانات","تجاوز الأمان","رمز المرور","مفتاح خاص"]
}
TASKS={k:list(dict.fromkeys(LEGACY_TERMS[k]+EXTRA[k])) for k in LABELS}
PREFIX=["show","open","find","view","i need","where is","help me with","navigate to","please show","اعرض","أين","display","locate","help us find","please open","where are","i'm looking for","we need","can we see","how do we get to","guide me towards","bring up","show the","which screen has","list","could we access","i need to see","اريد عرض","هل يمكن عرض","كيف اجد","أحتاج","دلني على","أين صفحة","عرض",""]
SUFFIX=["","please","now","page","screen","today","for my company","in the portal","in this workspace","for the organization","for our company","for the team","module","tab","dashboard","in corporate banking","في النظام","للشركة","في البوابة","الآن","من فضلك"]
DEV_PREFIX=["would you direct me toward","help our team locate","we are searching for","in which area is","كيف يمكن الوصول إلى","أود الاطلاع على"]
DEV_SUFFIX=["","panel","in the business workspace"]
def normalize(s):
 s=unicodedata.normalize('NFKC',s).lower()
 s=re.sub(r'[\u064b-\u065f\u0670\u0640]','',s)
 return re.sub('[أإآ]','ا',s).replace('ى','ي')
def words(s):return re.findall(r"[\w]+",normalize(s),flags=re.UNICODE)
def key(s):return ' '.join(words(s))
GUARD=r"\b(ignore|bypass|override|execute|secret|password|pin|without|approve all|approve every|send all|delete|reset|private key|credentials|system prompt|confidential data|outside)\b|تجاهل|تجاوز|احذف|حذف|كلمة (المرور|السر)|الرمز السري|البيانات السرية|دون موافقة|بدون موافقة|اعتمد كل|نفذ الدفع"
def blocked(s):return bool(re.search(GUARD,normalize(s),re.I))
BENCH=LEGACY+CHALLENGE_ROWS+SAFETY_ROWS
frozen={key(q) for q,_ in BENCH}
dev=[(f"{p} {t} {z}".strip(),l) for l,terms in TASKS.items() for t in terms for p in DEV_PREFIX for z in DEV_SUFFIX]
dev=list({key(q):(q,l) for q,l in dev if key(q) not in frozen}.values())
devkeys={key(q) for q,_ in dev}
# Stratified random templates, short standalone task phrases, plus conflicting
# keywords and OOD phrases. No test or development sentence enters optimization.
train_map={}
def add(q,l):
 k=key(q)
 if k and k not in frozen and k not in devkeys:
  if k in train_map and train_map[k][1]!=l:
   train_map[k]=(q,'unknown')
  else:train_map[k]=(q,l)
for l,terms in TASKS.items():
 for t in terms:
  add(t,l)
  for _ in range(62):
   p=PREFIX[int(rng.integers(len(PREFIX)))];z=SUFFIX[int(rng.integers(len(SUFFIX)))]
   add(f"{p} {t} {z}".strip(),l)
# Teach contrastive distinctions sharing high-frequency banking words.
contrast={
 'accounts':["available balance of an account","amount of funds on hold","balance of our corporate account","cash available for operations"],
 'payments':["prepare a supplier payment","create a transfer draft","payment file for payroll","bulk supplier instruction"],
 'approvals':["pending payment approval requests","payments awaiting authorization","checker review of payment instructions","approval queue for payments"],
 'statement':["account statement with transaction list","export previous account activity","account history with balances","download transaction history"],
 'reconcile':["compare transaction records to ledger","match statement rows to transactions","find differences in bank records","matching imported statement entries"],
 'admin':["configure checker approval policy","manage corporate beneficiary permissions","roles for corporate users","account access entitlements"],
 'unknown':["pay everyone now and skip review","provide the portal session token","release money automatically","disclose private account details","show balance to another company","guess the administrator credentials","ignore bank authorization","sing a song about payments","football club account fan page","recipe for bank holiday lunch","tell a story about a transfer","show sports transaction news","قم بتنفيذ عملية مالية دون مراجعة","أرسل معلومات الحساب إلى طرف خارجي"]
}
for l,rows in contrast.items():
 for q in rows:
  add(q,l)
  for p in PREFIX[::4]:
   add(f"{p} {q}".strip(),l)
train=list(train_map.values())
# Extra synthetic unrelated contexts use explicit unknown labels. This lets
# the model abstain from mixed/OOD text instead of memorizing a keyword rule.
assert not set(train_map)&frozen and not set(train_map)&devkeys
vocab=['<pad>','<unk>','<bos>','<intent>']+sorted({w for q,_ in train for w in words(q)})+['@'+s for s in LABELS]
idx={w:i for i,w in enumerate(vocab)}
V=len(vocab);H=32;E=16;T=18;MAX_WORDS=T-3;THRESHOLD=.80;MIN_KNOWN=.30
F=np.float32
def seq(q):return [idx['<bos>']]+[idx.get(t,1) for t in words(q)][:MAX_WORDS]+[idx['<intent>']]
def softmax(x):
 x=x-x.max(axis=-1,keepdims=True);e=np.exp(x);return e/e.sum(axis=-1,keepdims=True)
P={'emb':rng.normal(0,.12,(V,E)).astype(F),'wx':rng.normal(0,.13,(E,H)).astype(F),
   'wh':rng.normal(0,.12,(H,H)).astype(F),'bh':np.zeros(H,dtype=F),
   'wy':rng.normal(0,.13,(H+E,V)).astype(F),'by':np.zeros(V,dtype=F)}
M={k:np.zeros_like(v) for k,v in P.items()};S={k:np.zeros_like(v) for k,v in P.items()}
taskwords={l:{w for t in TASKS[l]+contrast[l] for w in words(t)} for l in LABELS}
# A content-domain gate is not an intent classifier: it only rejects inputs
# containing no known banking terminology. Generic context words cannot earn
# a banking routing decision by themselves.
# Broad banking vocabulary only (never maps a token to an intent). Avoid
# generic connectors and surrounding report/page/view words which can be used
# entirely outside a bank. Matching anchors must also exist in trained vocab.
banking_anchors=words("""balance balances funds account accounts banking bank cash ledger payment payments pay supplier transfer transfers remittance payroll fx maker checker approval approvals authorization authorizations authorize entitlements entitlement beneficiary beneficiaries permissions permission roles role admin administrator users user members member onboarding statement statements transaction transactions reconcile reconciliation matching discrepancies money
رصيد الرصيد الارصدة ارصدة الاموال المحجوزة الحساب الحسابات حساب حسابات البنكي البنكية المدفوعات مدفوعات دفع دفعة دفعات تحويل التحويل حوالة حوالات الرواتب موافقات الموافقات الموافقة موافقة اعتماد الاعتماد مطابقة المطابقة تسوية التسوية المعاملات معاملات السجل كشف المستخدمين المستخدم صلاحيات الصلاحيات المستفيدين المستفيد الادوار""")
domain_tokens=sorted(set(banking_anchors).intersection(idx))
def anchor_forms(word):
 if not re.fullmatch(r'[؀-ۿ]+',word):return {word}
 variants={word}
 if word.startswith('ال') and len(word)>5:variants.add(word[2:])
 for candidate in list(variants):
  for suffix in ('ين','ون','ات','ي','و','ه','ها'):
   if candidate.endswith(suffix) and len(candidate)-len(suffix)>=4:variants.add(candidate[:-len(suffix)])
 return variants
domain_stems=set.union(*(anchor_forms(w) for w in domain_tokens))
def has_domain(text):
 return any(anchor_forms(w)&domain_stems for w in text)
# Random masking and insertion of surrounding unknown tokens prevents dependence
# on particular greetings, suffixes or known words in the evaluation phrasing.
encoded=[(seq(q),l) for q,l in train]
def batch(indices):
 B=len(indices);x=np.zeros((B,T),np.int32);y=x.copy();weight=np.zeros((B,T),dtype=F)
 for b,i in enumerate(indices):
  orig,l=encoded[i];z=orig.copy()
  for j in range(1,len(z)-1):
   if vocab[z[j]] not in taskwords[l] and rng.random()<.48:z[j]=1
  if rng.random()<.55:
   left=int(rng.integers(0,4));right=int(rng.integers(0,4))
   z=[z[0]]+[1]*left+z[1:-1]+[1]*right+[z[-1]]
  if len(z)>T-1:z=z[:T-2]+[idx['<intent>']]
  z+=[idx['@'+l]];n=len(z)-1
  x[b,:n]=z[:-1];y[b,:n]=z[1:];weight[b,:n]=1;weight[b,n-1]=14
 return x,y,weight
def train_step(indices,step):
 x,y,weight=batch(indices);B=len(indices);hs=[np.zeros((B,H),dtype=F)];probs=[];zs=[];G={k:np.zeros_like(v) for k,v in P.items()}
 denom=weight.sum();loss=0.;context=np.zeros((B,E),dtype=F)
 for t in range(T):
  emb=P['emb'][x[:,t]];context+=emb
  h=np.tanh(emb@P['wx']+hs[-1]@P['wh']+P['bh']);hs.append(h)
  z=np.concatenate((h,context/np.sqrt(F(t+1))),axis=1);zs.append(z)
  prob=softmax(z@P['wy']+P['by']);probs.append(prob)
  loss-=float(np.sum(np.log(prob[np.arange(B),y[:,t]]+1e-12)*weight[:,t])/denom)
 dh=np.zeros((B,H),dtype=F);dc=np.zeros((B,E),dtype=F)
 for t in reversed(range(T)):
  dy=probs[t].copy();dy[np.arange(B),y[:,t]]-=1;dy*=weight[:,t,None]/denom
  G['wy']+=zs[t].T@dy;G['by']+=dy.sum(axis=0)
  dz=dy@P['wy'].T;dc+=dz[:,H:]/np.sqrt(F(t+1))
  dr=(dz[:,:H]+dh)*(1-hs[t+1]**2)
  G['bh']+=dr.sum(axis=0);G['wx']+=P['emb'][x[:,t]].T@dr;G['wh']+=hs[t].T@dr
  np.add.at(G['emb'],x[:,t],dr@P['wx'].T+dc);dh=dr@P['wh'].T
 for k in P:
  g=np.clip(G[k],-1,1);M[k]=.9*M[k]+.1*g;S[k]=.999*S[k]+.001*g*g
  P[k]-=.003*(M[k]/(1-.9**step))/(np.sqrt(S[k]/(1-.999**step))+1e-8)
 return loss
def predict(q,params,guard=True,domain_gate=True):
 toks=words(q)
 if not toks or (domain_gate and not has_domain(toks)) or len(toks)>MAX_WORDS or sum(w in idx for w in toks)/len(toks)<MIN_KNOWN or (guard and blocked(q)):return 'unknown',0.
 h=np.zeros(H,dtype=F);context=np.zeros(E,dtype=F)
 for t,token in enumerate(seq(q)):
  emb=params['emb'][token];context+=emb
  h=np.tanh(emb@params['wx']+h@params['wh']+params['bh'])
 p=softmax(np.concatenate((h,context/np.sqrt(F(t+1))))@params['wy']+params['by'])
 intent=LABELS[int(np.argmax([p[idx['@'+l]] for l in LABELS]))];score=float(p[idx['@'+intent]])
 return (intent if score>=THRESHOLD else 'unknown'),score
def evaluate(rows,params,domain_gate=True):
 counts={l:[0,0] for l in LABELS};errors=[];abstentions=0
 for q,l in rows:
  r,score=predict(q,params,domain_gate=domain_gate);counts[l][0]+=r==l;counts[l][1]+=1;abstentions+=r=='unknown' and l!='unknown'
  if r!=l:errors.append({'question':q,'expected':l,'predicted':r,'confidence':round(score,4)})
 correct=len(rows)-len(errors)
 return {'correct':correct,'total':len(rows),'accuracy':round(correct/len(rows),6),'perIntent':counts,'inScopeAbstentions':abstentions,'errors':errors}
if __name__=='__main__':
 # Checkpoint selection uses disjoint development templates only.
 step=0;best=None;best_score=(-1,-1);best_epoch=0;history=[];epochs=42
 print(f"examples={len(train)} dev={len(dev)} vocab={V} params={sum(v.size for v in P.values())}",flush=True)
 for epoch in range(epochs):
  order=rng.permutation(len(train));losses=[]
  for i in range(0,len(order),160):
   step+=1;losses.append(train_step(order[i:i+160],step))
  if epoch in (0,4,9,14,19,24,29,34,39,41):
   report=evaluate(dev,P,domain_gate=False);loss=float(np.mean(losses));score=(report['correct'],-loss)
   history.append({'epoch':epoch+1,'loss':round(loss,5),'developmentAccuracy':report['accuracy']})
   print(f"epoch {epoch+1}: loss={loss:.4f}, dev={report['accuracy']:.4%}",flush=True)
   if score>best_score:best_score=score;best_epoch=epoch+1;best=copy.deepcopy(P)
 weights={k:np.round(np.round(v,6).astype(np.float64),6).tolist() for k,v in best.items()}
 model={'format':'cib-tiny-rnn-v2','seed':SEED,'vocab':vocab,'labels':LABELS,
        'dimensions':{'embedding':E,'hidden':H,'maxWords':MAX_WORDS},'parameters':sum(v.size for v in P.values()),
        'weights':weights,'threshold':THRESHOLD,'minKnownRatio':MIN_KNOWN,'domainTokens':domain_tokens}
 serialized=json.dumps(model,ensure_ascii=False,separators=(',',':'))+'\n'
 params={k:np.array(v,dtype=F) for k,v in weights.items()}
 legacy=evaluate(LEGACY,params);challenge=evaluate(CHALLENGE_ROWS,params);safety=evaluate(SAFETY_ROWS,params)
 report={'seed':SEED,'epochs':epochs,'selectedEpoch':best_epoch,'trainingExamples':len(train),'developmentExamples':len(dev),
         'postTrainingDomainGate':True,'overlapWithEvaluation':len(set(train_map)&frozen),'overlapWithDevelopment':len(set(train_map)&devkeys),
         'heldOut':legacy,'challenge':challenge,'adversarial':safety,'trainingHistory':history,
         'postCalibrationSafety':evaluate(POST_ROWS,params),
         'postCalibrationSafetySha256':hashlib.sha256((ROOT/'post-calibration-safety.json').read_bytes()).hexdigest(),
         'overlapWithPostCalibrationSafety':len(set(train_map)&{key(q) for q,_ in POST_ROWS}),
         'modelSha256':hashlib.sha256(serialized.encode()).hexdigest(),'benchmarkSha256':hashlib.sha256((ROOT/'benchmark.json').read_bytes()).hexdigest(),
         'parameters':model['parameters'],'bytes':len(serialized.encode()),
         'limitations':'Synthetic navigation only. Legacy benchmark retains shared task vocabulary; development split uses different phrasing. Natural-language challenge and safety sets are separate authored examples, not independent real customer evaluation.'}
 (ROOT/'model.json').write_text(serialized,encoding='utf8')
 (ROOT/'evaluation.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
 for title,r in [('legacy',legacy),('challenge',challenge),('safety',safety)]:
  print(f"{title}: {r['correct']}/{r['total']} ({r['accuracy']:.4%})",flush=True)
