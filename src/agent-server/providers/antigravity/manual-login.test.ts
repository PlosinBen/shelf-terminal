import { describe, expect, it } from 'vitest';
import { manualLoginUrl } from './manual-login';
import { ANTIGRAVITY_TEST_MANUAL_LOGIN } from './test-fixture';

const { URL } = ANTIGRAVITY_TEST_MANUAL_LOGIN;
const prompt = 'Then paste the authorization code, or the full URL of the page you land on, and press Enter:\r\n';

describe('Antigravity CLI manual login output', () => {
  it('waits for the code prompt and keeps the complete Google authorization URL', () => {
    const link = `Open this link in a browser to log in with Google:\r\n\r\n  \x1b[32m${URL}\x1b[0m\r\n\r\n`;
    expect(manualLoginUrl(link.slice(0, -10))).toBeUndefined();
    expect(manualLoginUrl(link)).toBeUndefined();
    expect(manualLoginUrl(link + prompt)).toBe(URL);
  });

  it('ignores untrusted URLs even if a code prompt follows', () => {
    expect(manualLoginUrl(`${URL.replace('accounts.google.com', 'accounts.google.com.example.com')}\r\n${prompt}`)).toBeUndefined();
  });
});
