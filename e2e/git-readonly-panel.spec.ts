import { captureRightPanelDetail } from './fixtures/right-panel-detail';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { connectToProject, expect, selectTheme, test } from './helpers';
import { IPC } from '../src/shared/ipc-channels';
import { GIT_COMMIT_DETAIL, type GitReviewRequest } from '../src/shared/git-review';
import type { Connection } from '../src/shared/types';

test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

function fixture(cwd: string) {
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Shelf', '-c', 'user.email=shelf@example.invalid', ...args], { cwd });
  git('init', '-b', 'main');
  writeFileSync(join(cwd, 'tracked.txt'), 'baseline\n');
  writeFileSync(join(cwd, 'second.txt'), 'another initial file\n');
  git('add', '.');
  git('commit', '-m', 'Initial checkout');
  git('switch', '-c', 'topic');
  writeFileSync(join(cwd, 'topic.txt'), 'topic-only line\n');
  git('add', '.');
  git('commit', '-m', 'Topic commit');
  git('switch', 'main');
  git('merge', '--no-ff', 'topic', '-m', 'Merge topic');
  writeFileSync(join(cwd, 'tracked.txt'), 'staged value\n');
  git('add', '.');
  writeFileSync(join(cwd, 'tracked.txt'), 'working value\n');
  writeFileSync(join(cwd, 'untracked-file-with-a-long-name.txt'), 'new working file\n');
  return git;
}

async function addProject(page: Page, name: string, cwd: string, connection: Connection = { type: 'local' }) {
  return page.evaluate(input => window.shelfApi.project.add(input), { name, cwd, connection, maxTabs: 5 });
}

const select = (page: Page, name: string) => page.getByRole('group', { name, exact: true }).click();
const panelOf = (page: Page) => page.getByRole('complementary', { name: 'Git', exact: true });
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Git diff' });

for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
  test(`Renderer typography at the default panel width in ${theme}`, async ({ shelfApp: { page, userDataDir } }, testInfo) => {
    const cwd = join(userDataDir, 'typography-repo');
    const gitFixture = fixture(cwd);
    const subject = 'docs(ui): preserve the full commit subject when it exceeds the width of the Git panel';
    gitFixture('commit', '--only', '--allow-empty', '-m', subject);
    writeFileSync(join(userDataDir, 'mcp-servers.json'), JSON.stringify({
      'workspace-tools': { type: 'stdio', command: 'node', args: ['workspace-tools.mjs'] },
      'documentation': { type: 'http', url: 'https://docs.example.invalid/tooling/mcp/extended-reference-and-search' },
    }));
    writeFileSync(join(userDataDir, 'config-backup.json'), JSON.stringify({
      remoteUrl: 'https://git.example.invalid/shelf-backup.git',
      machineLabel: 'Review workstation',
    }));
    await page.evaluate(async ({ folder, themeName }) => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, themeName });
      const project = await window.shelfApi.project.add({
        name: 'Renderer typography', cwd: folder, connection: { type: 'local' }, maxTabs: 5,
      });
      await window.shelfApi.notes.quickCreate(project.id, 'Review typography at the default panel width');
      await window.shelfApi.notes.quickCreate(project.id, 'Check dark and light themes');
      const skill = await window.shelfApi.skills.create();
      await window.shelfApi.skills.update(skill.name, '---\nname: renderer-review\ndescription: Review panel typography, spacing, and layout in both themes.\n---\nReview the rendered product.');
    }, { folder: cwd, themeName: theme });
    await page.reload();
    await select(page, 'Renderer typography');

    for (const selector of ['html', 'body', '#root']) {
      await expect(page.locator(selector)).toHaveCSS('font-size', '14px');
    }
    const sidebar = page.locator('.sidebar');
    await expect(sidebar.locator('.project-name')).toHaveCSS('font-size', '14px');
    await expect(sidebar.locator('.sidebar-header')).toHaveCSS('font-size', '16px');
    await expect(page.locator('.bottom-bar')).toHaveCSS('font-size', '12px');
    await sidebar.screenshot({ path: testInfo.outputPath('sidebar.png'), scale: 'css' });

    const capture = async (name: string, check: (panel: Locator) => Promise<void>, file = name.toLowerCase()) => {
      await page.getByRole('button', { name, exact: true }).click();
      const panel = page.getByRole('complementary', { name, exact: true });
      await expect(panel).toHaveCSS('width', '400px');
      await expect(panel.locator('.right-panel-title')).toHaveCSS('font-size', '16px');
      await check(panel);
      await panel.screenshot({ path: testInfo.outputPath(`${file}.png`), animations: 'disabled', scale: 'css' });
      return panel;
    };

    const notes = await capture('Notes', async panel => {
      await expect(panel.locator('.notes-list-title').first()).toHaveCSS('font-size', '14px');
      await expect(panel.locator('.notes-project-row time').first()).toHaveCSS('font-size', '12px');
      await expect(panel.getByRole('button', { name: /^Active\b/ })).toHaveCSS('font-size', '14px');
      await expect(panel.getByRole('button', { name: 'New note', exact: true })).toHaveCSS('width', '26px');
    });
    await notes.getByRole('button', { name: 'Close Notes', exact: true }).click();
    const skills = await capture('Skills', async panel => {
      const skill = panel.locator('.skills-list-item').filter({ hasText: 'renderer-review' });
      await expect(skill.locator('.skills-list-name')).toHaveCSS('font-size', '14px');
      await expect(skill.locator('.skills-list-desc')).toHaveCSS('font-size', '12px');
    });
    await skills.getByRole('button', { name: 'Close Skills', exact: true }).click();
    const git = await capture('Git', async panel => {
      await expect(panel.locator('.git-file-name').first()).toHaveCSS('font-size', '14px');
      await expect(panel.locator('.git-file-status').first()).toHaveCSS('font-size', '12px');
      await expect(panel.getByRole('button', { name: 'Changes' })).toHaveCSS('font-size', '14px');
      const selected = panel.getByRole('button', { name: 'Changes' });
      await expectPanelContrast(selected, theme + ' selected Changes');
      await expect(selected).toHaveCSS('box-shadow', /inset/);
    }, 'git-changes');
    await git.getByRole('button', { name: 'Commits' }).click();
    await expect(git.locator('.git-commit-subject').first()).toHaveCSS('font-size', '14px');
    await expect(git.locator('.git-commit-meta').first()).toHaveCSS('font-size', '12px');
    await git.screenshot({ path: testInfo.outputPath('git-commits.png'), scale: 'css' });
    const row = git.locator('.git-commit-row').filter({ hasText: subject });
    await row.hover();
    const tooltip = page.getByRole('tooltip').filter({ hasText: subject });
    await expect(tooltip).toBeVisible();
    const rowBounds = (await row.boundingBox())!;
    const tooltipBounds = (await tooltip.boundingBox())!;
    expect(tooltipBounds.y - (rowBounds.y + rowBounds.height)).toBeCloseTo(4);
    await git.screenshot({ path: testInfo.outputPath('git-commit-tooltip.png'), scale: 'css' });
    await git.getByRole('button', { name: 'Close Git', exact: true }).click();

    const mcp = await capture('MCP', async panel => {
      const server = panel.locator('.panel-row').filter({ hasText: 'workspace-tools' });
      await expect(server.locator('.panel-row-title')).toHaveCSS('font-size', '14px');
      await expect(server.locator('.panel-row-subtitle')).toHaveCSS('font-size', '12px');
      await expect(server.locator('.panel-status-badge')).toHaveCSS('font-variant-numeric', 'tabular-nums');
      await expect(server.getByRole('button', { name: 'Edit workspace-tools', exact: true })).toBeVisible();
      await expect(server.getByRole('button', { name: 'More actions', exact: true })).toHaveCSS('width', '26px');
      const summary = panel.locator('.panel-row').filter({ hasText: 'documentation' }).locator('.mcp-list-summary');
      await expect(summary).toHaveCSS('text-overflow', 'ellipsis');
      expect(await summary.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    });
    await mcp.getByRole('button', { name: 'Close MCP', exact: true }).click();

    await capture('Backup', async panel => {
      await expect(panel.getByRole('tab', { name: 'Back up' })).toHaveCSS('font-size', '14px');
      await expect(panel.getByText('Review workstation', { exact: true })).toBeVisible();
      await expect(panel.getByRole('checkbox', { name: /renderer-review/ })).toBeVisible();
      await expect(panel.locator('.backup-check-title').first()).toHaveCSS('font-size', '14px');
    });
  });
}

