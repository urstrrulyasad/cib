import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
const ALIAS_REGEX = /^[a-zA-Z0-9 _-]+$/;
const MAX_BODY_BYTES = 4096;
const MAX_PAYMENTS = 1000;

interface Market {
  code: string;
  name: string;
  region: string;
  currency: string;
}

interface Payment {
  id: string;
  environment: 'IN_HOUSE_SIMULATION_ONLY';
  status: 'AWAITING_DEMO_CHECKER' | 'SIMULATED_COMPLETE_NO_FUNDS_MOVED' | 'SIMULATED_REJECTED';
  fromCountry: string;
  toCountry: string;
  type: 'DEMO_DOMESTIC' | 'DEMO_CROSS_BORDER';
  amount: number;
  currency: string;
  beneficiaryAlias: string;
  maker: string;
  checker: string | null;
  updatedAt: string;
}

const MARKETS: readonly Market[] = [
  { code: 'AE', name: 'United Arab Emirates', region: 'Gulf', currency: 'AED' },
  { code: 'SA', name: 'Saudi Arabia', region: 'Gulf', currency: 'SAR' },
  { code: 'BH', name: 'Bahrain', region: 'Gulf', currency: 'BHD' },
  { code: 'KW', name: 'Kuwait', region: 'Gulf', currency: 'KWD' },
  { code: 'OM', name: 'Oman', region: 'Gulf', currency: 'OMR' },
  { code: 'QA', name: 'Qatar', region: 'Gulf', currency: 'QAR' },
  { code: 'IN', name: 'India', region: 'India', currency: 'INR' },
  { code: 'SG', name: 'Singapore', region: 'Asia sample', currency: 'SGD' },
  { code: 'MY', name: 'Malaysia', region: 'Asia sample', currency: 'MYR' },
  { code: 'HK', name: 'Hong Kong', region: 'Asia sample', currency: 'HKD' },
];

const payments = new Map<string, Payment>();
const idempotency = new Map<string, string>();

