import { readAgentHistory } from './agent-history-fixtures';
import { FAKE_RETIRED_MODEL } from '../src/agent-server/providers/fake/test-env';
import { CONSULTATION_OP } from '../src/shared/agent-consultation';
import { PROJECT_MUTATION } from '../src/shared/project-mutations';
import { connectToProject, expect, modalDismissed, openAgentTab, sendAgentPrompt, shelfModalPanel, test } from './helpers';
import fs from 'node:fs/promises';
import path from 'node:path';
import { launchElectron } from './launch-electron';
import type { Page } from '@playwright/test';

test.use({ homeProjectDirectories: false, capsDelayMs: 3_000, isolatedLocalHome: true });

async function enableConsultations(page: Page, projectName: string) {
  const project = page.locator('.sidebar-item', { hasText: projectName });
  await project.click();
  await project.click({ button: 'right' });
  await page.locator('.context-menu').getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = await shelfModalPanel(page, '.project-edit-panel');
  const optIn = editor.getByRole('checkbox', { name: 'Allow read-only consultation' });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(editor);
}

test('shows a waiting Consult while the owner drains current and queued input', async ({ shelfApp: { page, userDataDir } }, info) => {
  const project = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Deferred consultation fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await enableConsultations(page, project.name);
  await connectToProject(page);
  await openAgentTab(page);

  const owner = page.locator('.agent-view:visible');
  const cards = owner.locator('.agent-msg-fold').filter({ has: page.getByText('Consult (Claude)', { exact: true }) });
  const replies = owner.locator('.agent-msg-reply');
  const start = `apptool:${CONSULTATION_OP.CONSULT}:${JSON.stringify({ provider: 'claude', prompt: 'Submit a finding' })}`;
  await sendAgentPrompt(page, `${start}|text:Owner first started|delay:6500|text:Owner first finished`);
  await expect(replies.getByText('Owner first started', { exact: true })).toBeVisible();
  await sendAgentPrompt(page, 'text:Owner second finished');
  const waiting = owner.getByRole('region', { name: 'Consultations' }).getByText('Waiting for current turn', { exact: false });
  await expect(waiting).toBeVisible();
  await expect(cards).toHaveCount(0);
  await owner.screenshot({ path: info.outputPath('consultation-waiting.png'), animations: 'disabled' });
  await expect(cards).toHaveCount(1);
  await expect(waiting).toHaveCount(0);
  const messages = owner.locator('.agent-msg-reply, .agent-msg-fold');
  const afterQueuedInput = messages.filter({ hasText: /Owner second finished|Fake consultation conclusion/ });
  await expect(afterQueuedInput.nth(0)).toHaveText('Owner second finished');
  await expect(afterQueuedInput.nth(1)).toHaveClass(/agent-msg-fold/);
});

