const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IPV4 = /(?<!\d\.)\b(?:(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\b(?!\.\d)/g;
const IPV6 =
  /(?<![0-9A-Za-z:])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|::(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{1,4}|::1)(?![0-9A-Za-z:])/g;
const CARD = /\b(?:(?:\d{4}[-\s]?){3}\d{4}|3[47]\d{2}[-\s]?\d{6}[-\s]?\d{5})\b/g;
const PHONE = /(?<![0-9a-fA-F-])(?:\+?1[-.\s])?\(?([0-9]{3})\)?[-.\s]([0-9]{3})[-.\s]([0-9]{4})(?![0-9a-fA-F])/g;
const API_KEY = /\b(?:api[_-]?key|token|bearer|secret|password|auth)[=:\s]+(['"]?)([A-Za-z0-9_-]{20,})(['"]?)/gi;
const JWT = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const UUID_CTX =
  /((?:user[_-]?id|session[_-]?id|client[_-]?id|device[_-]?id)[=:\s]+)['"]?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}['"]?/gi;

/** Redacts personal data from error messages and stack traces before they are stored. */
export function sanitizePii(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(EMAIL, '[EMAIL_REDACTED]')
    .replace(IPV4, '[IP_REDACTED]')
    .replace(IPV6, '[IP_REDACTED]')
    .replace(CARD, '[CARD_REDACTED]')
    .replace(PHONE, '[PHONE_REDACTED]')
    .replace(SSN, '[SSN_REDACTED]')
    .replace(JWT, '[JWT_REDACTED]')
    .replace(API_KEY, (m, _q1, val: string, q3: string) => m.slice(0, m.length - val.length - q3.length) + '[KEY_REDACTED]' + q3)
    .replace(UUID_CTX, '$1[UUID_REDACTED]');
}