test('Right Sidebar headers in Tokyo Night', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'header-repo');
  fixture(cwd);
  await page.evaluate(async folder => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, themeName: 'tokyo-night' });
    const project = await window.shelfApi.project.add({
      name: 'Header review', cwd: folder, connection: { type: 'local' }, maxTabs: 5,
    });
    await window.shelfApi.notes.quickCreate(project.id, 'Header fixture note');
  }, cwd);
  await page.reload();
  await page.setViewportSize({ width: 1600, height: 800 });
  await select(page, 'Header review');

  const toggle = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = (name: string) => page.getByRole('complementary', { name, exact: true });
  const header = (name: string) => panel(name).locator('.right-panel-header');
  const action = (name: string, label: string) => header(name).getByRole('button', { name: label, exact: true });
  const close = async (name: string) => {
    await action(name, `Close ${name}`).click();
    await expect(panel(name)).toBeHidden();
  };
  const screenshot = (name: string, area: Locator = page.locator('body')) =>
    area.screenshot({ path: testInfo.outputPath(`${name}.png`), scale: 'css', animations: 'disabled' });
  const themeColor = (button: Locator, token: string) => button.evaluate((node, token) => {
    const reference = document.createElement('span');
    node.append(reference);
    reference.style.color = `var(${token})`;
    const color = getComputedStyle(reference).color;
    reference.remove();
    return color;
  }, token);
  const checkHeader = async (name: string, labels: string[]) => {
    const row = header(name);
    await expect(row).toHaveCSS('height', '43px');
    await expect(row.locator('.right-panel-title')).toHaveText(name);
    const buttons = row.getByRole('button');
    await expect(buttons).toHaveCount(labels.length);
    for (const [index, label] of labels.entries()) {
      const button = buttons.nth(index);
      await expect(button).toHaveAccessibleName(label);
      await expect(button).toHaveCSS('width', '26px');
      await expect(button).toHaveCSS('height', '26px');
      await expect(button.locator('svg')).toHaveCSS('width', '16px');
      await expect(button.locator('svg')).toHaveCSS('height', '16px');
      await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(button).toHaveCSS('color', await themeColor(button, '--text-muted'));
    }
    const closeBox = (await buttons.last().boundingBox())!;
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.x + rowBox.width - closeBox.x - closeBox.width).toBeCloseTo(16);
  };
  const checkTooltip = async (name: string, label: string) => {
    const tip = header(name).getByRole('tooltip');
    await expect(tip).toHaveText(label);
    await expect(tip).toBeInViewport({ ratio: 1 });
    const box = (await tip.boundingBox())!;
    const anchor = (await action(name, label).boundingBox())!;
    expect(box.y).toBeGreaterThan(anchor.y + anchor.height);
    expect(await tip.evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x + 1, x + width - 1].every(px => document.elementsFromPoint(px, y + height / 2)
        .some(element => element.closest('.right-panel') === node.closest('.right-panel')));
    })).toBe(true);
  };
  const checkHoverTooltip = async (name: string, label: string) => {
    const button = action(name, label);
    expect(await button.getAttribute('title')).toBeNull();
    await button.hover();
    await checkTooltip(name, label);
    await expect(button).toHaveCSS('background-color', await themeColor(button, '--surface'));
    await expect(button).toHaveCSS('color', await themeColor(button, '--text'));
    await page.mouse.move(5, 5);
  };

  for (const [name, labels] of [
    ['Notes', ['Open Trash', 'New note']],
    ['Git', ['Refresh Git']],
    ['Skills', ['Import from GitHub', 'New skill']],
  ] as const) {
    await toggle(name).click();
    await expect(panel(name)).toHaveCSS('width', '400px');
    await checkHeader(name, [...labels, `Close ${name}`]);
    await screenshot(`${name.toLowerCase()}-400`, panel(name));
    const resize = panel(name).getByRole('separator');
    await resize.press('Home');
    await expect(panel(name)).toHaveCSS('width', '280px');
    for (const label of labels) await checkHoverTooltip(name, label);
    await screenshot(`${name.toLowerCase()}-280`, panel(name));
    const handle = (await resize.boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 24);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - 60, handle.y + 24);
    await page.mouse.up();
    await resize.blur();
    await expect(panel(name)).toHaveCSS('width', '340px');
  }
  await screenshot('notes-git-skills-340');
  await action('Skills', 'Import from GitHub').hover();
  await checkTooltip('Skills', 'Import from GitHub');
  await screenshot('mouse-tooltip');
  await page.mouse.move(5, 5);

  const notesResize = panel('Notes').getByRole('separator');
  await notesResize.focus();
  await page.keyboard.press('Tab');
  await expect(action('Notes', 'Open Trash')).toBeFocused();
  await checkTooltip('Notes', 'Open Trash');
  await page.keyboard.press('Tab');
  await expect(action('Notes', 'New note')).toBeFocused();
  await expect(action('Notes', 'New note')).toHaveCSS('outline-style', 'solid');
  await checkTooltip('Notes', 'New note');
  await screenshot('keyboard-tooltip');
  await page.keyboard.press('Enter');
  const newNote = page.getByRole('dialog', { name: 'New note' });
  await expect(newNote.getByRole('button', { name: 'Blank note' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(newNote).toBeHidden();
  await action('Notes', 'Open Trash').click();
  await expect(panel('Notes').getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await panel('Notes').getByRole('button', { name: 'Back', exact: true }).click();
  const note = panel('Notes').getByRole('button', { name: /Header fixture note/ });
  await note.click();
  await expect(action('Notes', 'Back to Notes')).toBeVisible();
  await action('Notes', 'Back to Notes').hover();
  await checkTooltip('Notes', 'Back to Notes');
  await screenshot('notes-detail', panel('Notes'));
  await action('Notes', 'Back to Notes').press('Enter');
  await expect(note).toBeFocused();

  await action('Git', 'Refresh Git').press('Enter');
  await panel('Git').getByRole('button', { name: 'Commits' }).click();
  const commit = panel('Git').getByRole('button', { name: /Initial checkout/ });
  await commit.press('Enter');
  await expect(action('Git', 'Back to commits')).toBeFocused();
  await screenshot('git-detail', panel('Git'));
  await action('Git', 'Back to commits').press('Enter');
  await expect(commit).toBeFocused();

  await action('Skills', 'Import from GitHub').click();
  await expect(header('Skills').locator('.right-panel-title')).toHaveText('Import from GitHub');
  await panel('Skills').getByRole('button', { name: 'Cancel' }).click();
  await expect(action('Skills', 'Import from GitHub')).toBeFocused();
  await action('Skills', 'New skill').click();
  await expect(panel('Skills').locator('.notes-textarea')).toBeVisible();
  await action('Skills', 'Back to Skills').hover();
  await checkTooltip('Skills', 'Back to Skills');
  await screenshot('skills-editor', panel('Skills'));
  await action('Skills', 'Back to Skills').press('Enter');
  for (const name of ['Notes', 'Git', 'Skills']) await close(name);

  for (const [name, labels] of [
    ['MCP', ['MCP help', 'Add server']], ['Autopilot', []], ['Backup', []], ['Dev Tools', []],
  ] as const) {
    await toggle(name).click();
    await checkHeader(name, [...labels, `Close ${name}`]);
    if (name === 'Autopilot') await expect(header(name).getByText('0 workers')).toBeVisible();
    if (name === 'MCP') {
      await checkHoverTooltip(name, 'Add server');
      await action(name, 'MCP help').press('Enter');
      const help = panel(name).getByRole('dialog', { name: 'MCP help' });
      await expect(help).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(help).toBeHidden();
      await expect(action(name, 'MCP help')).toBeFocused();
      await action(name, 'MCP help').blur();
    }
    await checkHoverTooltip(name, `Close ${name}`);
    await screenshot(name.toLowerCase().replace(' ', '-'), panel(name));
    await close(name);
  }
});

test('Git shares the compact header, filter typography and empty state with Notes', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'clean-repo');
  fixture(cwd)('reset', '--hard', 'HEAD');
  execFileSync('git', ['clean', '-fd'], { cwd });
  await addProject(page, 'Clean repository', cwd);
  await page.reload();
  await select(page, 'Clean repository');

  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const notes = page.getByRole('complementary', { name: 'Notes', exact: true });
  const notesEmpty = notes.getByText('No notes yet');
  await expect(notesEmpty).toBeVisible();
  const notesFilter = notes.getByRole('button', { name: /^Active\b/ });
  await notes.screenshot({ path: testInfo.outputPath('notes-panel.png') });
  const titleStyle = await notes.getByText('Notes', { exact: true }).evaluate(el => {
    const { fontSize, fontWeight } = getComputedStyle(el);
    return { fontSize, fontWeight };
  });
  const headerHeight = (await notes.locator('.right-panel-header').boundingBox())!.height;
  const filterStyle = await notesFilter.evaluate(el => {
    const { color, fontSize, padding } = getComputedStyle(el);
    return { color, fontSize, padding };
  });
  const emptyStyle = await notesEmpty.evaluate(el => {
    const { color, fontSize, padding, textAlign } = getComputedStyle(el);
    return { color, fontSize, padding, textAlign };
  });
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const empty = panel.getByRole('status');
  const changes = panel.getByRole('button', { name: 'Changes' });
  const commits = panel.getByRole('button', { name: 'Commits' });
  await expect(empty).toHaveText('Working tree is clean.');
  await panel.screenshot({ path: testInfo.outputPath('git-panel.png') });
  await expect(panel.getByText('Git', { exact: true })).toHaveCSS('font-size', titleStyle.fontSize);
  await expect(panel.getByText('Git', { exact: true })).toHaveCSS('font-weight', titleStyle.fontWeight);
  expect((await panel.locator('.right-panel-header').boundingBox())!.height).toBe(headerHeight);
  await expect(changes).toHaveAttribute('aria-pressed', 'true');
  await expect(changes).toHaveCSS('font-size', filterStyle.fontSize);
  await expect(changes).toHaveCSS('padding', filterStyle.padding);
  await expect(changes).toHaveCSS('color', filterStyle.color);
  await expect(empty).toHaveCSS('color', emptyStyle.color);
  await expect(empty).toHaveCSS('font-size', emptyStyle.fontSize);
  await expect(empty).toHaveCSS('padding', emptyStyle.padding);
  await expect(empty).toHaveCSS('text-align', emptyStyle.textAlign);

  await panel.getByRole('button', { name: 'Refresh Git' }).press('Enter');
  await expect(empty).toHaveText('Working tree is clean.');
  await commits.press('Space');
  await expect(commits).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: /Initial checkout/ })).toBeVisible();
  await changes.press('Enter');
  await expect(changes).toBeFocused();
  await expect(empty).toHaveText('Working tree is clean.');
});

