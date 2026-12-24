import { DomainHttpError } from './approval-engine.ts';

export type JsonSchema = Record<string, unknown>;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_PROMPT_CHARS = 12000;
let activeRequests = 0;

/** Local-only pretrained model inference. No cloud fallback, tools, URL or credentials from callers. */
export function aiModelConfigured(): boolean {
  return process.env.CIB_AI_PROVIDER === 'ollama';
}

export function assertAiProvider(): { origin: string; model: string } {
  if (!aiModelConfigured()) throw new DomainHttpError(503, 'Local AI is not configured. Set CIB_AI_PROVIDER=ollama and install the configured model.');
  let url: URL;
  try { url = new URL(process.env.CIB_OLLAMA_URL || 'http://127.0.0.1:11434'); }
  catch { throw new DomainHttpError(503, 'Invalid local model configuration'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new DomainHttpError(503, 'Model endpoint must be a loopback HTTP origin');
  }
  const model = process.env.CIB_OLLAMA_MODEL || 'qwen3:8b';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,100}$/.test(model) || model.endsWith('-cloud') || model.includes('cloud:')) {
    throw new DomainHttpError(503, 'Configure a locally installed model, not a cloud model');
  }
  return { origin: url.origin, model };
}

export async function inferJson(system: string, input: string, schema: JsonSchema): Promise<unknown> {
  const { origin, model } = assertAiProvider();
  if (input.length > MAX_PROMPT_CHARS) throw new DomainHttpError(400, 'Instruction is too long');
  if (activeRequests >= 2) throw new DomainHttpError(429, 'Local AI is busy. Try again later.');
  activeRequests++;
  try {
    const response = await fetch(origin + '/api/chat', {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(18000),
      body: JSON.stringify({
        model, stream: false, think: false, format: schema,
        options: { temperature: 0, num_predict: 600, num_ctx: 8192 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: input }],
      }),
    });
    if (!response.ok || !response.body) throw new Error('model unavailable');
    const reader = response.body.getReader();
    let size = 0;
    const decoder = new TextDecoder();
    let contents = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new Error('model output too large');
        contents += decoder.decode(value, { stream: true });
      }
      contents += decoder.decode();
    } finally { await reader.cancel().catch(() => {}); }
    const raw = JSON.parse(contents) as { message?: { content?: unknown; tool_calls?: unknown } };
    if (typeof raw.message?.content !== 'string' || raw.message.tool_calls) throw new Error('invalid model response');
    return JSON.parse(raw.message.content);
  } catch {
    // Intentionally do not expose provider errors, prompts, or model output.
    throw new DomainHttpError(503, 'Local model unavailable or returned an invalid response. No banking action was taken.');
  } finally { activeRequests--; }
}
