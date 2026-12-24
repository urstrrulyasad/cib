import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import { authMode, loadPilotIdentityConfig } from './server/pilot-auth.ts';
import { DurableState } from './server/durable-state.ts';
import { processSandboxClearing } from './server/sandbox-clearing.ts';
import { sweepExpiredApprovals } from './server/approval-engine.ts';
import { createCibApiRouter } from './server/routes.ts';
import { createEnterpriseRouter, loadEnterpriseConfig } from './server/enterprise-router.ts';

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  const mode=process.env.CIB_AUTH_MODE==='enterprise'?'enterprise':authMode();
  if(mode!=='demo'&&(process.env.NODE_ENV!=='production'||process.env.CIB_DEMO_BIND_ALL==='true'))throw new Error('OIDC pilot requires production frontend and loopback binding behind an HTTPS reverse proxy');
  let state:DurableState|undefined;
  if(mode==='oidc'){
    if(!process.env.CIB_STATE_DB_PATH||process.env.CIB_STATE_DB_PATH===':memory:')throw new Error('Pilot requires CIB_STATE_DB_PATH on dedicated persistent storage');
    if(!process.env.CIB_APPROVAL_SIGNING_SECRET||process.env.CIB_APPROVAL_SIGNING_SECRET.length<32)throw new Error('Pilot requires a stable CIB_APPROVAL_SIGNING_SECRET (at least 32 characters)');
    state=new DurableState(process.env.CIB_STATE_DB_PATH);
  }
  if(mode==='enterprise')app.use('/api',createEnterpriseRouter(await loadEnterpriseConfig()));
  else {
    const identity=mode==='oidc'?await loadPilotIdentityConfig():undefined;
    app.use('/api', createCibApiRouter({identity,state}));
  }
  if(state){
    const durable=state;
    const expire=()=>{try{durable.transaction(()=>sweepExpiredApprovals(undefined,undefined,'PAYMENT'));}catch{console.error('Banking checkpoint expiry sweep failed');}};
    expire();setInterval(expire,30000).unref();
    let clearingPaused=false;const clear=()=>{if(clearingPaused)return;try{durable.transaction(()=>processSandboxClearing());}catch{clearingPaused=true;console.error('Sandbox clearing paused; operator review and restart required');}};
    clear();setInterval(clear,2000).unref();
  }

  const isProd = process.env.NODE_ENV === 'production';
  if(mode!=='demo')app.use((_req,res,next)=>{
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
    next();
  });
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  const port = Number(process.env.PORT || 3000);
  const host = process.env.CIB_DEMO_BIND_ALL === 'true' ? '0.0.0.0' : '127.0.0.1';
  app.listen(port, host, () => {
    console.log(`CIB Nexus synthetic demo listening on http://${host}:${port}; no real banking usage`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
