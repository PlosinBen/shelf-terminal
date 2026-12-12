import { FAKE_RETIRED_MODEL } from '../agent-server/providers/fake/test-env';
import { CONSULTATION_OP } from '../src/shared/agent-consultation';
import { connectToProject, expect, modalDismissed, openAgentTab, sendAgentPrompt, shelfModalPanel, test } from './helpers';

test.use({ homeProjectDirectories: false, capsDelayMs: 3_000 });

test('inspects, completes and dismisses read-only consultations', async ({ shelfApp: { app, page, userDataDir } }, info) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Consultation fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, agentProfiles: [
      { id: 'review', name: 'Review', provider: 'claude', model: 'fake-model', worker: false, consultant: true },
    ] });
  });
  await page.reload();
  const project = page.locator('.sidebar-item', { hasText: 'Consultation fixture' });
  await project.click();
  await project.click({ button: 'right' });
  await page.locator('.context-menu').getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = await shelfModalPanel(page, '.project-edit-panel');
  // Test mode substitutes the fake backend for the product-facing Claude provider.
  const optIn = editor.getByRole('checkbox', { name: 'Allow read-only consultation' });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(editor);

  await connectToProject(page);
  await openAgentTab(page);
  const workspace = page.locator('.agent-workspace:visible');
  const owner = workspace.locator('.agent-view');
  const bar = owner.getByRole('region', { name: 'Consultations' });
  const inspect = workspace.getByRole('complementary', { name: 'Consultation transcript' });
  const rows = bar.getByRole('listitem');
  const sendConsultation = (args: Record<string, string>) =>
    sendAgentPrompt(page, `apptool:${CONSULTATION_OP.CONSULT}:${JSON.stringify(args)}`);

  await expect(bar).toHaveCount(0);
  await sendConsultation({ profile: ' Review ', prompt: 'fake_consultation_no_submit' });
  const row = rows.first();
  await expect(row.getByRole('img', { name: 'idle' })).toBeVisible();
  const view = row.getByRole('button', { name: 'View' });
  await view.click();
  await expect(view).toHaveAttribute('aria-pressed', 'true');
  const close = inspect.getByRole('button', { name: 'Close consultation transcript' });
  const header = inspect.locator('.agent-consultation-header');
  const provider = header.locator('.agent-consultation-provider');
  const windowHandle = await app.browserWindow(page);
  const [originalWidth, originalHeight] = await windowHandle.evaluate(win => win.getContentSize());
  const narrowWidth = await windowHandle.evaluate(win => {
    win.setContentSize(720, win.getContentSize()[1]);
    return win.getContentSize()[0];
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(narrowWidth);

  await expect(close).toBeVisible();
  const closeBounds = (await close.boundingBox())!;
  const providerBounds = (await provider.boundingBox())!;
  const headerBounds = (await header.boundingBox())!;
  const rightPadding = await header.evaluate(element => parseFloat(getComputedStyle(element).paddingRight));
  expect.soft(Math.abs(closeBounds.y - providerBounds.y), 'close button aligns with the provider title').toBeLessThanOrEqual(1);
  expect(Math.abs(headerBounds.x + headerBounds.width - closeBounds.x - closeBounds.width - rightPadding))
    .toBeLessThanOrEqual(1);
  await expect(inspect.getByText('Read-only consultant', { exact: true })).toBeVisible();
  await workspace.screenshot({ path: info.outputPath('consultation-inspect-narrow.png'), animations: 'disabled' });
  await windowHandle.evaluate((win, [width, height]) => win.setContentSize(width, height), [originalWidth, originalHeight]);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(originalWidth);
  await expect(inspect.locator('.agent-msg-reply')).toHaveText('Fake read-only consultation');
  await expect(inspect.getByRole('textbox')).toHaveCount(0);
  await close.click();
  await expect(inspect).toHaveCount(0);
  await expect(row).toBeVisible();
  await view.click();
  await expect(inspect.locator('.agent-msg-reply')).toHaveText('Fake read-only consultation');
  const receipts = owner.locator('.agent-msg-reply', { hasText: `apptool ${CONSULTATION_OP.CONSULT}` });
  const id = (await receipts.first().innerText()).match(/"consultationId":"([^"]+)"/)?.[1];
  expect(id).toBeTruthy();

  const followUp = 'Review the workspace and submit your conclusion (fake_consultation_code_block)';
  await sendConsultation({ consultationId: id!, prompt: followUp });
  await expect(inspect.getByText(followUp, { exact: true })).toBeVisible();
  await expect(inspect.locator('.agent-msg-reply')).toHaveCount(1);
  await expect(row.getByRole('img', { name: 'completed' })).toBeVisible();
  await expect(bar.getByRole('status')).toHaveCount(0);
  await workspace.screenshot({ path: info.outputPath('consultation-inspect.png'), animations: 'disabled' });

  const consultCards = owner.locator('.agent-msg-fold').filter({ has: page.getByText('Consult (Claude)', { exact: true }) });
  const resultCard = consultCards.first();
  await expect(resultCard.locator('.fold-subtitle')).toHaveText(/^fake-model · \d+\.\ds — Fake consultation conclusion/);
  const toggle = resultCard.getByRole('button');
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(resultCard).toContainText('Fake consultation conclusion');
  await expect(resultCard.locator('pre')).toHaveText('Read-only evidence');
  await expect(toggle).toHaveCount(1);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Dismiss consultation' }).click();
  await expect(bar).toHaveCount(0);
  await expect(inspect).toHaveCount(0);
  await expect(resultCard).toContainText('Fake consultation conclusion');
  await workspace.screenshot({ path: info.outputPath('consultation-fold.png'), animations: 'disabled' });

  await sendConsultation({ provider: 'claude', model: FAKE_RETIRED_MODEL, prompt: 'Verify startup errors' });
  await expect(row.getByRole('img', { name: 'failed' })).toBeVisible();
  await expect(row).toContainText('Saved model is unavailable');
  await expect(row.getByRole('button', { name: 'View' })).toHaveCount(0);
  const errorCard = consultCards.last();
  await expect(consultCards).toHaveCount(2);
  await expect(errorCard.getByRole('button')).toHaveCount(1);
  await expect(errorCard.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
  await expect(errorCard).toContainText('Saved model is unavailable');
  await expect(errorCard.getByRole('button')).toHaveCount(1);

  await sendConsultation({ provider: 'claude', model: 'fake-model', prompt: 'Cancel during startup' });
  await expect(rows).toHaveCount(2);
  const starting = rows.last();
  await expect(starting.getByRole('img', { name: 'starting' })).toBeVisible();
  await starting.getByRole('button', { name: 'End consultation', exact: true }).click();
  const confirm = starting.getByRole('button', { name: 'Confirm end consultation' });
  await expect(confirm).toHaveText('End?');
  await expect(rows).toHaveCount(2);
  await confirm.click();
  await expect(rows).toHaveCount(1);

  await row.getByRole('button', { name: 'Dismiss consultation' }).click();
  await expect(bar).toHaveCount(0);
  await expect(errorCard).toContainText('Saved model is unavailable');

  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('shelf-agent-history');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<{ ownerFold: boolean; consultantReply: boolean }>((resolve, reject) => {
        const request = db.transaction('messages').objectStore('messages').getAll();
        request.onsuccess = () => resolve({
          ownerFold: request.result.some(message => message.type === 'fold_markdown'
            && message.label === 'Consult (Claude)' && message.body?.content.includes('Fake consultation conclusion')),
          consultantReply: request.result.some(message => message.type === 'reply'
            && message.content === 'Fake read-only consultation'),
        });
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  })).toEqual({ ownerFold: true, consultantReply: false });
});