test('preserves Agent history follow intent when the consultation transcript resizes it', async ({ shelfApp: { page, userDataDir } }, info) => {
  const project = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Consultation scroll fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await enableConsultations(page, project.name);
  await connectToProject(page);
  await openAgentTab(page);

  const workspace = page.locator('.agent-workspace:visible');
  const history = workspace.getByRole('region', { name: 'Agent messages' });
  const view = workspace.getByRole('region', { name: 'Consultations' }).getByRole('button', { name: 'View', exact: true });
  const inspect = workspace.getByRole('complementary', { name: 'Consultation transcript' });
  const close = inspect.getByRole('button', { name: 'Close consultation transcript' });
  const jump = history.getByRole('button', { name: 'Jump to latest' });
  const metrics = () => history.evaluate(el => ({
    height: el.scrollHeight,
    width: el.clientWidth,
    bottomGap: el.scrollHeight - el.clientHeight - el.scrollTop,
  }));

  const start = `apptool:${CONSULTATION_OP.CONSULT}:${JSON.stringify({ provider: 'claude', prompt: 'fake_consultation_no_submit' })}`;
  const reply = `${'Words in this reply wrap as the conversation pane becomes narrower. '.repeat(95)}End of long reply.`;
  await sendAgentPrompt(page, start);
  await expect(view).toBeVisible();
  await sendAgentPrompt(page, `text:${reply}`);
  await expect(history.locator('.agent-msg-reply')).toContainText([/End of long reply/]);
  await expect(workspace.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect.poll(async () => (await metrics()).bottomGap).toBeLessThan(1);
  const wide = await metrics();

  // Sample the first resized frame before later Agent updates can repin the list.
  await history.evaluate(el => {
    const width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      el.dataset.resizeBottomGap = String(el.scrollHeight - el.clientHeight - el.scrollTop);
      observer.disconnect();
    });
    observer.observe(el);
  });
  await view.click();
  await expect(inspect).toBeVisible();
  const narrow = await metrics();
  expect(narrow.width).toBeLessThan(wide.width);
  expect(narrow.height).toBeGreaterThan(wide.height);
  await expect(history).toHaveAttribute('data-resize-bottom-gap', /^0(?:\.\d+)?$/);
  await expect(jump).toHaveCount(0);
  await workspace.screenshot({ path: info.outputPath('consultation-history-pinned.png') });

  await close.click();
  await expect(inspect).toHaveCount(0);
  await expect.poll(async () => (await metrics()).bottomGap).toBeLessThan(1);
  await expect(jump).toHaveCount(0);

  await history.focus();
  await page.keyboard.press('Home');
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBe(0);
  await expect(jump).toBeVisible();
  await view.click();
  await expect(inspect).toBeVisible();
  await expect(jump).toBeVisible();
  expect((await metrics()).bottomGap).toBeGreaterThan(100);
  expect(await history.evaluate(el => el.scrollTop)).toBe(0);
});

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
  // Test mode substitutes the fake backend for the product-facing Claude provider.
  await enableConsultations(page, 'Consultation fixture');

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

  await expect.poll(async () => {
    const rows = await readAgentHistory(app);
    return {
      ownerFold: rows.some(message => message.type === 'fold_markdown'
        && message.label === 'Consult (Claude)' && message.body?.content.includes('Fake consultation conclusion')),
      consultantReply: rows.some(message => message.type === 'reply'
        && message.content === 'Fake read-only consultation'),
    };
  }).toEqual({ ownerFold: true, consultantReply: false });
});

