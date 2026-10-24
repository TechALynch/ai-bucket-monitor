/**
 * Removes anything shaped like a credential from text that came from a provider's CLI before it
 * is stored, shown or logged: bearer tokens, JWTs, API keys, long opaque strings and e-mail
 * addresses. Logs end up pasted into public bug reports, so every adapter's error goes through it.
 */
export function scrubSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [removed]')
    .replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, '[token removed]')
    .replace(/\bxai-[A-Za-z0-9_-]{8,}/g, '[key removed]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '[key removed]')
    .replace(/\bAIza[A-Za-z0-9_-]{30,}/g, '[key removed]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[removed]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
}
