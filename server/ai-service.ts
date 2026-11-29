import { GoogleGenAI, Type } from '@google/genai';
import type { Content, FunctionDeclaration, Part } from '@google/genai';
import { DomainHttpError } from './approval-engine.ts';
import {
  accounts,
  approvalRequests,
  corporates,
  FX_RATES,
  MARKETS,
  payments,
  toUsdEquivalent,
  virtualAccounts,
} from './store.ts';
import type {
  AiRiskDossier,
  RiskLevel,
  SanctionsStatus,
  TradeDocumentRecord,
} from './types.ts';

const MODEL = 'gemini-4-hydrogen';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new DomainHttpError(
      503,
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to enable Gemini AI workflows.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function handleAiError(err: unknown): never {
  if (err instanceof DomainHttpError) throw err;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
    throw new DomainHttpError(
      503,
      'Gemini API key was rejected or lacks permission. Please verify GEMINI_API_KEY in Settings > Secrets.',
    );
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    throw new DomainHttpError(
      429,
      'Gemini API rate limit reached. Please retry shortly.',
    );
  }
  throw new DomainHttpError(503, `AI service request failed: ${msg}`);
}

export interface ParsedPaymentDraft {
  fromCountry: string;
  toCountry: string;
  currency: string;
  amount: number;
  beneficiaryName: string;
  beneficiaryIban: string;
  type: 'DEMO_DOMESTIC' | 'DEMO_CROSS_BORDER';
  purpose: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  warnings: string[];
}

export async function parsePaymentInstruction(params: {
  corporateId: string;
  text?: string;
  fileDataBase64?: string;
  fileMimeType?: string;
}): Promise<ParsedPaymentDraft> {
  const ai = getAiClient();
  const corp = corporates.find((c) => c.id === params.corporateId);
  const corpAccounts = accounts.filter((a) => a.corporateId === params.corporateId);

  const marketList = MARKETS.map((m) => `${m.code} (${m.name}, ${m.currency})`).join(', ');
  const accountSummary = corpAccounts
    .map((a) => `${a.name}: country=${a.country}, currency=${a.currency}`)
    .join('; ');

  const promptText = `You are a corporate banking payment parser for ${corp?.name ?? 'Corporate Treasury'}.
Available markets: ${marketList}.
Corporate accounts: ${accountSummary}.
Extract a structured payment instruction from the user's text or attached invoice/remittance document.
Rules:
- Map fromCountry and toCountry to 2-letter ISO codes from the available markets list (default fromCountry to '${corp?.country ?? 'AE'}' if unspecified).
- currency must match the source market currency or invoice currency (uppercase 3-letter ISO).
- type must be 'DEMO_DOMESTIC' if fromCountry === toCountry, otherwise 'DEMO_CROSS_BORDER'.
- amount must be a positive number <= 1000000 rounded to 2 decimals.
- Include warnings if any field was inferred or ambiguous.

Instruction text:
${params.text?.trim() || '(See attached invoice/document)'}`;

  const parts: Part[] = [];
  if (params.fileDataBase64 && params.fileMimeType) {
    parts.push({
      inlineData: {
        mimeType: params.fileMimeType,
        data: params.fileDataBase64,
      },
    });
  }
  parts.push({ text: promptText });

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: { parts },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            fromCountry: { type: Type.STRING },
            toCountry: { type: Type.STRING },
            currency: { type: Type.STRING },
            amount: { type: Type.NUMBER },
            beneficiaryName: { type: Type.STRING },
            beneficiaryIban: { type: Type.STRING },
            type: { type: Type.STRING },
            purpose: { type: Type.STRING },
            confidence: { type: Type.STRING },
            warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: [
            'fromCountry',
            'toCountry',
            'currency',
            'amount',
            'beneficiaryName',
            'beneficiaryIban',
            'type',
            'purpose',
            'confidence',
            'warnings',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as ParsedPaymentDraft;
    const fromCode = MARKETS.some((m) => m.code === parsed.fromCountry?.toUpperCase())
      ? parsed.fromCountry.toUpperCase()
      : corp?.country ?? 'AE';
    const toCode = MARKETS.some((m) => m.code === parsed.toCountry?.toUpperCase())
      ? parsed.toCountry.toUpperCase()
      : 'IN';
    const sourceMarket = MARKETS.find((m) => m.code === fromCode);

    return {
      fromCountry: fromCode,
      toCountry: toCode,
      currency: sourceMarket?.currency ?? parsed.currency?.toUpperCase() ?? 'AED',
      amount: Math.min(1_000_000, Math.max(0.01, Math.round((Number(parsed.amount) || 100) * 100) / 100)),
      beneficiaryName: (parsed.beneficiaryName || 'Extracted Beneficiary').slice(0, 80),
      beneficiaryIban: (parsed.beneficiaryIban || 'PENDING-IBAN').slice(0, 34),
      type: fromCode === toCode ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER',
      purpose: (parsed.purpose || 'Invoice settlement').slice(0, 140),
      confidence: ['HIGH', 'MEDIUM', 'LOW'].includes(parsed.confidence) ? parsed.confidence : 'MEDIUM',
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    };
  } catch (err) {
    handleAiError(err);
  }
}