test('restores a sleeping consultation after restart and resumes its provider session from MCP', async ({ shelfApp }, info) => {
  test.setTimeout(90_000);
  const { app, page, userDataDir } = shelfApp;
  const project = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Sleeping consultation fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await enableConsultations(page, project.name);
  await connectToProject(page);
  await openAgentTab(page);

  const sendConsult = (target: typeof page, args: Record<string, string>) =>
    sendAgentPrompt(target, `apptool:${CONSULTATION_OP.CONSULT}:${JSON.stringify(args)}`);
  const initialPrompt = 'Original consultation prompt (fake_consultation_no_submit)';
  await sendConsult(page, { provider: 'claude', model: 'fake-model', prompt: initialPrompt });
  await sendConsult(page, { provider: 'claude', model: 'fake-model-pro', prompt: 'missing-conversation-on-wake fake_consultation_no_submit' });
  await expect(page.getByRole('region', { name: 'Consultations' }).getByRole('img', { name: 'idle' })).toHaveCount(2);
  const receipts = await page.locator('.agent-msg-reply', { hasText: `apptool ${CONSULTATION_OP.CONSULT}` }).allTextContents();
  const [id, missingId] = receipts.map(receipt => receipt.match(/"consultationId":"([^"]+)"/)?.[1]);
  expect(id && missingId).toBeTruthy();
  const savedRecord = path.join(userDataDir, 'projects', project.id, 'consultations', `${id}.json`);
  const targetContext = (id: string | undefined) => path.join(userDataDir, 'home', '.shelf', 'agent-context', `${id}.json`);
  const { ownerTabId: originalTabId, ownerAgentViewId } = JSON.parse(await fs.readFile(savedRecord, 'utf8')).snapshot;
  await expect(fs.stat(targetContext(id))).resolves.toBeDefined();
  await page.getByRole('button', { name: 'Close Claude', exact: true }).click();
  await expect(page.locator('.agent-workspace')).toHaveCount(0);
  // Closing the Agent hands focus to the Terminal on the next frame.
  await expect(page.getByRole('textbox', { name: 'Terminal input' })).toBeFocused();
  await page.locator('.tab-add').press('Enter');
  const addMenu = page.getByRole('group', { name: 'New tab types' });
  const reopen = addMenu.getByRole('button', { name: 'Reopen Claude', exact: true });
  await expect(reopen).toBeVisible();
  await addMenu.getByRole('button', { name: 'Web', exact: true }).focus();
  await page.keyboard.press('ArrowUp');
  await expect(reopen).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(addMenu.getByRole('button', { name: 'Web', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Consultations' }).getByRole('img', { name: 'Sleeping' })).toHaveCount(2);
  await app.close();

  const restart = () => launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, HOME: path.join(userDataDir, 'home'), TMPDIR: path.join(userDataDir, 'tmp'),
      NODE_ENV: 'test', SHELF_TEST_MODE: '1' },
  });
  const reopened = await restart();
  try {
    const restored = await reopened.firstWindow();
    await restored.locator('.sidebar-item', { hasText: project.name }).click();
    await connectToProject(restored);
    await restored.locator('.tab-add').click({ button: 'right' });
    await restored.getByRole('button', { name: 'Reopen Claude', exact: true }).click();
    const workspace = restored.locator('.agent-workspace:visible');
    const rows = workspace.getByRole('region', { name: 'Consultations' }).getByRole('listitem');
    const row = rows.filter({ has: restored.getByText('Claude · fake-model', { exact: true }) });
    await expect(rows.getByRole('img', { name: 'Sleeping' })).toHaveCount(2);
    await expect(row.getByRole('img', { name: 'Sleeping' })).toBeVisible();
    await expect.poll(async () => JSON.parse(await fs.readFile(savedRecord, 'utf8')).snapshot.ownerTabId).not.toBe(originalTabId);
    await expect(row).toHaveClass(/agent-consultation-sleeping/);
    await row.getByRole('button', { name: 'View', exact: true }).click();
    const inspect = workspace.getByRole('complementary', { name: 'Consultation transcript' });
    await expect(inspect.locator('.agent-consultation-header').getByRole('status')).toHaveAttribute('data-tone', 'neutral');
    await expect(inspect.getByText(initialPrompt, { exact: true })).toBeVisible();
    await expect(inspect.locator('.agent-msg-reply')).toHaveText('Fake read-only consultation');
    await expect(inspect.locator('footer')).toHaveText('Read-only consultation');
    await workspace.screenshot({ path: info.outputPath('consultation-hibernated.png'), animations: 'disabled' });

    await sendConsult(restored, { consultationId: id!, prompt: 'Follow up after restart' });
    await expect(row.getByRole('img', { name: 'completed' })).toBeVisible();
    await expect(inspect.getByText('Follow up after restart', { exact: true })).toBeVisible();
    await expect(inspect.getByText(initialPrompt, { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Dismiss consultation' }).click();
    await expect(rows).toHaveCount(1);
    await expect(fs.stat(savedRecord)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect.poll(() => fs.stat(targetContext(id)).then(() => 'present', error => error.code)).toBe('ENOENT');

    await sendConsult(restored, { consultationId: missingId!, prompt: 'This follow-up must not start a blank conversation' });
    await expect(rows.getByRole('img', { name: 'failed' })).toBeVisible();
    await expect(rows).toContainText('Fake original conversation is unavailable');
    await restored.getByRole('button', { name: 'Close Claude', exact: true }).click();
    await expect(workspace).toHaveCount(0);
    await expect(restored.evaluate(({ projectId, sessionId, kind }) =>
      window.shelfApi.project.update(projectId, { kind, sessionId }),
    { projectId: project.id, sessionId: ownerAgentViewId as string, kind: PROJECT_MUTATION.FORGET_AGENT_VIEW }))
      .resolves.toEqual({ ok: true });
    await expect(fs.stat(path.join(path.dirname(savedRecord), `${missingId}.json`))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect.poll(() => fs.stat(targetContext(missingId)).then(() => 'present', error => error.code)).toBe('ENOENT');
  } finally {
    await reopened.close();
  }
});