const STATUS_TITLES: Record<number, string> = {
  400: 'Bad Request',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

function sendProblem(res: Response, status: number, detail: string, correlationId: string): void {
  res
    .status(status)
    .set('Content-Type', 'application/problem+json')
    .json({
      type: 'about:blank',
      title: STATUS_TITLES[status] ?? 'Error',
      status,
      detail,
      correlationId,
    });
}

function getCorrelationId(req: Request): string {
  const raw = req.headers['x-correlation-id'];
  if (typeof raw === 'string' && UUID_REGEX.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

function normalizeCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : null;
}

function parseAlias(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  if (input.trim().length === 0 || input.length > 80 || !ALIAS_REGEX.test(input)) {
    return null;
  }
  return input.trim();
}

function isValidAmount(amount: unknown): amount is number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return false;
  if (amount <= 0 || amount > 1_000_000) return false;
  return Math.abs(amount * 100 - Math.round(amount * 100)) <= 1e-6;
}

function roundToTwoDecimals(amount: number): number {
  return Math.round(amount * 100) / 100;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  const apiRouter = express.Router();

  apiRouter.use((req: Request, res: Response, next: NextFunction) => {
    const correlationId = getCorrelationId(req);
    res.locals.correlationId = correlationId;
    res.setHeader('X-Correlation-ID', correlationId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  apiRouter.use(express.json({ limit: MAX_BODY_BYTES }));

  apiRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
      sendProblem(res, 413, 'Request payload exceeds 4096 bytes', correlationId);
      return;
    }
    if (err instanceof SyntaxError) {
      sendProblem(res, 400, 'Request could not be processed', correlationId);
      return;
    }
    next(err);
  });

  apiRouter.get('/platform/capabilities', (_req: Request, res: Response) => {
    res.json({
      product: 'CIB foundation',
      phase: 1,
      authenticationEnabled: false,
      paymentsEnabled: false,
      approvalsEnabled: false,
      businessAuditEnabled: false,
    });
  });

  const mockEnabled = process.env.CIB_MOCK_ENABLED !== 'false';

  if (mockEnabled) {
    apiRouter.get('/mock/v1/catalog', (_req: Request, res: Response) => {
      res.json({
        environment: 'IN_HOUSE_SIMULATION_ONLY',
        markets: MARKETS,
        types: ['DEMO_DOMESTIC', 'DEMO_CROSS_BORDER'],
        notice: 'Illustrative markets and generic flows, not live country rails or regulatory coverage',
      });
    });

    apiRouter.post('/mock/v1/payments', (req: Request, res: Response) => {
      const correlationId = res.locals.correlationId as string;
      const keyHeader = req.headers['idempotency-key'];
      const key = typeof keyHeader === 'string' ? keyHeader : '';
      if (!IDEMPOTENCY_REGEX.test(key)) {
        sendProblem(res, 400, 'Invalid idempotency key', correlationId);
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const from = normalizeCode(body.fromCountry);
      const to = normalizeCode(body.toCountry);
      if (!from || !to) {
        sendProblem(res, 400, 'Missing demo field', correlationId);
        return;
      }

      const sourceMarket = MARKETS.find((m) => m.code === from);
      const targetMarket = MARKETS.find((m) => m.code === to);
      if (!sourceMarket || !targetMarket) {
        sendProblem(res, 400, 'Unknown demo market', correlationId);
        return;
      }

      const type = body.type;
      if (
        (type !== 'DEMO_DOMESTIC' && type !== 'DEMO_CROSS_BORDER') ||
        (from === to) !== (type === 'DEMO_DOMESTIC')
      ) {
        sendProblem(res, 400, 'Type must match domestic/cross-border countries', correlationId);
        return;
      }

      if (!isValidAmount(body.amount)) {
        sendProblem(res, 400, 'Invalid demo amount', correlationId);
        return;
      }
      const amount = roundToTwoDecimals(body.amount);

      const maker = parseAlias(body.maker);
      if (!maker) {
        sendProblem(res, 400, 'Invalid maker (demo aliases only)', correlationId);
        return;
      }

      const beneficiary = parseAlias(body.beneficiaryAlias);
      if (!beneficiary) {
        sendProblem(res, 400, 'Invalid beneficiaryAlias (demo aliases only)', correlationId);
        return;
      }

      const currency = normalizeCode(body.currency);
      if (!currency || sourceMarket.currency !== currency) {
        sendProblem(res, 400, 'Use source sample currency', correlationId);
        return;
      }

      const previousId = idempotency.get(key);
      if (previousId) {
        const existing = payments.get(previousId);
        if (existing) {
          if (
            existing.fromCountry !== from ||
            existing.toCountry !== to ||
            existing.type !== type ||
            existing.currency !== currency ||
            existing.amount !== amount ||
            existing.maker !== maker ||
            existing.beneficiaryAlias !== beneficiary
          ) {
            sendProblem(res, 409, 'Idempotency key already used for different demo data', correlationId);
            return;
          }
          res.status(200).json(existing);
          return;
        }
      }

      if (payments.size >= MAX_PAYMENTS) {
        sendProblem(res, 429, 'Demo capacity reached; restart to clear', correlationId);
        return;
      }

      const id = crypto.randomUUID();
      const payment: Payment = {
        id,
        environment: 'IN_HOUSE_SIMULATION_ONLY',
        status: 'AWAITING_DEMO_CHECKER',
        fromCountry: from,
        toCountry: to,
        type,
        amount,
        currency,
        beneficiaryAlias: beneficiary,
        maker,
        checker: null,
        updatedAt: new Date().toISOString(),
      };
      payments.set(id, payment);
      idempotency.set(key, id);
      res.status(201).json(payment);
    });

    apiRouter.get('/mock/v1/payments/:id', (req: Request, res: Response) => {
      const correlationId = res.locals.correlationId as string;
      const rawId = req.params.id;
      const id = Array.isArray(rawId) ? rawId[0] ?? '' : rawId;
      if (!UUID_REGEX.test(id)) {
        sendProblem(res, 400, 'Invalid demo payment identifier', correlationId);
        return;
      }
      const payment = payments.get(id);
      if (!payment) {
        sendProblem(res, 404, 'Demo payment not found', correlationId);
        return;
      }
      res.json(payment);
    });

    apiRouter.post('/mock/v1/payments/:id/decision', (req: Request, res: Response) => {
      const correlationId = res.locals.correlationId as string;
      const rawId = req.params.id;
      const id = Array.isArray(rawId) ? rawId[0] ?? '' : rawId;
      if (!UUID_REGEX.test(id)) {
        sendProblem(res, 400, 'Invalid demo payment identifier', correlationId);
        return;
      }
      const payment = payments.get(id);
      if (!payment) {
        sendProblem(res, 404, 'Demo payment not found', correlationId);
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const checker = parseAlias(body.checker);
      if (!checker) {
        sendProblem(res, 400, 'Invalid checker (demo aliases only)', correlationId);
        return;
      }

      if (payment.maker.toLowerCase() === checker.toLowerCase()) {
        sendProblem(res, 409, 'Demo maker and checker must differ', correlationId);
        return;
      }

      const action = body.action;
      if (action !== 'APPROVE' && action !== 'REJECT') {
        sendProblem(res, 400, 'Action must be APPROVE or REJECT', correlationId);
        return;
      }

      const targetStatus =
        action === 'APPROVE' ? 'SIMULATED_COMPLETE_NO_FUNDS_MOVED' : 'SIMULATED_REJECTED';

      if (payment.status !== 'AWAITING_DEMO_CHECKER') {
        if (
          payment.status === targetStatus &&
          payment.checker !== null &&
          payment.checker.toLowerCase() === checker.toLowerCase()
        ) {
          res.json(payment);
          return;
        }
        sendProblem(res, 409, 'Demo decision already recorded', correlationId);
        return;
      }

      const updated: Payment = {
        ...payment,
        status: targetStatus,
        checker,
        updatedAt: new Date().toISOString(),
      };
      payments.set(id, updated);
      res.json(updated);
    });
  }

  apiRouter.use((_req: Request, res: Response) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    sendProblem(res, 404, 'Endpoint not found', correlationId);
  });

  app.use('/api', apiRouter);

  const isProd = process.env.NODE_ENV === 'production';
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

  const port = 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`CIB server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