export async function screenPaymentRisk(params: {
  corporateId: string;
  fromCountry: string;
  toCountry: string;
  currency: string;
  amount: number;
  beneficiaryName: string;
  beneficiaryIban: string;
  purpose: string;
}): Promise<AiRiskDossier> {
  const ai = getAiClient();
  const amountUsdEq = toUsdEquivalent(params.amount, params.currency);
  const recentCorpPayments = payments
    .filter((p) => p.corporateId === params.corporateId)
    .slice(0, 10)
    .map((p) => ({
      beneficiaryName: p.beneficiaryName,
      corridor: `${p.fromCountry}->${p.toCountry}`,
      amountUsdEq: p.amountUsdEq,
      status: p.status,
    }));

  const prompt = `You are a corporate banking Fraud, Anomaly & Sanctions Screening AI officer.
Evaluate this proposed payment against the corporate's recent baseline and compliance heuristics:
Proposed Payment:
- Corridor: ${params.fromCountry} -> ${params.toCountry}
- Amount: ${params.amount} ${params.currency} (approx $${amountUsdEq} USD)
- Beneficiary: ${params.beneficiaryName} (IBAN/Acct: ${params.beneficiaryIban})
- Purpose: ${params.purpose}

Recent Corporate Payments History:
${JSON.stringify(recentCorpPayments)}

Assess:
1. Whether this is a first-time beneficiary or unusual corridor.
2. Whether the amount is anomalous vs recent baseline or exceeds $50,000 dual-stage threshold.
3. Sanctions/PEP/purpose clarity red flags (e.g., vague purpose like "consulting fee urgent", shell/sanctioned terms, mismatched IBAN prefix vs destination country).
Return a calibrated riskScore (0-100), riskLevel (LOW, MEDIUM, HIGH, CRITICAL), sanctionsStatus (CLEAR, REVIEW, HIT), concise flags array, and a 1-2 sentence summaryRationale for the human Checker.`;

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            riskScore: { type: Type.INTEGER },
            riskLevel: { type: Type.STRING },
            sanctionsStatus: { type: Type.STRING },
            flags: { type: Type.ARRAY, items: { type: Type.STRING } },
            summaryRationale: { type: Type.STRING },
          },
          required: ['riskScore', 'riskLevel', 'sanctionsStatus', 'flags', 'summaryRationale'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      riskScore: number;
      riskLevel: RiskLevel;
      sanctionsStatus: SanctionsStatus;
      flags: string[];
      summaryRationale: string;
    };

    const score = Math.min(100, Math.max(0, Math.round(Number(parsed.riskScore) || 20)));
    const level: RiskLevel = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(parsed.riskLevel)
      ? parsed.riskLevel
      : score >= 75
        ? 'HIGH'
        : score >= 40
          ? 'MEDIUM'
          : 'LOW';
    const sanctions: SanctionsStatus = ['CLEAR', 'REVIEW', 'HIT'].includes(parsed.sanctionsStatus)
      ? parsed.sanctionsStatus
      : 'CLEAR';

    return {
      riskScore: score,
      riskLevel: level,
      sanctionsStatus: sanctions,
      flags: Array.isArray(parsed.flags) ? parsed.flags.slice(0, 6) : [],
      summaryRationale: parsed.summaryRationale || 'Automated risk screening completed.',
      screenedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleAiError(err);
  }
}

