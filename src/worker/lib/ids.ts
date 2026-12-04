import { randomBytes } from './crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function newId(prefix: string, len = 16): string {
  const bytes = randomBytes(len);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `${prefix}_${s}`;
}

/** Same shape as Aptabase self-hosted keys: A-SH-1234567890. */
export function newAppKey(): string {
  const bytes = randomBytes(10);
  let s = '';
  for (const b of bytes) s += String(b % 10);
  return `A-SH-${s}`;
}
