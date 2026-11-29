import { useState } from 'react';
import { X } from 'lucide-react';
import { apiErrorMessage } from '../lib/api-error';
import { runAiCopilot } from '../lib/cib-api';
import type { Corporate, CorporateMember } from '../lib/cib-types';

interface CopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  corporate: Corporate;
  actor: CorporateMember;
  aiConfigured: boolean;
}

interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  toolsUsed?: string[];
}

const STARTER_PROMPTS = [
  'Summarize our global liquidity in USD across operating accounts.',
  'Which pending approvals require review and carry elevated AI risk?',
  'Explain our current AED, USD, and INR FX exposure and open trade instruments.',
];

export function CopilotDrawer({
  open,
  onClose,
  corporate,
  actor,
  aiConfigured,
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
    const nextHistory = [...messages, { role: 'user' as const, text: trimmed }];
    setMessages(nextHistory);
    setInput('');
    setSending(true);
    try {
      const res = await runAiCopilot(
        corporate.id,
        actor.id,
        trimmed,
        messages.map((m) => ({ role: m.role, text: m.text })),
      );
      setMessages([
        ...nextHistory,
        { role: 'model', text: res.reply, toolsUsed: res.toolsUsed },
      ]);
    } catch (err) {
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
              {corporate.name} · {actor.name} ({actor.role})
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
              Secrets to activate live Gemini tool-calling responses.
            </div>
          )}

          {error && <div className="banner banner-error">{error}</div>}

          {messages.length === 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                Ask real-time questions grounded via server-side treasury tools (accounts, pending
                approvals, FX rates, and audit ledger):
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
              {msg.text}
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
            {sending ? 'Thinking...' : 'Send'}
          </button>
        </form>
      </div>
    </div>
  );
}