export interface SweepProposal {
  title: string;
  sourceAccountId: string;
  targetAccountId: string;
  sourceAmount: number;
  sourceCurrency: string;
  targetCurrency: string;
  estimatedAnnualBenefitUsd: number;
  rationale: string;
}

export interface PredictiveLiquidityResult {
  net30dProjectionUsd: number;
  idleCashIdentifiedUsd: number;
  forecastSummary: string;
  proposals: SweepProposal[];
}

export async function predictLiquidityAndSweeps(
  corporateId: string,
): Promise<PredictiveLiquidityResult> {
  const ai = getAiClient();
  const corp = corporates.find((c) => c.id === corporateId);
  const corpAccounts = accounts.filter((a) => a.corporateId === corporateId);
  const pendingOutflows = payments
    .filter((p) => p.corporateId === corporateId && p.status === 'PENDING_APPROVAL')
    .map((p) => ({
      fromAccountId: p.fromAccountId,
      amount: p.amount,
      currency: p.currency,
      amountUsdEq: p.amountUsdEq,
    }));

  const accountPayload = corpAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.accountType,
    currency: a.currency,
    availableBalance: a.availableBalance,
    usdEquivalent: toUsdEquivalent(a.availableBalance, a.currency),
  }));

  const prompt = `You are a Corporate Liquidity & FX Optimization AI for ${corp?.name ?? 'Corporate Treasury'}.
Analyze the corporate's live accounts, pending payment outflows, and FX rates to forecast 30-day net liquidity and recommend 1-3 concrete liquidity sweep or FX conversion proposals.

Accounts:
${JSON.stringify(accountPayload)}

Pending Outflows:
${JSON.stringify(pendingOutflows)}

FX Rates (USD per unit):
${JSON.stringify(FX_RATES)}

Rules:
- Every proposal MUST use an exact existing 'id' from Accounts for sourceAccountId and targetAccountId (and sourceAccountId !== targetAccountId).
- sourceAmount MUST be <= source account's availableBalance and > 0.
- sourceCurrency MUST match the source account's currency; targetCurrency MUST match the target account's currency.
- Focus on concentrating idle operating cash into CONCENTRATION_POOL or funding upcoming cross-currency trade/settlement obligations efficiently.`;

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            net30dProjectionUsd: { type: Type.NUMBER },
            idleCashIdentifiedUsd: { type: Type.NUMBER },
            forecastSummary: { type: Type.STRING },
            proposals: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  sourceAccountId: { type: Type.STRING },
                  targetAccountId: { type: Type.STRING },
                  sourceAmount: { type: Type.NUMBER },
                  sourceCurrency: { type: Type.STRING },
                  targetCurrency: { type: Type.STRING },
                  estimatedAnnualBenefitUsd: { type: Type.NUMBER },
                  rationale: { type: Type.STRING },
                },
                required: [
                  'title',
                  'sourceAccountId',
                  'targetAccountId',
                  'sourceAmount',
                  'sourceCurrency',
                  'targetCurrency',
                  'estimatedAnnualBenefitUsd',
                  'rationale',
                ],
              },
            },
          },
          required: [
            'net30dProjectionUsd',
            'idleCashIdentifiedUsd',
            'forecastSummary',
            'proposals',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as PredictiveLiquidityResult;
    const validProposals = (parsed.proposals ?? []).filter((prop) => {
      const src = corpAccounts.find((a) => a.id === prop.sourceAccountId);
      const dst = corpAccounts.find((a) => a.id === prop.targetAccountId);
      return (
        src &&
        dst &&
        src.id !== dst.id &&
        prop.sourceAmount > 0 &&
        prop.sourceAmount <= src.availableBalance
      );
    }).map((prop) => {
      const src = corpAccounts.find((a) => a.id === prop.sourceAccountId)!;
      const dst = corpAccounts.find((a) => a.id === prop.targetAccountId)!;
      return {
        ...prop,
        sourceCurrency: src.currency,
        targetCurrency: dst.currency,
        sourceAmount: Math.round(prop.sourceAmount * 100) / 100,
        estimatedAnnualBenefitUsd: Math.round(Number(prop.estimatedAnnualBenefitUsd || 0) * 100) / 100,
      };
    });

    return {
      net30dProjectionUsd: Math.round(Number(parsed.net30dProjectionUsd || 0) * 100) / 100,
      idleCashIdentifiedUsd: Math.round(Number(parsed.idleCashIdentifiedUsd || 0) * 100) / 100,
      forecastSummary: parsed.forecastSummary || 'Liquidity analysis completed.',
      proposals: validProposals,
    };
  } catch (err) {
    handleAiError(err);
  }
}

