import { useMemo, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  parsePaymentWithAi,
  predictLiquidityWithAi,
  screenPaymentWithAi,
  streamAiCopilot,
  submitLiquiditySweep,
} from '../lib/cib-api';
import type {
  AiRiskDossier,
  CopilotDraftProposal,
  ParsedPaymentDraft,
  PredictiveLiquidityResult,
  SweepProposal,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, riskLabel, statusClass } from '../lib/format';

interface AiIntelligenceViewProps {
  workspace: WorkspacePayload;
  aiConfigured: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onOpenPaymentDraft: (draft: ParsedPaymentDraft) => void;
  onNavigateTab: (tab: 'payments' | 'liquidity' | 'approvals') => void;
}

type AiEngineTab = 'copilot' | 'parser' | 'risk' | 'liquidity';

export function AiIntelligenceView({
  workspace,
  aiConfigured,
  onRefresh,
  onNotify,
  onOpenPaymentDraft,
  onNavigateTab,
}: AiIntelligenceViewProps) {
  const { accounts, payments, approvalRequests, corporate, actor } = workspace;

  const [engineTab, setEngineTab] = useState<AiEngineTab>('copilot');

  // Engine 1: Grounded Streaming Copilot
  const [copilotPrompt, setCopilotPrompt] = useState('');
  const [copilotHistory, setCopilotHistory] = useState<
    Array<{
      role: 'user' | 'model';
      text: string;
      toolsUsed?: string[];
      draftProposals?: CopilotDraftProposal[];
    }>
  >([]);
  const [copilotStreaming, setCopilotStreaming] = useState(false);
  const [copilotError, setCopilotError] = useState<string | null>(null);

  // Engine 2: NL Payment & Multimodal Invoice Parser
  const [nlText, setNlText] = useState('');
  const [invoiceFileName, setInvoiceFileName] = useState<string | null>(null);
  const [invoiceBase64, setInvoiceBase64] = useState<string | undefined>(undefined);
  const [invoiceMime, setInvoiceMime] = useState<string | undefined>(undefined);
  const [parsing, setParsing] = useState(false);
  const [parsedDraft, setParsedDraft] = useState<ParsedPaymentDraft | null>(null);

  // Engine 3: Fraud, Anomaly & Sanctions Screener
  const [screenAccountId, setScreenAccountId] = useState(accounts[0]?.id ?? '');
  const [screenToCountry, setScreenToCountry] = useState('IN');
  const [screenAmount, setScreenAmount] = useState('85000');
  const [screenBenName, setScreenBenName] = useState('Pacific Maritime Bunkering Pte');
  const [screenBenIban, setScreenBenIban] = useState('SG99DBSS00019928374');
  const [screenPurpose, setScreenPurpose] = useState('Urgent consulting retainer settlement');
  const [screening, setScreening] = useState(false);
  const [adHocDossier, setAdHocDossier] = useState<AiRiskDossier | null>(null);

  // Engine 4: Predictive Liquidity & Sweeps
  const [predicting, setPredicting] = useState(false);
  const [forecast, setForecast] = useState<PredictiveLiquidityResult | null>(null);
  const [stagingSweepIdx, setStagingSweepIdx] = useState<number | null>(null);

  const screenedOrders = useMemo(
    () => payments.filter((p) => p.aiRiskDossier !== null),
    [payments],
  );

  const pendingOver50k = useMemo(
    () => approvalRequests.filter((a) => a.status === 'IN_REVIEW' && a.amountUsdEq >= 50000).length,
    [approvalRequests],
  );

  async function handleCopilotAsk(promptOverride?: string) {
    const q = (promptOverride ?? copilotPrompt).trim();
    if (!q || copilotStreaming) return;
    setCopilotError(null);
    const snapshot = copilotHistory.map((m) => ({ role: m.role, text: m.text }));
    setCopilotHistory((prev) => [
      ...prev,
      { role: 'user', text: q },
      { role: 'model', text: '', toolsUsed: [], draftProposals: [] },
    ]);
    if (!promptOverride) setCopilotPrompt('');
    setCopilotStreaming(true);

    try {
      await streamAiCopilot(corporate.id, actor.id, q, snapshot, {
        onMeta: (meta) => {
          setCopilotHistory((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === 'model') {
              copy[copy.length - 1] = {
                ...last,
                toolsUsed: meta.toolsUsed,
                draftProposals: meta.draftProposals,
              };
            }
            return copy;
          });
        },
        onChunk: (delta) => {
          setCopilotHistory((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === 'model') {
              copy[copy.length - 1] = { ...last, text: last.text + delta };
            }
            return copy;
          });
        },
      });
    } catch (err) {
      setCopilotHistory((prev) => {
        const copy = [...prev];
        if (copy.length > 0 && copy[copy.length - 1]?.role === 'model' && !copy[copy.length - 1].text) {
          copy.pop();
        }
        return copy;
      });
      setCopilotError(apiErrorMessage(err, 'Treasury Copilot SSE stream failed.'));
    } finally {
      setCopilotStreaming(false);
    }
  }

  function handleInvoiceUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setInvoiceFileName(null);
      setInvoiceBase64(undefined);
      setInvoiceMime(undefined);
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      onNotify('error', 'Invoice document must be under 4 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      setInvoiceFileName(file.name);
      setInvoiceBase64(idx >= 0 ? result.slice(idx + 1) : result);
      setInvoiceMime(file.type || 'application/pdf');
    };
    reader.readAsDataURL(file);
  }

  async function handleParseSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!nlText.trim() && !invoiceBase64) {
      onNotify('error', 'Enter a payment email/note or upload an invoice PDF/image.');
      return;
    }
    setParsing(true);
    try {
      const res = await parsePaymentWithAi(corporate.id, actor.id, {
        text: nlText.trim() || undefined,
        fileDataBase64: invoiceBase64,
        fileMimeType: invoiceMime,
      });
      setParsedDraft(res);
      onNotify('success', `Extracted structured payment draft (${res.confidence} confidence).`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Payment parsing failed.'));
    } finally {
      setParsing(false);
    }
  }

  async function handleRunRiskScreen(e: React.FormEvent) {
    e.preventDefault();
    if (!screenAccountId || !screenBenName.trim() || !screenBenIban.trim()) {
      onNotify('error', 'Select source account and enter beneficiary details.');
      return;
    }
    setScreening(true);
    try {
      const dossier = await screenPaymentWithAi(corporate.id, actor.id, {
        fromAccountId: screenAccountId,
        toCountry: screenToCountry.trim().toUpperCase(),
        amount: Number(screenAmount) || 0,
        beneficiaryName: screenBenName.trim(),
        beneficiaryIban: screenBenIban.trim(),
        purpose: screenPurpose.trim(),
      });
      setAdHocDossier(dossier);
      onNotify(
        'success',
        `Risk Dossier scored ${dossier.riskScore}/100 (${dossier.riskLevel} · Sanctions ${dossier.sanctionsStatus}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Fraud & sanctions screening failed.'));
    } finally {
      setScreening(false);
    }
  }

  async function handlePredictLiquidity() {
    setPredicting(true);
    try {
      const res = await predictLiquidityWithAi(corporate.id, actor.id);
      setForecast(res);
      onNotify('success', `Generated 30-day cashflow forecast with ${res.proposals.length} sweep proposals.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Predictive liquidity analysis failed.'));
    } finally {
      setPredicting(false);
    }
  }

  async function handleStageSweepProposal(proposal: SweepProposal, idx: number) {
    setStagingSweepIdx(idx);
    try {
      const res = await submitLiquiditySweep(corporate.id, actor.id, {
        sourceAccountId: proposal.sourceAccountId,
        targetAccountId: proposal.targetAccountId,
        sourceAmount: proposal.sourceAmount,
        aiRecommended: true,
        rationale: `${proposal.title}: ${proposal.rationale}`,
      });
      await onRefresh();
      onNotify(
        'success',
        `Staged AI sweep proposal for Approval Engine (${res.approval.id}) — Maker-Checker approval required.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not stage sweep proposal.'));
    } finally {
      setStagingSweepIdx(null);
    }
  }

  return (
    <>
      {!aiConfigured && (
        <div className="banner banner-error" role="status">
          <span>
            GEMINI_API_KEY is not configured in the server environment. Add a server-side key in
            Settings &gt; Secrets to enable live Gemini 4 AI execution. Upstream AI unavailability is
            surfaced transparently without simulated outputs.
          </span>
        </div>
      )}

      {/* 4-Column Engine Readiness & Telemetry Strip */}
      <section className="kpi-grid" aria-label="AI Intelligence Platform Metrics">
        <div className="kpi-cell">
          <div className="kpi-label">Engine 01 · Treasury Copilot</div>
          <div className="kpi-value">7 Tools</div>
          <div className="kpi-meta">Tenant-scoped SSE · Read &amp; Draft Only</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Engine 02 · Multimodal Parser</div>
          <div className="kpi-value">{parsedDraft ? parsedDraft.confidence : 'Ready'}</div>
          <div className="kpi-meta">Text, Email &amp; PDF/Image Extraction</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Engine 03 · Risk &amp; Sanctions</div>
          <div className="kpi-value">{screenedOrders.length} Dossiers</div>
          <div className="kpi-meta">{pendingOver50k} high-value items awaiting Checker</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Engine 04 · Predictive Sweeps</div>
          <div className="kpi-value">
            {forecast ? formatCompactUsd(forecast.idleCashIdentifiedUsd) : '30-Day'}
          </div>
          <div className="kpi-meta">
            {forecast
              ? `Net Forecast ${formatCompactUsd(forecast.net30dProjectionUsd)}`
              : 'Idle Cash & FX Sweep Forecaster'}
          </div>
        </div>
      </section>

      {/* Engine Sub-Navigation */}
      <div className="segmented" role="tablist" aria-label="AI Intelligence Engines">
        <button
          type="button"
          className={`seg-btn ${engineTab === 'copilot' ? 'active' : ''}`}
          onClick={() => setEngineTab('copilot')}
        >
          01. Treasury Copilot (SSE)
        </button>
        <button
          type="button"
          className={`seg-btn ${engineTab === 'parser' ? 'active' : ''}`}
          onClick={() => setEngineTab('parser')}
        >
          02. NL &amp; Invoice Parser
        </button>
        <button
          type="button"
          className={`seg-btn ${engineTab === 'risk' ? 'active' : ''}`}
          onClick={() => setEngineTab('risk')}
        >
          03. Fraud &amp; Sanctions Screening
        </button>
        <button
          type="button"
          className={`seg-btn ${engineTab === 'liquidity' ? 'active' : ''}`}
          onClick={() => setEngineTab('liquidity')}
        >
          04. Predictive Liquidity &amp; Sweeps
        </button>
      </div>

      {/* ENGINE 1: Grounded Streaming Treasury Copilot */}
      {engineTab === 'copilot' && (
        <section className="grid-sidebar-split">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Conversational Treasury &amp; Cashflow Copilot</h2>
                <p className="surface-sub">
                  Streams live grounded synthesis scoped to {corporate.name} and {actor.name}&apos;s
                  entitled accounts. Drafts proposals only—never bypasses Maker-Checker.
                </p>
              </div>
            </div>

            {copilotError && (
              <div className="banner banner-error" style={{ marginBottom: 14 }}>
                {copilotError}
              </div>
            )}

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                minHeight: 240,
                maxHeight: 420,
                overflowY: 'auto',
                padding: 12,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-hairline)',
                borderRadius: 6,
                marginBottom: 14,
              }}
            >
              {copilotHistory.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Select a prompt on the right or ask any treasury question across balances, pending
                  approvals, FX exposures, and trade finance positions.
                </div>
              ) : (
                copilotHistory.map((m, idx) => (
                  <div
                    key={idx}
                    className={`msg-bubble ${m.role === 'user' ? 'msg-user' : 'msg-model'}`}
                  >
                    <div>
                      {m.text ||
                        (copilotStreaming && idx === copilotHistory.length - 1
                          ? 'Streaming grounded response...'
                          : '')}
                    </div>
                    {m.toolsUsed && m.toolsUsed.length > 0 && (
                      <div
                        style={{
                          marginTop: 8,
                          paddingTop: 6,
                          borderTop: '1px solid var(--border-hairline)',
                          fontSize: 11.5,
                          color: 'var(--text-muted)',
                        }}
                      >
                        Tools queried: {m.toolsUsed.join(' · ')}
                      </div>
                    )}
                    {m.draftProposals && m.draftProposals.length > 0 && (
                      <div
                        style={{
                          marginTop: 8,
                          paddingTop: 8,
                          borderTop: '1px solid var(--border-hairline)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        {m.draftProposals.map((p, pIdx) => (
                          <div
                            key={pIdx}
                            style={{
                              padding: 10,
                              border: '1px solid var(--border-hairline)',
                              borderRadius: 6,
                              background: 'var(--bg-surface)',
                            }}
                          >
                            <div style={{ fontSize: 13, fontWeight: 600 }}>
                              Draft {p.kind}: {p.title}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                              {p.summary}
                            </div>
                            <button
                              type="button"
                              className="btn"
                              style={{ marginTop: 8, minHeight: 30, padding: '4px 12px' }}
                              onClick={() =>
                                onNavigateTab(p.kind === 'SWEEP' ? 'liquidity' : 'payments')
                              }
                            >
                              Open {p.kind === 'SWEEP' ? 'Liquidity & FX' : 'Payments Factory'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCopilotAsk();
              }}
              style={{ display: 'flex', gap: 10 }}
            >
              <input
                type="text"
                style={{
                  flex: 1,
                  padding: '9px 12px',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 6,
                  fontSize: 13.5,
                }}
                placeholder="Ask e.g. Summarize pending approvals over $50k or consolidated USD liquidity..."
                value={copilotPrompt}
                onChange={(e) => setCopilotPrompt(e.target.value)}
                disabled={copilotStreaming}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={copilotStreaming || !copilotPrompt.trim()}
              >
                {copilotStreaming ? 'Streaming...' : 'Ask Copilot'}
              </button>
            </form>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Executive Prompt Starters</h2>
                <p className="surface-sub">Grounded server-side tool execution</p>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                'What is our consolidated USD liquidity across all entitled accounts?',
                'Summarize pending approvals over $50,000 USD and highlight any high-risk alerts.',
                'Review our Trade Finance credit facility utilization and open LC/BG margin holds.',
                'Draft a non-executing treasury sweep proposal to concentrate idle AED/USD balances.',
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  className="btn"
                  style={{
                    justifyContent: 'flex-start',
                    textAlign: 'left',
                    whiteSpace: 'normal',
                    height: 'auto',
                    padding: '10px 12px',
                  }}
                  disabled={copilotStreaming}
                  onClick={() => void handleCopilotAsk(sample)}
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ENGINE 2: Natural-Language Payment & Invoice Parsing */}
      {engineTab === 'parser' && (
        <section className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Natural-Language &amp; Multimodal Invoice Parser</h2>
                <p className="surface-sub">
                  Extract remittance emails or uploaded PDF/PNG invoices via Gemini structured
                  schema before Maker review
                </p>
              </div>
            </div>

            <form onSubmit={handleParseSubmit} className="form-grid">
              <div className="form-field full">
                <label htmlFor="ai-nl-text">Remittance Email / Instruction Text</label>
                <textarea
                  id="ai-nl-text"
                  placeholder="e.g., Pay Infosys Cloud Consulting Pvt 145,000 AED from Dubai Operating to India IBAN IN91ICIC0000192837 for Q4 ERP license invoice #ERP-882."
                  value={nlText}
                  onChange={(e) => setNlText(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <label htmlFor="ai-inv-file">Upload Commercial Invoice (PDF, PNG, JPEG · Max 4 MB)</label>
                <input
                  id="ai-inv-file"
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handleInvoiceUpload}
                />
                {invoiceFileName && (
                  <div className="meta-line" style={{ marginTop: 4 }}>
                    Attached: <strong>{invoiceFileName}</strong> · {invoiceMime}
                  </div>
                )}
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={parsing}>
                  {parsing ? 'Extracting Structured Fields...' : 'Extract Structured Draft'}
                </button>
              </div>
            </form>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Human-in-the-Loop Verification Draft</h2>
                <p className="surface-sub">
                  Verify confidence and warnings prior to generating an Idempotency-Key
                </p>
              </div>
            </div>

            {!parsedDraft ? (
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
                No invoice or remittance instruction parsed yet. Submit text or a file on the left to
                inspect structured output.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="meta-line">
                  <span className={`status-text ${statusClass(parsedDraft.confidence)}`}>
                    Confidence: {parsedDraft.confidence}
                  </span>
                  <span>·</span>
                  <span>Rail: {parsedDraft.type}</span>
                </div>

                <div className="table-wrap">
                  <table className="cib-table">
                    <tbody>
                      <tr>
                        <td>Corridor</td>
                        <td className="num">
                          {parsedDraft.fromCountry} -&gt; {parsedDraft.toCountry}
                        </td>
                      </tr>
                      <tr>
                        <td>Amount &amp; Currency</td>
                        <td className="num">{formatMoney(parsedDraft.amount, parsedDraft.currency)}</td>
                      </tr>
                      <tr>
                        <td>Beneficiary Name</td>
                        <td>{parsedDraft.beneficiaryName}</td>
                      </tr>
                      <tr>
                        <td>Beneficiary IBAN / Acct</td>
                        <td className="tabular-nums">{parsedDraft.beneficiaryIban}</td>
                      </tr>
                      <tr>
                        <td>Purpose / Remittance</td>
                        <td>{parsedDraft.purpose}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {parsedDraft.warnings.length > 0 && (
                  <div className="banner banner-info">
                    <div>
                      <strong>Low-Confidence / Verification Notes:</strong>
                      <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                        {parsedDraft.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onOpenPaymentDraft(parsedDraft)}
                >
                  Open Pre-filled in Payments Factory
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ENGINE 3: AI Fraud, Anomaly & Sanctions Screening */}
      {engineTab === 'risk' && (
        <section className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Pre-Queue Fraud, Anomaly &amp; Sanctions Screener</h2>
                <p className="surface-sub">
                  Calibrates corridor baselines, allowlist match, 24h velocity &amp; sanctions signals
                </p>
              </div>
            </div>

            <form onSubmit={handleRunRiskScreen} className="form-grid">
              <div className="form-field">
                <label htmlFor="ai-rk-acc">Source Account</label>
                <select
                  id="ai-rk-acc"
                  value={screenAccountId}
                  onChange={(e) => setScreenAccountId(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency} · {a.country})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="ai-rk-ctry">Destination Country</label>
                <input
                  id="ai-rk-ctry"
                  maxLength={2}
                  value={screenToCountry}
                  onChange={(e) => setScreenToCountry(e.target.value.toUpperCase())}
                  required
                />
              </div>
              <div className="form-field">
                <label htmlFor="ai-rk-amt">Amount</label>
                <input
                  id="ai-rk-amt"
                  type="number"
                  min={1}
                  step="0.01"
                  value={screenAmount}
                  onChange={(e) => setScreenAmount(e.target.value)}
                  required
                />
              </div>
              <div className="form-field">
                <label htmlFor="ai-rk-ben">Beneficiary Name</label>
                <input
                  id="ai-rk-ben"
                  value={screenBenName}
                  onChange={(e) => setScreenBenName(e.target.value)}
                  required
                />
              </div>
              <div className="form-field full">
                <label htmlFor="ai-rk-iban">Beneficiary IBAN / Account</label>
                <input
                  id="ai-rk-iban"
                  value={screenBenIban}
                  onChange={(e) => setScreenBenIban(e.target.value)}
                  required
                />
              </div>
              <div className="form-field full">
                <label htmlFor="ai-rk-pur">Purpose / Remittance</label>
                <input
                  id="ai-rk-pur"
                  value={screenPurpose}
                  onChange={(e) => setScreenPurpose(e.target.value)}
                  required
                />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={screening}>
                  {screening ? 'Evaluating Baselines...' : 'Run AI Risk & Sanctions Screening'}
                </button>
              </div>
            </form>

            {adHocDossier && (
              <div
                style={{
                  marginTop: 16,
                  paddingTop: 14,
                  borderTop: '1px solid var(--border-hairline)',
                }}
              >
                <div className="meta-line">
                  <span className={`status-text ${statusClass(adHocDossier.riskLevel)}`}>
                    {riskLabel(adHocDossier.riskLevel, adHocDossier.sanctionsStatus)}
                  </span>
                  <span>·</span>
                  <span>Score: {adHocDossier.riskScore}/100</span>
                </div>
                <p style={{ margin: '8px 0 4px', fontSize: 13 }}>{adHocDossier.summaryRationale}</p>
                {adHocDossier.flags.length > 0 && (
                  <ul style={{ margin: '6px 0 0 18px', padding: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {adHocDossier.flags.map((f, idx) => (
                      <li key={idx}>{f}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Persisted Payment Risk Dossiers</h2>
                <p className="surface-sub">
                  Checker review dossiers attached to submitted payment instructions
                </p>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => onNavigateTab('approvals')}
              >
                Open Approval Queue
              </button>
            </div>

            {screenedOrders.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
                No AI-screened payment instructions recorded yet.
              </p>
            ) : (
              <div className="list-rows">
                {screenedOrders.slice(0, 8).map((p) => (
                  <div key={p.id} className="list-row">
                    <div>
                      <div style={{ fontWeight: 600 }}>
                        {p.beneficiaryName} · {formatMoney(p.amount, p.currency)}
                      </div>
                      <div className="meta-line">
                        <span>
                          {p.fromCountry} -&gt; {p.toCountry}
                        </span>
                        <span>·</span>
                        <span>Sanctions: {p.aiRiskDossier!.sanctionsStatus}</span>
                        <span>·</span>
                        <span>{formatDateTime(p.aiRiskDossier!.screenedAt)}</span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                        {p.aiRiskDossier!.summaryRationale}
                      </div>
                    </div>
                    <span className={`status-text ${statusClass(p.aiRiskDossier!.riskLevel)}`}>
                      {riskLabel(p.aiRiskDossier!.riskLevel, p.aiRiskDossier!.sanctionsStatus)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* ENGINE 4: Predictive 30-Day Liquidity & FX Sweeping */}
      {engineTab === 'liquidity' && (
        <section className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Predictive 30-Day Cashflow &amp; FX Sweep Engine</h2>
              <p className="surface-sub">
                Analyzes multi-currency balances, scheduled payables, trade commitments, and
                notional pools to stage actionable sweeps
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={predicting}
              onClick={() => void handlePredictLiquidity()}
            >
              {predicting ? 'Forecasting 30-Day Cashflow...' : 'Run Predictive Liquidity Analysis'}
            </button>
          </div>

          {!forecast ? (
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
              Click &quot;Run Predictive Liquidity Analysis&quot; to identify idle cash across Gulf,
              India, and Asia accounts and generate approval-gated sweep recommendations.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="kpi-grid">
                <div className="kpi-cell">
                  <div className="kpi-label">Net 30-Day Projected Liquidity</div>
                  <div className="kpi-value">{formatCompactUsd(forecast.net30dProjectionUsd)}</div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Idle Operating Cash Identified</div>
                  <div className="kpi-value">{formatCompactUsd(forecast.idleCashIdentifiedUsd)}</div>
                </div>
                <div className="kpi-cell" style={{ gridColumn: 'span 2' }}>
                  <div className="kpi-label">Executive Forecast Assessment</div>
                  <div style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
                    {forecast.forecastSummary}
                  </div>
                </div>
              </div>

              {forecast.proposals.length === 0 ? (
                <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
                  Current account distribution is balanced; no idle sweep transfers recommended.
                </p>
              ) : (
                <div className="list-rows">
                  {forecast.proposals.map((prop, idx) => (
                    <div key={idx} className="list-row">
                      <div style={{ maxWidth: 740 }}>
                        <div style={{ fontWeight: 600 }}>{prop.title}</div>
                        <div className="meta-line">
                          <span className="tabular-nums">
                            {formatMoney(prop.sourceAmount, prop.sourceCurrency)} -&gt;{' '}
                            {prop.targetCurrency}
                          </span>
                          <span>·</span>
                          <span className="tabular-nums">
                            Est. Annual Benefit: {formatMoney(prop.estimatedAnnualBenefitUsd, 'USD')}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                          {prop.rationale}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={stagingSweepIdx === idx}
                        onClick={() => void handleStageSweepProposal(prop, idx)}
                      >
                        {stagingSweepIdx === idx ? 'Staging...' : 'Stage Sweep for Approval'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}