test('Changes compares HEAD to disk and Commits reviews first-parent and initial diffs', async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'review-repo');
  const git = fixture(cwd);
  await addProject(page, 'Review repository', cwd);
  await addProject(page, 'Plain directory', userDataDir);
  await page.reload();
  await select(page, 'Review repository');
  const runtime = await connectToProject(page);
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const dialog = dialogOf(page);
  await expect(panel.getByRole('heading')).toHaveText(['Staged', 'Unstaged', 'Untracked']);
  const tracked = panel.getByRole('button', { name: 'tracked.txt M', exact: true });
  await expect(tracked).toHaveCount(2);
  const changes = panel.getByRole('button', { name: 'Changes' });
  await withPanelThemes(page, async label => {
    await changes.hover();
    await expectPanelContrast(changes, label + ' hovered Changes');
    await expectPanelContrast(changes, label + ' hovered Changes', 'selection');
    await tracked.first().hover();
    const fileStatus = tracked.first().locator('.git-file-status');
    await expectPanelContrast(fileStatus, label + ' hovered file status');
    expect(await fileStatus.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
  });
  await page.mouse.move(1, 1);
  const filterStyle = await changes.evaluate(el => {
    const { backgroundColor, borderColor, color, fontSize, padding } = getComputedStyle(el);
    return { backgroundColor, borderColor, color, fontSize, padding };
  });
  await panel.screenshot({ path: testInfo.outputPath('git-changes-reference.png') });
  await tracked.first().click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('working value');
  await expect(dialog.getByRole('button', { name: /^(Previous|Next) file$/ })).toHaveCount(0);
  await dialog.screenshot({ path: testInfo.outputPath('git-diff-unified.png'), animations: 'disabled' });
  const unified = dialog.getByRole('button', { name: 'Unified' });
  await expect(unified).toHaveAttribute('aria-pressed', 'true');
  await expect(unified).toHaveCSS('padding', filterStyle.padding);
  await expect(unified).toHaveCSS('font-size', filterStyle.fontSize);
  await expect(unified).toHaveCSS('background-color', filterStyle.backgroundColor);
  await expect(unified).toHaveCSS('border-color', filterStyle.borderColor);
  await expect(unified).toHaveCSS('color', filterStyle.color);
  const close = dialog.getByRole('button', { name: 'Close Git diff' });
  const split = dialog.getByRole('button', { name: 'Split' });
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(close).toHaveCSS('border-width', '0px');
  await expect(close).toHaveCSS('outline-style', 'none');
  await expect(split).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  const dividerColor = await panel.locator('.right-panel-header').evaluate(el => getComputedStyle(el).borderBottomColor);
  await expect(dialog).toHaveCSS('border', `1px solid ${dividerColor}`);
  await expect(dialog.locator('header')).toHaveCSS('border-bottom', `1px solid ${dividerColor}`);
  await expect(dialog.locator('.git-review-toolbar')).toHaveCSS('border-bottom', `1px solid ${dividerColor}`);
  const mutedColor = await dialog.getByRole('status').evaluate(el => getComputedStyle(el).color);
  await expect(dialog.locator('.git-diff-meta code').first()).toHaveCSS('color', mutedColor);
  const addition = dialog.locator('.git-diff-add');
  const additionColor = await addition.locator('code').evaluate(el => getComputedStyle(el).color);
  await expect(addition.getByRole('button', { name: 'Copy path:1' })).toHaveCSS('color', additionColor);
  await page.keyboard.press('Tab');
  await expect(unified).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(split).toBeFocused();
  await page.keyboard.press('Space');
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect(split).toHaveCSS('outline-style', 'solid');
  await expect(split).toHaveCSS('outline-width', '2px');
  await expect(split).toHaveCSS('outline-offset', '1px');
  await withPanelThemes(page, async label => {
    await expectPanelContrast(split, label + ' focused Git Split');
    await expectPanelContrast(split, label + ' focused Git Split', 'selection');
    await expectPanelContrast(split, label + ' focused Git Split', 'focus');
  });
  await expect(dialog.locator('.git-diff-pair .git-diff-delete')).toHaveCSS('border-right', `1px solid ${dividerColor}`);
  await expect(dialog.locator('.git-diff-delete code')).toHaveText('baseline');
  await dialog.screenshot({ path: testInfo.outputPath('git-diff-split.png'), animations: 'disabled' });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.locator('.git-diff-add code')).toHaveText('working value');
  await page.keyboard.press('Escape');
  await expect(tracked.first()).toBeFocused();
  for (const row of await tracked.all()) {
    await row.click();
    await expect(dialog.locator('.git-diff-delete code')).toHaveText('baseline');
    await expect(dialog.locator('.git-diff-add code')).toHaveText('working value');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(row).toBeFocused();
  }

  const filename = 'untracked-file-with-a-long-name.txt';
  const untracked = panel.getByRole('button', { name: new RegExp(filename) });
  await untracked.click();
  await split.click();
  await expect(close).toBeFocused();
  await expect(split).toHaveCSS('outline-style', 'none');
  await expect(dialog.locator('.git-diff-pair .git-diff-blank')).toHaveCount(1);
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await dialog.getByRole('button', { name: 'Copy path:1' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Copied');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${filename}:1`);
  await close.click();
  await expect(untracked).toBeFocused();
  await tracked.last().press('Enter');
  await expect(dialog.locator('.git-diff-add code')).toHaveText('working value');
  await page.keyboard.press('Escape');
  await expect(runtime.locator('.terminal-container:visible')).toHaveCount(1);

  await panel.getByRole('button', { name: 'Commits' }).click();
  await panel.getByRole('button', { name: /Merge topic/ }).click();
  await panel.getByRole('button', { name: 'topic.txt A' }).click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('topic-only line');
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('button', { name: 'topic.txt A' })).toBeFocused();
  await panel.getByRole('button', { name: /Back/ }).click();
  await panel.getByRole('button', { name: /Initial checkout/ }).click();
  await expect(panel.getByRole('heading', { name: 'Initial checkout' })).toBeVisible();
  await expect(panel.locator('.git-detail-message')).toHaveCount(0);
  const initialTracked = panel.getByRole('button', { name: 'tracked.txt A' });
  const initialSecond = panel.getByRole('button', { name: 'second.txt A' });
  await initialTracked.click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('baseline');
  await page.keyboard.press('Escape');
  await expect(initialTracked).toBeFocused();
  await initialSecond.press('Enter');
  await expect(dialog.locator('.git-diff-add code')).toHaveText('another initial file');
  await close.click();
  await expect(initialSecond).toBeFocused();
  await initialTracked.press('Enter');
  await expect(dialog.locator('.git-diff-add code')).toHaveText('baseline');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: /Back/ }).click();
  git('switch', 'topic');
  await panel.getByRole('button', { name: 'Refresh Git' }).click();
  await expect(panel.getByRole('button', { name: /HEAD -> topic/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Merge topic/ })).toHaveCount(0);

  await page.setViewportSize({ width: 425, height: 390 });
  await panel.getByRole('button', { name: 'Changes' }).click();
  await untracked.click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS('outline-style', 'solid');
  await expect(close).toHaveCSS('outline-offset', '-2px');
  const bounds = (await dialog.boundingBox())!;
  const closeBounds = (await close.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(425);
  expect(closeBounds.x).toBeGreaterThan(bounds.x);
  expect(closeBounds.x + closeBounds.width).toBeLessThan(bounds.x + bounds.width);
  expect(closeBounds.y).toBeGreaterThan(bounds.y);
  expect(closeBounds.y + closeBounds.height).toBeLessThan(bounds.y + bounds.height);
  await dialog.screenshot({ path: testInfo.outputPath('git-diff-narrow.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1200, height: 760 });
  await select(page, 'Plain directory');
  await expect(panel.getByRole('status')).toHaveText('This project is outside a Git worktree.');
});

test('Changes and Commits show lockfile patches in Unified and Split', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'lockfile-review-repo');
  const git = fixture(cwd);
  const filename = 'package-lock.json';
  const writeLockfile = (version: string) => {
    const lockfile = {
      name: 'fixture',
      version,
      lockfileVersion: 3,
      packages: { '': { name: 'fixture', version } },
    };
    writeFileSync(join(cwd, filename), JSON.stringify(lockfile, null, 2) + '\n');
  };
  writeLockfile('3.0.0');
  git('add', filename);
  git('commit', '-m', 'Add fixture lockfile', '--', filename);
  writeLockfile('3.1.0');
  git('commit', '-m', 'Update fixture lockfile', '--', filename);
  writeLockfile('3.2.0');

  await addProject(page, 'Lockfile review', cwd);
  await page.reload();
  await select(page, 'Lockfile review');
  await connectToProject(page);
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const dialog = dialogOf(page);
  const file = panel.getByRole('button', { name: `${filename} M`, exact: true });
  const unified = dialog.getByRole('button', { name: 'Unified' });
  const split = dialog.getByRole('button', { name: 'Split' });
  const rows = dialog.locator('.git-diff-pair:has(.git-diff-delete)');

  for (const review of [
    { tab: 'Changes', before: '3.1.0', after: '3.2.0' },
    { tab: 'Commits', before: '3.0.0', after: '3.1.0' },
  ]) {
    await panel.getByRole('button', { name: review.tab, exact: true }).click();
    if (review.tab === 'Commits') {
      await panel.getByRole('button', { name: /Update fixture lockfile/ }).click();
    }
    await file.click();
    const removedVersions = [`"version": "${review.before}",`, `"version": "${review.before}"`];
    const addedVersions = [`"version": "${review.after}",`, `"version": "${review.after}"`];
    await expect(unified).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.locator('.git-diff-delete code')).toHaveText(removedVersions);
    await expect(dialog.locator('.git-diff-add code')).toHaveText(addedVersions);
    await dialog.screenshot({ path: testInfo.outputPath(`lockfile-${review.tab.toLowerCase()}-unified.png`), animations: 'disabled' });

    await split.click();
    await expect(split).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('.git-diff-delete code')).toHaveText(removedVersions);
    await expect(rows.locator('.git-diff-add code')).toHaveText(addedVersions);
    await dialog.screenshot({ path: testInfo.outputPath(`lockfile-${review.tab.toLowerCase()}-split.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(file).toBeFocused();
  }
});

test('Commits uses Skills spacing and full-width dividers at 400px', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'commit-layout-repo');
  const git = fixture(cwd);
  const subject = 'docs(ui): require screenshot review before merging visual fixes and preserve the final product screenshots';
  git('commit', '--only', '--allow-empty', '-m', 'fix(git): align right panel with Notes styles');
  git('commit', '--only', '--allow-empty', '-m', 'feat(git): show on-demand commit details in the right panel');
  git('commit', '--only', '--allow-empty', '-m', subject);
  await addProject(page, 'Commit layout repository', cwd);
  await page.reload();
  await select(page, 'Commit layout repository');
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  await panel.getByRole('button', { name: 'Commits' }).click();
  expect((await panel.boundingBox())!.width).toBe(400);

  const list = panel.getByRole('list');
  const rows = list.getByRole('button');
  await expect(rows).toHaveCount(6);
  const listBox = (await list.boundingBox())!;
  const dividerColor = await panel.evaluate(el => getComputedStyle(el).borderLeftColor);
  for (const row of await rows.all()) {
    await expect(row).toHaveCSS('padding', '8px 16px');
    await expect(row.locator('.panel-row-copy')).toHaveCSS('row-gap', '4px');
    await expect(row).toHaveCSS('border-bottom', `1px solid ${dividerColor}`);
    expect(await row.boundingBox()).toMatchObject({ x: listBox.x, width: listBox.width });
  }
  const title = rows.first().locator('.git-commit-subject');
  await expect(title).toHaveText(subject);
  expect(await title.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const lastRowBox = (await rows.last().boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(lastRowBox.y + lastRowBox.height).toBeLessThan(panelBox.y + panelBox.height);
  await panel.screenshot({ path: testInfo.outputPath('git-commits-400px.png'), animations: 'disabled', scale: 'css' });
});

test('Commits reveals clipped subjects and opens on-demand details with keyboard return', async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'commit-detail-repo');
  const git = fixture(cwd);
  const subject = 'Preserve the complete commit subject when the Git panel becomes narrow';
  const body = 'First paragraph with a long line that wraps within the narrow Git detail panel.\nContinuation on the next line.\n\nSecond paragraph.\n\nReviewed-by: Shelf <shelf@example.invalid>';
  for (let i = 0; i < 7; i++) {
    git('commit', '--only', '--allow-empty', '-m', `Older fixture ${i + 1}`);
  }
  mkdirSync(join(cwd, 'docs'));
  writeFileSync(join(cwd, 'docs', 'detail.txt'), 'detail contents\n');
  git('add', 'docs/detail.txt');
  git('commit', '--cleanup=verbatim', '-m', `${subject}\n\n${body}\n`);
  git('tag', 'detail-anchor');
  const shortSubject = 'Short title';
  for (let i = 0; i < 22; i++) {
    git('commit', '--allow-empty', '-m', i === 6 ? shortSubject : `Fixture commit ${i + 1}`);
  }
  const slowHash = git('rev-parse', 'HEAD').toString().trim();
  await addProject(page, 'Commit detail repository', cwd);
  await app.evaluate(({ ipcMain }, { channel, detailKind, slowHash }) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Parameters<typeof ipcMain.handle>[1]>;
    const original = handlers.get(channel)!;
    const details = { seen: 0, release: undefined as (() => void) | undefined, completed: false };
    Reflect.set(ipcMain, 'commitDetailFixture', details);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, projectId: string, request: GitReviewRequest) => {
      if (request.kind !== detailKind) return original(event, projectId, request);
      details.seen++;
      const result = await original(event, projectId, request);
      if (request.commit === slowHash) {
        await new Promise<void>(resolve => { details.release = resolve; });
        details.completed = true;
      }
      return result;
    });
  }, { channel: IPC.GIT_REVIEW, detailKind: GIT_COMMIT_DETAIL, slowHash });
  await page.reload();
  await select(page, 'Commit detail repository');
  await selectTheme(page, 'tokyo-night');
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const list = panel.locator('.git-panel-body').first();
  await panel.getByRole('button', { name: 'Commits' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(30);
  expect(await app.evaluate(({ ipcMain }) => Reflect.get(ipcMain, 'commitDetailFixture').seen)).toBe(0);
  const resize = panel.getByRole('separator', { name: /^Resize Git/ });
  await resize.press('Home');
  await page.setViewportSize({ width: 600, height: 460 });
  const short = list.getByRole('button', { name: new RegExp(shortSubject) });
  await short.hover();
  await expect(page.locator('.git-commit-tooltip')).toHaveCount(0);
  await short.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(short).toBeFocused();
  await expect(page.locator('.git-commit-tooltip')).toHaveCount(0);

  const detail = list.getByRole('button', { name: new RegExp(subject) });
  await detail.evaluate(el => el.scrollIntoView({ block: 'end' }));
  await detail.hover();
  const tooltip = page.getByRole('tooltip').filter({ hasText: subject });
  await expect(tooltip).toBeVisible();
  const detailBounds = (await detail.boundingBox())!;
  const tooltipBounds = (await tooltip.boundingBox())!;
  expect(detailBounds.y - (tooltipBounds.y + tooltipBounds.height)).toBeCloseTo(4);
  await expect(detail.locator('.git-commit-subject')).toHaveCSS('text-overflow', 'ellipsis');
  await expect(detail.locator('.git-commit-subject')).toHaveCSS('white-space', 'nowrap');
  await page.mouse.move(10, 20);
  await expect(page.locator('.git-commit-tooltip')).toHaveCount(0);
  await detail.focus();
  await expect(detail).toBeFocused();
  await expect(page.locator('.git-commit-tooltip')).toHaveText(subject);
  await detail.blur();
  await panel.screenshot({ path: testInfo.outputPath('git-commit-list.png'), animations: 'disabled' });
  const scroll = await list.evaluate(el => el.scrollTop);
  expect(scroll).toBeGreaterThan(0);

  await detail.press('Enter');
  const back = panel.getByRole('button', { name: 'Back to commits' });
  await expect(back).toBeFocused();
  await expect(list).toBeHidden();
  await expect(panel.getByRole('heading', { name: subject })).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 600 });
  await captureRightPanelDetail(panel, 'git-detail', testInfo);
  await page.setViewportSize({ width: 1100, height: 270 });
  const detailScroll = panel.locator('.right-detail-scroll');
  await detailScroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const compact = panel.getByRole('button', { name: /^Back to top: [a-f0-9]+$/ });
  await expect(compact).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath('git-detail-compact-280.png'), scale: 'css' });
  await compact.press('Enter');
  await expect(panel.getByRole('heading', { name: subject })).toBeInViewport();
  await page.setViewportSize({ width: 600, height: 460 });
  await expect(panel.locator('.right-detail-actions')).toHaveCount(0);
  const message = panel.locator('.git-detail-message');
  expect(await message.textContent()).toBe(body);
  await expect(message).toHaveCSS('white-space', 'pre-wrap');
  await expect(panel.getByRole('heading', { name: '2 changed files' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'tracked.txt M' })).toBeVisible();
  const file = panel.getByRole('button', { name: 'detail.txt docs A' });
  await expect(file).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath('git-commit-detail.png'), animations: 'disabled' });
  await file.press('Enter');
  await expect(dialogOf(page).locator('.git-diff-add code')).toHaveText('detail contents');
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
  await back.press('Enter');
  await expect(detail).toBeFocused();
  expect(await list.evaluate(el => el.scrollTop)).toBe(scroll);

  await list.getByRole('button', { name: /Fixture commit 22/ }).click();
  await expect(panel.getByRole('status')).toHaveText('Loading…');
  await expect.poll(() => app.evaluate(({ ipcMain }) => Boolean(Reflect.get(ipcMain, 'commitDetailFixture').release))).toBe(true);
  await back.click();
  await short.click();
  await expect(panel.getByRole('heading', { name: shortSubject })).toBeVisible();
  await app.evaluate(({ ipcMain }) => Reflect.get(ipcMain, 'commitDetailFixture').release());
  await expect.poll(() => app.evaluate(({ ipcMain }) => Reflect.get(ipcMain, 'commitDetailFixture').completed)).toBe(true);
  await expect(panel.getByRole('heading', { name: shortSubject })).toBeVisible();
  await expect(panel.getByRole('heading', { name: '0 changed files' })).toBeVisible();
});

test('loading diff dismisses with Escape and stale file and project responses stay out of the selection', async ({ shelfApp: { app, page, userDataDir } }) => {
  const cwd = join(userDataDir, 'review-repo');
  fixture(cwd);
  const project = await addProject(page, 'Slow repository', cwd);
  await addProject(page, 'Plain directory', userDataDir);
  await page.reload();
  await app.evaluate(({ ipcMain }, { channel, projectId }) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Parameters<typeof ipcMain.handle>[1]>;
    const original = handlers.get(channel)!;
    const completed = { changes: 0, diff: 0 };
    Reflect.set(ipcMain, 'gitReviewCompleted', completed);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, id: string, request: GitReviewRequest) => {
      const result = await original(event, id, request);
      if (id === projectId && (request.kind === 'changes' || (request.kind === 'diff' && request.file.path === 'tracked.txt'))) {
        await new Promise(resolve => setTimeout(resolve, 700));
        completed[request.kind]++;
      }
      return result;
    });
  }, { channel: IPC.GIT_REVIEW, projectId: project.id });
  await select(page, 'Slow repository');
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const completed = (kind: 'changes' | 'diff') => app.evaluate(({ ipcMain }, kind) =>
    Reflect.get(ipcMain, 'gitReviewCompleted')[kind] as number, kind);
  const tracked = panel.getByRole('button', { name: 'tracked.txt M' }).last();
  const dialog = dialogOf(page);
  await tracked.click();
  await expect(dialog.getByRole('status', { name: '' }).filter({ hasText: 'Loading' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(tracked).toBeFocused();

  await tracked.click();
  await page.keyboard.press('Escape');
  await expect(tracked).toBeFocused();
  await panel.getByRole('button', { name: /untracked-file-with-a-long-name/ }).click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await expect.poll(() => completed('diff')).toBe(2);
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Refresh Git' }).click();
  await select(page, 'Plain directory');
  await expect.poll(() => completed('changes')).toBe(2);
  await expect(panel.getByRole('status')).toHaveText('This project is outside a Git worktree.');
  await select(page, 'Slow repository');
  await expect(tracked).toBeVisible();
});

test('Docker project reads its own checkout and bounds the diff before transfer', async ({ shelfApp: { page } }) => {
  test.skip(process.env.SHELF_E2E_GIT_DOCKER !== '1', 'Set SHELF_E2E_GIT_DOCKER=1 with a running Docker daemon');
  const docker = (...args: string[]) => execFileSync('docker', args, { timeout: 30_000 }).toString().trim();
  const container = docker('run', '--rm', '-d', 'golang:1.26-bookworm', 'sleep', '120');
  try {
    docker('exec', container, 'sh', '-c', 'mkdir /review && cd /review && git init -b main && printf "Docker base\\n" > remote.txt && git add . && git -c user.name=Shelf -c user.email=shelf@example.invalid commit -m "Docker root" && printf "Docker working\\n" > remote.txt && head -c 300000 /dev/zero | tr "\\000" x > oversized.txt');
    await addProject(page, 'Docker repository', '/review', { type: 'docker', container });
    await page.reload();
    await select(page, 'Docker repository');
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    const panel = panelOf(page);
    const dialog = dialogOf(page);
    await panel.getByRole('button', { name: 'remote.txt M' }).click();
    await expect(dialog.locator('.git-diff-add code')).toHaveText('Docker working');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'oversized.txt ?' }).click();
    await expect(dialog).toContainText('256 KiB');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Commits' }).click();
    await panel.getByRole('button', { name: /Docker root/ }).click();
    await expect(panel.getByRole('heading', { name: 'Docker root' })).toBeVisible();
    await panel.getByRole('button', { name: 'remote.txt A' }).click();
    await expect(dialog.locator('.git-diff-add code')).toHaveText('Docker base');
  } finally {
    docker('stop', '-t', '0', container);
  }
});

test('SSH project shows disconnected state and reads over the authenticated connector', async ({ shelfApp: { page } }) => {
  test.skip(process.env.SHELF_E2E_GIT_SSH !== '1' || process.platform === 'win32',
    'Set SHELF_E2E_GIT_SSH=1 on a Unix host with Docker and OpenSSH');
  test.setTimeout(120_000);
  const docker = (...args: string[]) => execFileSync('docker', args, { timeout: 60_000 }).toString().trim();
  const user = 'review';
  const password = 'fixture-password';
  const container = docker('run', '--rm', '-d', '-p', '127.0.0.1::2222',
    '-e', `USER_NAME=${user}`, '-e', `USER_PASSWORD=${password}`, '-e', 'PASSWORD_ACCESS=true', 'linuxserver/openssh-server:latest');
  try {
    docker('exec', container, 'apk', 'add', '--no-cache', 'git');
    const cwd = '/tmp/review worktree';
    docker('exec', '--user', '911', container, 'sh', '-c',
      'mkdir "$1" && cd "$1" && git init -b main && printf "SSH base\\n" > "remote quote.txt" && git add . && git -c user.name=Shelf -c user.email=shelf@example.invalid commit -m "SSH root" && printf "SSH working\\n" > "remote quote.txt"',
      'fixture', cwd);
    const port = Number(docker('port', container, '2222/tcp').split(':').at(-1));
    const connection = { type: 'ssh', host: '127.0.0.1', port, user } as const;
    await addProject(page, 'SSH repository', cwd, connection);
    await page.reload();
    await select(page, 'SSH repository');
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    const panel = panelOf(page);
    await expect(panel.getByRole('status')).toHaveText('Project connection is disconnected.');
    await page.evaluate(({ connection, password }) => window.shelfApi.connector.connect(connection, password), { connection, password });
    await panel.getByRole('button', { name: 'Refresh Git' }).click();
    await panel.getByRole('button', { name: 'remote quote.txt M' }).click();
    const dialog = dialogOf(page);
    await expect(dialog.locator('.git-diff-delete code')).toHaveText('SSH base');
    await expect(dialog.locator('.git-diff-add code')).toHaveText('SSH working');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Commits' }).click();
    await panel.getByRole('button', { name: /SSH root/ }).click();
    await expect(panel.getByRole('heading', { name: 'SSH root' })).toBeVisible();
    await panel.getByRole('button', { name: 'remote quote.txt A' }).click();
    await expect(dialog.locator('.git-diff-add code')).toHaveText('SSH base');
  } finally {
    docker('stop', '-t', '0', container);
  }
});
