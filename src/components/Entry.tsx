import { lazy, Suspense, useEffect, useState } from 'react';
const EnterpriseWorkspace=lazy(()=>import('./EnterpriseWorkspace').then(m=>({default:m.EnterpriseWorkspace})));
const App=lazy(()=>import('../App').then(m=>({default:m.App})));
const PilotWorkspace=lazy(()=>import('./PilotWorkspace').then(m=>({default:m.PilotWorkspace})));
import { fetchApiJson } from '../lib/api-error';
export function Entry(){
 const [status,setStatus]=useState<{mode:'demo'|'oidc'|'enterprise';authenticated:boolean}|null>(null);
 const [error,setError]=useState(false);
 useEffect(()=>{let mounted=true;fetchApiJson<{mode:'demo'|'oidc'|'enterprise';authenticated:boolean}>('/api/auth/v1/status').then(value=>{if(mounted)setStatus(value);}).catch(()=>{if(mounted)setError(true);});return()=>{mounted=false};},[]);
 if(error)return <main className="pilot-login"><section className="pilot-login-card"><h1>Unable to connect</h1><button className="btn" onClick={()=>location.reload()}>Try again</button></section></main>;
 if(!status)return <main className="pilot-login"><section className="pilot-login-card"><p>Loading corporate banking…</p></section></main>;
 return <Suspense fallback={<main className="pilot-login"><section className="pilot-login-card">Loading workspace…</section></main>}>{status.mode==='enterprise'?<EnterpriseWorkspace authenticated={status.authenticated}/>:status.mode==='oidc'?<PilotWorkspace authenticated={status.authenticated}/>:<App/>}</Suspense>;
}