export async function screenTradeDiscrepancy(params: {
  instrumentType: 'LC' | 'BG';
  beneficiaryName: string;
  advisingBank: string;
  amount: number;
  currency: string;
  incoterms: string;
  expiryDate: string;
  goodsOrContractSummary: string;
  documents?: TradeDocumentRecord[];
}): Promise<{ status: 'CLEAR' | 'WARNING' | 'CRITICAL'; notes: string[] }> {
  const ai = getAiClient();
  const docsBlock =
    params.documents && params.documents.length > 0
      ? `\nAttached Trade Document Vault Items:\n${params.documents
          .map(
            (d) =>
              `- ${d.documentType} (${d.documentNumber}): Amount ${d.statedAmount} ${d.currency}, ShipDate ${d.shipmentDate}, Ports ${d.portOfLoading} -> ${d.portOfDischarge}. Notes: ${d.summaryNotes}`,
          )
          .join('\n')}`
      : '';

  const prompt = `You are a Trade Finance UCP 600 & URDG 758 Compliance AI Reviewer.
Review this ${params.instrumentType} draft and any attached documents for UCP 600 / Incoterms discrepancies, late shipment dates, amount mismatches, port mismatches, or ambiguous clauses:
- Beneficiary: ${params.beneficiaryName}
- Advising Bank: ${params.advisingBank}
- Amount: ${params.amount} ${params.currency}
- Incoterms: ${params.incoterms}
- Expiry Date: ${params.expiryDate}
- Goods / Contract Summary: ${params.goodsOrContractSummary}${docsBlock}

Return status ('CLEAR', 'WARNING', or 'CRITICAL') and 1-4 concise documentary notes.`;

  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            status: { type: Type.STRING },
            notes: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['status', 'notes'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      status: 'CLEAR' | 'WARNING' | 'CRITICAL';
      notes: string[];
    };
    return {
      status: ['CLEAR', 'WARNING', 'CRITICAL'].includes(parsed.status) ? parsed.status : 'WARNING',
      notes: Array.isArray(parsed.notes) && parsed.notes.length > 0 ? parsed.notes : ['Terms reviewed.'],
    };
  } catch (err) {
    handleAiError(err);
  }
}

