/** Local failure, before any payment command is sent. Never substitute a timestamp or Math.random. */
export class RequestIdentityUnavailableError extends Error {
  constructor() {
    super('Secure request identity is unavailable');
    this.name = 'RequestIdentityUnavailableError';
  }
}

/** UUID v4 using browser cryptographic randomness, including older randomUUID implementations. */
export function createRequestIdentity(): string | undefined {
  try {
    const crypto = globalThis.crypto;
    if (!crypto) return undefined;
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } catch {
    return undefined;
  }
}
