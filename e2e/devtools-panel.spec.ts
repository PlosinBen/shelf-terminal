import { expect, test } from './helpers';

test.use({ homeProjectDirectories: false });

test.beforeEach(async ({ shelfApp: { page } }) => {
  await page.getByRole('button', { name: 'Dev Tools', exact: true }).click();
});

function section(page: import('@playwright/test').Page, name: string) {
  return page.getByRole('complementary', { name: 'Dev Tools' })
    .locator('.devtools-section')
    .filter({ has: page.getByRole('button', { name: new RegExp(name) }) });
}

test('distinguishes an empty result from a tool that has not run', async ({ shelfApp: { page } }) => {
  const base64 = section(page, 'Base64');
  const output = base64.locator('.devtools-output');
  await expect(output).toHaveCount(0);
  await base64.getByRole('button', { name: 'Encode' }).click();
  await expect(base64.getByText('Result is empty')).toBeVisible();
  await expect(output).toHaveCount(0);
  await base64.getByPlaceholder('Input...').fill('Shelf');
  await base64.getByRole('button', { name: 'Encode' }).click();
  await expect(output).toHaveValue('U2hlbGY=');
  await expect(base64.getByText('Result is empty')).toHaveCount(0);
});

test('reports hash rejection, retains the successful result and allows retry', async ({ shelfApp: { page } }) => {
  const hash = section(page, 'Hash');
  await hash.getByRole('button', { name: /Hash/ }).click();
  const input = hash.getByPlaceholder('Input...');
  const output = hash.locator('.devtools-output');
  const run = hash.getByRole('button', { name: 'SHA-256' });
  await run.click();
  await expect(output).toHaveValue('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  const previous = await output.inputValue();
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (...args) => {
      crypto.subtle.digest = digest;
      return Promise.reject(new Error('Fixture digest failure'));
    };
  });
  await input.fill('abc');
  await run.click();
  await expect(hash.getByRole('alert')).toHaveText('Could not compute hash');
  await expect(output).toHaveValue(previous);
  await expect(input).toHaveValue('abc');
  await run.click();
  await expect(output).toHaveValue('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  await expect(hash.getByRole('alert')).toHaveCount(0);
});

test('only confirms clipboard success after the write resolves and allows retry', async ({ shelfApp: { page } }) => {
  await page.evaluate(() => {
    let attempts = 0;
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (value: string) => {
          attempts++;
          document.body.dataset.devtoolsClipboard = value;
          return attempts === 1
            ? new Promise<void>((_resolve, reject) => {
                document.addEventListener('reject-clipboard', () => reject(new Error('Fixture clipboard failure')), { once: true });
              })
            : Promise.resolve();
        },
      },
    });
  });
  const base64 = section(page, 'Base64');
  await base64.getByPlaceholder('Input...').fill('Shelf');
  await base64.getByRole('button', { name: 'Encode' }).click();
  const copy = base64.getByTitle('Copy');
  await copy.click();
  await expect(page.locator('body')).toHaveAttribute('data-devtools-clipboard', 'U2hlbGY=');
  await expect(copy.locator('svg')).toBeVisible();
  await expect(copy).not.toHaveAccessibleDescription('Copied');
  await page.evaluate(() => document.dispatchEvent(new Event('reject-clipboard')));
  await expect(base64.getByRole('alert')).toHaveText('Could not copy result');
  await expect(base64.locator('.devtools-output')).toHaveValue('U2hlbGY=');
  await copy.click();
  await expect(copy).toHaveAccessibleDescription('Copied');
  await expect(base64.getByRole('alert')).toHaveCount(0);
});

test('preserves successful output alongside existing invalid-input messages', async ({ shelfApp: { page } }) => {
  for (const [name, valid, invalid, action, failure] of [
    ['Base64', 'U2hlbGY=', '!', 'Decode', 'Invalid Base64'],
    ['JSON', '{}', '{', 'Format', 'Invalid JSON'],
    ['URL Encode', 'a%20b', '%', 'Decode', 'Invalid URL encoding'],
    ['Timestamp', '2025-01-01', 'bad date', 'Convert', 'Invalid date or timestamp'],
  ]) {
    await test.step(name, async () => {
      const tool = section(page, name);
      if (name !== 'Base64') await tool.getByRole('button', { name: new RegExp(name) }).click();
      const input = tool.getByPlaceholder(/Input|Unix timestamp/);
      const run = tool.getByRole('button', { name: action, exact: true });
      const output = tool.locator('.devtools-output');
      await input.fill(valid);
      await run.click();
      await expect(output).toBeVisible();
      const previous = await output.inputValue();
      await input.fill(invalid);
      await run.click();
      await expect(output).toHaveValue(previous);
      await expect(tool.getByRole('alert')).toHaveText(failure);
    });
  }
});

test('reports a URL encode exception and allows retry', async ({ shelfApp: { page } }) => {
  const url = section(page, 'URL Encode');
  await url.getByRole('button', { name: /URL Encode/ }).click();
  const input = url.getByPlaceholder('Input...');
  const encode = url.getByRole('button', { name: 'Encode', exact: true });
  const output = url.locator('.devtools-output');
  await input.fill('a b');
  await encode.click();
  await expect(output).toHaveValue('a%20b');
  await input.evaluate((element: HTMLTextAreaElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setValue.call(element, String.fromCharCode(0xd800));
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await encode.click();
  await expect(url.getByRole('alert')).toHaveText('Could not encode URL');
  await expect(output).toHaveValue('a%20b');
  await input.fill('a+b');
  await encode.click();
  await expect(output).toHaveValue('a%2Bb');
  await expect(url.getByRole('alert')).toHaveCount(0);
});

test('reports a UUID exception and allows retry', async ({ shelfApp: { page } }) => {
  const uuid = section(page, 'UUID');
  await uuid.getByRole('button', { name: /UUID/ }).click();
  await page.evaluate(() => {
    const randomUUID = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => {
      crypto.randomUUID = randomUUID;
      throw new Error('Fixture UUID failure');
    };
  });
  const generate = uuid.getByRole('button', { name: 'Generate' });
  await generate.click();
  await expect(uuid.getByRole('alert')).toHaveText('Could not generate UUID');
  await generate.click();
  await expect(uuid.locator('.devtools-output')).toHaveValue(/^[0-9a-f-]{36}$/);
  await expect(uuid.getByRole('alert')).toHaveCount(0);
});