const copilotTools: FunctionDeclaration[] = [
  {
    name: 'get_corporate_accounts',
    description:
      'Retrieve live physical bank accounts, available balances, holds, USD equivalents, and virtual IBANs for the active corporate.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_pending_approvals',
    description:
      'Retrieve pending and recent corporate approval workflow tasks across payments, liquidity sweeps, and trade finance, including AI risk dossiers.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_fx_rates',
    description: 'Retrieve current corporate treasury FX spot rates and spreads.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_recent_payments',
    description: 'Retrieve recent payment orders and their settlement or pending status.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

function executeCopilotTool(corporateId: string, name: string): unknown {
  if (name === 'get_corporate_accounts') {
    const corpAccounts = accounts
      .filter((a) => a.corporateId === corporateId)
      .map((a) => ({
        id: a.id,
        name: a.name,
        iban: a.iban,
        currency: a.currency,
        availableBalance: a.availableBalance,
        holdAmount: a.holdAmount,
        usdEquivalent: toUsdEquivalent(a.availableBalance, a.currency),
        type: a.accountType,
      }));
    const vams = virtualAccounts.filter((v) => v.corporateId === corporateId);
    return { accounts: corpAccounts, virtualAccounts: vams };
  }
  if (name === 'get_pending_approvals') {
    return approvalRequests
      .filter((a) => a.corporateId === corporateId)
      .map((a) => ({
        id: a.id,
        domain: a.domain,
        summary: a.summary,
        amount: a.amount,
        currency: a.currency,
        amountUsdEq: a.amountUsdEq,
        status: a.status,
        currentStageOrder: a.currentStageOrder,
        totalStages: a.stages.length,
        makerName: a.makerName,
        aiRiskDossier: a.aiRiskDossier,
      }));
  }
  if (name === 'get_fx_rates') {
    return FX_RATES;
  }
  if (name === 'get_recent_payments') {
    return payments
      .filter((p) => p.corporateId === corporateId)
      .slice(0, 15)
      .map((p) => ({
        id: p.id,
        beneficiaryName: p.beneficiaryName,
        corridor: `${p.fromCountry}->${p.toCountry}`,
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        aiRiskLevel: p.aiRiskDossier?.riskLevel ?? 'UNSCREENED',
      }));
  }
  return { error: 'Unknown tool' };
}

export async function runTreasuryCopilot(params: {
  corporateId: string;
  actorName: string;
  actorRole: string;
  message: string;
  history: Array<{ role: 'user' | 'model'; text: string }>;
}): Promise<{ reply: string; toolsUsed: string[] }> {
  const ai = getAiClient();
  const corp = corporates.find((c) => c.id === params.corporateId);

  const systemInstruction = `You are the CIB Nexus Conversational Treasury & Cashflow Copilot assisting ${params.actorName} (${params.actorRole}) at ${corp?.name ?? 'Corporate Entity'} (Base Currency: ${corp?.baseCurrency ?? 'AED'}).
Always call the provided tools to inspect live account balances, virtual accounts, pending approvals, FX rates, and payments before citing figures.
Be concise, executive, and accurate. Use tabular-friendly formatting for numbers. Never invent balances or claim to have executed a payment—explain that instructions always require Maker-Checker approval.`;

  const contents: Content[] = [
    ...params.history.slice(-8).map((h) => ({
      role: h.role,
      parts: [{ text: h.text }],
    })),
    { role: 'user', parts: [{ text: params.message }] },
  ];

  const toolsUsed = new Set<string>();

  try {
    let response = await ai.models.generateContent({
      model: MODEL,
      contents,
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: copilotTools }],
      },
    });

    // Up to 3 tool-calling turns
    for (let step = 0; step < 3 && response.functionCalls && response.functionCalls.length > 0; step++) {
      const modelContent = response.candidates?.[0]?.content;
      if (!modelContent) break;

      const toolResponseParts: Part[] = response.functionCalls.map((fc) => {
        const fnName = fc.name ?? '';
        toolsUsed.add(fnName);
        const result = executeCopilotTool(params.corporateId, fnName);
        return {
          functionResponse: {
            id: fc.id,
            name: fnName,
            response: { result },
          },
        };
      });

      contents.push(modelContent);
      contents.push({ role: 'user', parts: toolResponseParts });

      response = await ai.models.generateContent({
        model: MODEL,
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: copilotTools }],
        },
      });
    }

    return {
      reply: response.text?.trim() || 'Unable to generate a response from live treasury data.',
      toolsUsed: Array.from(toolsUsed),
    };
  } catch (err) {
    handleAiError(err);
  }
}
