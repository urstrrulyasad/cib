import {useState} from 'react';
import {Download, FileUp, Calculator, BookOpen} from 'lucide-react';
import {fetchApiJson,apiErrorMessage} from '../lib/api-error';
import {exportTable,parseTable} from '../lib/tabular';

type Account={id:string;name:string;currency:string;canDebit:boolean};
type Beneficiary={id:string;name:string};
export type ErpDraft={account:string;beneficiary:string;amount:string;purpose:string};
type Scenario={currency:string;opening:number;closing:number;lowest:number;firstShortfall:string|null;daily:{date:string;net:number;closing:number}[]};
type Preview={row:number;reference:string;status:'READY'|'INVALID';reason?:string;accountId?:string;beneficiaryId?:string;beneficiaryName?:string;amount?:string;currency?:string;purpose?:string};
type Statement={reference:string;direction:string;amount:string;currency:string;createdAt:string};
type Journal={paymentId:string;currency:string;transition:string;revision:number;createdAt:string;legs:{bucket:string;side:string;minor:string}[]};
const erpHeader=['reference','accountId','beneficiaryId','amount','purpose'];
const cashHeader=['date','direction','amount'];
const statementHeader=['reference','direction','amount','currency'];
export function TreasuryWorkbench({mode,lang,accounts,beneficiaries,onDraft,apiHeaders,journalEnabled=true}:{mode:'cash'|'erp'|'statement';lang:'en'|'ar';accounts:Account[];beneficiaries:Beneficiary[];onDraft:(d:ErpDraft)=>void;apiHeaders?:HeadersInit;journalEnabled?:boolean}){
 const headers=new Headers(apiHeaders);headers.set('Content-Type','application/json');
 const post=<T,>(url:string,body:unknown)=>fetchApiJson<T>('/api/pilot/v1/'+url,{method:'POST',headers,body:JSON.stringify(body)});
 const ar=lang==='ar',tr=(en:string,arabic:string)=>ar?arabic:en;
 const [account,setAccount]=useState(accounts[0]?.id??''),[csv,setCsv]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [scenario,setScenario]=useState<Scenario|null>(null),[previews,setPreviews]=useState<Preview[]|null>(null);
 const [statement,setStatement]=useState<Statement[]|null>(null),[journal,setJournal]=useState<Journal[]|null>(null);
 const money=(n:number,c:string)=>new Intl.NumberFormat(ar?'ar-AE':'en',{style:'currency',currency:c,currencyDisplay:'code'}).format(n);
 const today=new Date().toISOString().slice(0,10);
 const draftAccount=accounts.find(a=>a.canDebit);
 const example=mode==='cash'?cashHeader.join(',')+'\n'+today+',IN,100.00\n'+today+',OUT,50.00':erpHeader.join(',')+'\nINV-001,'+(draftAccount?.id??'account-id')+','+(beneficiaries[0]?.id??'beneficiary-id')+',100.00,Synthetic invoice';
 async function run(action:()=>Promise<void>){
   setBusy(true);setError('');try{await action();}catch(e){setError(apiErrorMessage(e,tr('Could not complete request.','تعذر إكمال الطلب.')));}finally{setBusy(false);}
 }
 const reset=()=>{setScenario(null);setPreviews(null);setStatement(null);setJournal(null);setError('');};
 return <section className="surface pilot-workbench">
   <h2>{mode==='cash'?tr('Cash planner','تخطيط السيولة'):mode==='erp'?tr('ERP payment review','مراجعة دفعات ERP'):(journalEnabled?tr('Statements and journal','الكشوف والسجل'):tr('Statements','الكشوف'))}</h2>
   {mode==='cash'&&<p>{tr('Plan expected receipts and expenses for the next 30 days. Opening cash already excludes reserved funds. This is a scenario, not a prediction.','خطط للمقبوضات والمصروفات خلال الثلاثين يوماً القادمة. الرصيد المتاح يستبعد المبالغ المحجوزة. هذا سيناريو وليس توقعاً.')}</p>}
   {mode==='erp'&&<p>{tr('Import up to 100 synthetic payment instructions. Validate each one, then review it through the normal payment approval flow. Import does not move funds.','استورد حتى 100 تعليمات دفع اصطناعية. تحقق من كل واحدة ثم راجعها عبر مسار الموافقة العادي. الاستيراد لا يحرك الأموال.')}</p>}
   {mode==='statement'&&<p>{!journalEnabled?tr('Read and export the latest 500 synthetic statement entries for an entitled account. The persistent journal is only available in authenticated mode.','اعرض وصدّر أحدث 500 قيد اصطناعي. السجل الدائم متاح في الوضع الموثق فقط.'):tr('Read and export the latest 500 statement entries and up to 200 new journal events for an account you can view. Historical demo balances are the journal baseline.','اعرض وصدّر أحدث 500 قيد كشف و200 حدث سجل جديد لحساب مصرح لك بعرضه. الأرصدة الاصطناعية السابقة هي نقطة بداية السجل.')}</p>}
   {error&&<p role="alert" className="pilot-error">{error}</p>}
   {mode!=='erp'&&<label className="pilot-form">{tr('Account','الحساب')}<select disabled={busy} value={account} onChange={e=>{setAccount(e.target.value);reset();}}>{accounts.map(a=><option value={a.id} key={a.id}>{a.name} · {a.currency}</option>)}</select></label>}
   {mode==='erp'&&<details className="pilot-id-guide"><summary>{tr('Account and beneficiary IDs for the CSV','معرفات الحسابات والمستفيدين لملف CSV')}</summary><ul>{accounts.filter(a=>a.canDebit).map(a=><li key={a.id}>{a.name}: <code>{a.id}</code></li>)}{beneficiaries.map(b=><li key={b.id}>{b.name}: <code>{b.id}</code></li>)}</ul></details>}
   {mode!=='statement'&&<form className="pilot-form" onSubmit={e=>{e.preventDefault();reset();void run(async()=>{
     if(mode==='cash')setScenario(await post<Scenario>('cash-plan',{accountId:account,rows:parseTable(csv,cashHeader,200)}));
     else setPreviews(await post<Preview[]>('erp-preview',{rows:parseTable(csv,erpHeader,100)}));
   });}}>
     <label>{tr('Choose a CSV file (optional)','اختر ملف CSV (اختياري)')}<input type="file" accept=".csv,text/csv" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;reset();if(file.size>25000){setError(tr('CSV file exceeds 25 KB.','يتجاوز ملف CSV حجم 25 كيلوبايت.'));return;}void run(async()=>{setCsv(await file.text());});}}/></label>
     <label>{tr('CSV rows','صفوف CSV')}<textarea dir="ltr" rows={7} required maxLength={25000} value={csv} placeholder={example} disabled={busy} onChange={e=>{setCsv(e.target.value);reset();}}/></label>
     <div className="pilot-action-row"><button type="button" className="btn" disabled={busy} onClick={()=>{setCsv(example);reset();}}>{tr('Use sample','استخدم عينة')}</button>
     <button type="button" className="btn" disabled={busy} onClick={()=>void exportTable(mode+'-template.csv',mode==='cash'?cashHeader:erpHeader,parseTable(example,mode==='cash'?cashHeader:erpHeader,2))}><Download size={16}/>{tr('Download template','تنزيل القالب')}</button>
     <button className="btn btn-primary" disabled={busy||!csv.trim()||(mode==='cash'&&!account)}>{mode==='cash'?<Calculator size={16}/>:<FileUp size={16}/>} {mode==='cash'?tr('Calculate scenario','احسب السيناريو'):tr('Validate rows','تحقق من الصفوف')}</button></div>
   </form>}
   {scenario&&<><div className="pilot-accounts" aria-live="polite">{[[tr('Opening available','الرصيد المتاح'),scenario.opening],[tr('Projected closing','الرصيد الختامي'),scenario.closing],[tr('Lowest balance','أقل رصيد'),scenario.lowest]].map(([label,value])=><article key={label} className="pilot-account"><span>{label}</span><strong dir="ltr">{money(Number(value),scenario.currency)}</strong></article>)}</div><p role="status" className={scenario.firstShortfall?'pilot-error':'pilot-cash-ok'}>{scenario.firstShortfall?tr('First projected shortfall: ','أول عجز متوقع: ')+scenario.firstShortfall:tr('No shortfall in this scenario.','لا يوجد عجز في هذا السيناريو.')}</p><div className="pilot-table-scroll"><table className="pilot-table"><thead><tr><th>{tr('Date','التاريخ')}</th><th>{tr('Net flow','صافي التدفق')}</th><th>{tr('Closing cash','الرصيد الختامي')}</th></tr></thead><tbody>{scenario.daily.map(d=><tr key={d.date}><td>{d.date}</td><td dir="ltr">{money(d.net,scenario.currency)}</td><td dir="ltr" className={d.closing<0?'pilot-negative':''}>{money(d.closing,scenario.currency)}</td></tr>)}</tbody></table></div></>}
   {previews&&<><p role="status">{previews.filter(p=>p.status==='READY').length} / {previews.length} {tr('rows ready for review','صفوف جاهزة للمراجعة')}</p><p>{tr('Fees and cumulative funds are checked during each payment review; READY is not an authorization.','يتم التحقق من الرسوم والأموال المتراكمة عند مراجعة كل دفعة؛ الجاهزية ليست تفويضاً.')}</p><div className="pilot-table-scroll"><table className="pilot-table"><thead><tr><th>{tr('Reference','المرجع')}</th><th>{tr('Payment / issue','الدفعة / المشكلة')}</th><th>{tr('Next step','الخطوة التالية')}</th></tr></thead><tbody>{previews.map(p=><tr key={p.row}><td>{p.reference}</td><td>{p.status==='READY'?money(Number(p.amount),p.currency!)+' · '+p.beneficiaryName:p.reason}</td><td>{p.status==='READY'?<button className="btn" onClick={()=>onDraft({account:p.accountId!,beneficiary:p.beneficiaryId!,amount:p.amount!,purpose:p.purpose!})}>{tr('Review payment','مراجعة الدفع')}</button>:tr('Fix row','صحح الصف')}</td></tr>)}</tbody></table></div></>}
   {mode==='statement'&&<div className="pilot-action-row"><button className="btn btn-primary" disabled={busy||!account} onClick={()=>{reset();void run(async()=>{const id=encodeURIComponent(account);const [s,j]=await Promise.all([fetchApiJson<Statement[]>('/api/pilot/v1/statement?accountId='+id,{headers}),journalEnabled?fetchApiJson<Journal[]>('/api/pilot/v1/journal?accountId='+id,{headers}):Promise.resolve(null)]);setStatement(s);setJournal(j);});}}><BookOpen size={16}/>{tr('Load account activity','عرض نشاط الحساب')}</button>{statement&&<button className="btn" onClick={()=>exportTable('cib-statement.csv',statementHeader,statement)}><Download size={16}/>{tr('Export CSV','تصدير CSV')}</button>}</div>}
   {statement&&<><h3>{tr('Statement entries','قيود الكشف')}</h3>{!statement.length?<p>{tr('No entries.','لا توجد قيود.')}</p>:<div className="pilot-table-scroll"><table className="pilot-table"><thead><tr><th>{tr('Reference','المرجع')}</th><th>{tr('Direction','الاتجاه')}</th><th>{tr('Amount','المبلغ')}</th><th>{tr('Date','التاريخ')}</th></tr></thead><tbody>{statement.map((s,i)=><tr key={i}><td>{s.reference}</td><td>{s.direction}</td><td dir="ltr">{s.amount} {s.currency}</td><td>{s.createdAt.slice(0,10)}</td></tr>)}</tbody></table></div>}</>}
   {journal&&<><h3>{tr('Payment journal','سجل المدفوعات')}</h3>{!journal.length?<p>{tr('No journal events since baseline.','لا توجد أحداث سجل منذ نقطة البداية.')}</p>:<div className="pilot-table-scroll"><table className="pilot-table"><thead><tr><th>{tr('Payment','الدفعة')}</th><th>{tr('Event','الحدث')}</th><th>{tr('Control postings (minor units)','قيود الرقابة (وحدات صغرى)')}</th></tr></thead><tbody>{journal.map((j,i)=><tr key={i}><td><code>{j.paymentId}</code><small>#{j.revision}</small></td><td>{j.transition}</td><td>{j.legs.map((l,k)=><div dir="ltr" key={k}>{l.side} {l.bucket} {l.minor} {j.currency}</div>)}</td></tr>)}</tbody></table></div>}</>}
 </section>;
}
