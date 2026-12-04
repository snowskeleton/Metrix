import { describe, expect, it } from 'vitest';
import { formatLocale } from '../../src/worker/lib/locale';
import { parseBrowser, parseOperatingSystem } from '../../src/worker/lib/ua';
import { sanitizePii } from '../../src/worker/lib/pii';
import { hashPassword, hashVisitor, verifyPassword } from '../../src/worker/lib/crypto';
import { newAppKey } from '../../src/worker/lib/ids';

describe('locale', () => {
  it.each([
    ['en_US', 'en-us'], ['en', 'en'], ['C', ''], ['', ''], ['en-001', 'en'], ['zh-Hans-CN', 'zh-hans-cn'], ['english', null], ['e', null],
  ])('%s -> %s', (input, expected) => expect(formatLocale(input)).toBe(expected));
});

describe('user agent parsing', () => {
  const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const edge = chrome + ' Edg/120.0.2210.91';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1';
  it('detects OS', () => {
    expect(parseOperatingSystem(safari)[0]).toBe('macOS');
    expect(parseOperatingSystem(chrome)[0]).toBe('Windows');
    expect(parseOperatingSystem(iphone)[0]).toBe('iOS'); // must not fall through to "mac os x"
    expect(parseOperatingSystem('curl/8')[0]).toBe('');
  });
  it('detects browser', () => {
    expect(parseBrowser(safari)).toEqual(['Safari', '17.0']);
    expect(parseBrowser(chrome)).toEqual(['Chrome', '120.0.0.0']);
    expect(parseBrowser(edge)[0]).toBe('Edge');
    expect(parseBrowser('Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0')[0]).toBe('Firefox');
  });
});

describe('PII sanitizer', () => {
  it('redacts the usual suspects', () => {
    const out = sanitizePii('mail bob@example.com ip 192.168.0.1 card 4111 1111 1111 1111 ssn 123-45-6789 token=abcdefghijklmnopqrstuvwxyz123456 call 555-123-4567');
    expect(out).toContain('[EMAIL_REDACTED]');
    expect(out).toContain('[IP_REDACTED]');
    expect(out).toContain('[CARD_REDACTED]');
    expect(out).toContain('[SSN_REDACTED]');
    expect(out).toContain('token=[KEY_REDACTED]');
    expect(out).toContain('[PHONE_REDACTED]');
    expect(out).not.toMatch(/bob@|192\.168|4111|abcdefghijklmnop/);
  });
  it('leaves code alone', () => {
    expect(sanitizePii('std::vector<int> at Foo.cs:42 version 1.2.3')).toBe('std::vector<int> at Foo.cs:42 version 1.2.3');
  });
});

describe('crypto', () => {
  it('verifies passwords', async () => {
    const h = await hashPassword('hunter2hunter2');
    expect(await verifyPassword('hunter2hunter2', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
  it('visitor hash is stable per salt and differs across salts', async () => {
    const a = await hashVisitor('salt1', '1.2.3.4', 'ua');
    expect(a).toBe(await hashVisitor('salt1', '1.2.3.4', 'ua'));
    expect(a).not.toBe(await hashVisitor('salt2', '1.2.3.4', 'ua'));
    expect(a).toHaveLength(32);
  });
  it('app keys look like Aptabase self-hosted keys', () => {
    expect(newAppKey()).toMatch(/^A-SH-\d{10}$/);
  });
});
