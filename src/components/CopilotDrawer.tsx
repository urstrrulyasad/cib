import { useState } from 'react';
import { X } from 'lucide-react';
import { apiErrorMessage } from '../lib/api-error';
import { streamAiCopilot } from '../lib/cib-api';
import type { CopilotDraftProposal, Corporate, CorporateMember } from '../lib/cib-types';

interface CopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  corporate: Corporate;
  actor: CorporateMember;
  aiConfigured: boolean;
  onReviewProposal?: (proposal: CopilotDraftProposal) => void;
}

interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  toolsUsed?: string[];
  draftProposals?: CopilotDraftProposal[];
}

const STARTER_PROMPTS = [
  'What is our consolidated USD liquidity across entitled accounts?',
  'Summarize pending maker-checker approvals over $50k and any AI risk flags.',
  'Review our active trade credit facility, LC/BG positions, and FX exposure.',
  'Draft a non-executing treasury sweep proposal to concentrate idle AED/USD balances.',
];

export function CopilotDrawer({
  open,
  onClose,
  corporate,
  actor,
  aiConfigured,
  onReviewProposal,
}: CopilotDrawerProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setError(null);
    const historySnapshot = messages.map((m) => ({ role: m.role, text: m.text }));
    const nextWithUser: ChatMessage[] = [
      ...messages,
      { role: 'user', text: trimmed },
      { role: 'model', text: '', toolsUsed: [], draftProposals: [] },
    ];
    setMessages(nextWithUser);
    setInput('');
    setSending(true);

    try {
      await streamAiCopilot(corporate.id, actor.id, trimmed, historySnapshot, {
        onMeta: (meta) => {
          setMessages((prev) => {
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
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === 'model') {
              copy[copy.length - 1] = {
                ...last,
                text: last.text + delta,
              };
            }
            return copy;
          });
        },
      });
    } catch (err) {
      setMessages((prev) => {
        const copy = [...prev];
        if (copy.length > 0 && copy[copy.length - 1]?.role === 'model' && !copy[copy.length - 1].text) {
          copy.pop();
        }
        return copy;
      });
      setError(apiErrorMessage(err, 'Treasury Copilot request failed.'));
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Conversational Treasury Copilot"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel">
        <div className="drawer-header">
          <div>
            <h2 className="surface-title">Treasury &amp; Cashflow Copilot</h2>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {corporate.name} · {actor.name} ({actor.role}) · SSE Stream
            </div>
          </div>
          <button
            type="button"
            className="btn"
            style={{ padding: '6px 10px', minHeight: 32 }}
            onClick={onClose}
            aria-label="Close Copilot"
          >
            <X size={16} />
          </button>
        </div>

        <div className="drawer-messages">
          {!aiConfigured && (
            <div className="banner banner-error">
              GEMINI_API_KEY is not configured in the server environment. Add it in Settings &gt;
              Secrets to activate live Gemini streaming tool-calling responses.
            </div>
          )}

          {error && <div className="banner banner-error">{error}</div>}

          {messages.length === 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                Ask real-time questions grounded via server-side treasury tools (entitled accounts,
                pending approvals, FX rates, liquidity structures, and trade positions):
              </p>
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="btn"
                  style={{
                    justifyContent: 'flex-start',
                    textAlign: 'left',
                    whiteSpace: 'normal',
                    height: 'auto',
                    padding: '10px 12px',
                  }}
                  onClick={() => void sendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          {messages.map((msg, idx) => (
            <div
              key={idx}
              className={`msg-bubble ${msg.role === 'user' ? 'msg-user' : 'msg-model'}`}
            >
              {msg.text || (sending && idx === messages.length - 1 ? 'Streaming grounded response...' : '')}
              {msg.toolsUsed && msg.toolsUsed.length > 0 && (
                <div
                  style={{
                    marginTop: 8,
                    paddingTop: 6,
                    borderTop: '1px solid var(--border-hairline)',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                  }}
                >
                  Tools queried: {msg.toolsUsed.join(', ')}
                </div>
              )}
              {msg.draftProposals && msg.draftProposals.length > 0 && (
                <div
                  style={{
                    marginTop: 10,
                    paddingTop: 8,
                    borderTop: '1px solid var(--border-hairline)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  {msg.draftProposals.map((prop, pIdx) => (
                    <div
                      key={pIdx}
                      style={{
                        padding: 8,
                        border: '1px solid var(--border-hairline)',
                        borderRadius: 6,
                        background: 'var(--bg-canvas)',
                      }}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        Draft {prop.kind}: {prop.title}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {prop.summary}
                      </div>
                      {onReviewProposal && (
                        <button
                          type="button"
                          className="btn"
                          style={{ marginTop: 6, minHeight: 28, padding: '4px 10px', fontSize: 12 }}
                          onClick={() => {
                            onReviewProposal(prop);
                            onClose();
                          }}
                        >
                          Open Draft for Review
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <form
          className="drawer-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input);
          }}
        >
          <input
            type="text"
            placeholder="Ask about balances, FX sweeps, or approvals..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={sending}
          />
          <button type="submit" className="btn btn-primary" disabled={sending || !input.trim()}>
            {sending ? 'Streaming...' : 'Send'}
          </button>
        </form>
      </div>
    </div>
  );
}
