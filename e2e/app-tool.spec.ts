import { connectToProject, test, expect, openAgentTab, sendAgentPrompt, stubNativeConfirmation } from './helpers';
import type { Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { NOTES_TRASH_MCP } from '../src/shared/notes-trash';
import { NOTES_OP } from '../src/shared/markdown-note';
import { SKILL_READ_OP } from '../src/shared/skill-files';

/**
 * App-tool bridge — end-to-end over the fake provider (SHELF_TEST_MODE=1).
 * Exercises the full server→main round-trip: the fake's `apptool:<op>` scenario
 * calls callMain(op) in agent-server → the `app_tool` request is intercepted by
 * main's transport-level handler (remote.ts) → handleAppTool routes to
 * skills-store → main replies `app_tool_result` → the bridge tool resolves and
 * the fake renders the result. See .agent/features/app-level-capabilities.md.
 */

test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setupProject(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

test.describe('app-tool bridge via fake provider', () => {
  test('searches Notes over the bridge before applying the result limit', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    async function runTool(operation: string, args: object, expected: string) {
      const replies = page.locator('.agent-msg-reply').filter({ hasText: `apptool ${operation} ` });
      const count = await replies.count();
      await sendAgentPrompt(page, `apptool:${operation}:${JSON.stringify(args)}`);
      const reply = replies.nth(count);
      await expect(reply).toContainText(expected);
      return reply;
    }

    await runTool(NOTES_OP.CREATE, { title: 'Older match', category: 'feedback', body: 'Unmatched first line\nSearch Phrase' }, '"ok":true');
    await runTool(NOTES_OP.CREATE, { title: 'Other category', category: 'misc', body: 'Search Phrase' }, '"ok":true');
    await runTool(NOTES_OP.CREATE, { title: 'SEARCH PHRASE Done', isDone: true, body: '' }, '"ok":true');
    await runTool(NOTES_OP.CREATE, { title: 'Newest note', body: 'Unrelated' }, '"ok":true');
    const search = await runTool(NOTES_OP.LIST, {
      category: ['note', 'feedback'], isDone: false, limit: 1, textContains: 'search phrase',
    }, '"matches":{"titleMatched":false,"body":[{"line":2,"text":"Search Phrase"}]}');
    await expect(search).toContainText('"title":"Older match"');
    await expect(search).not.toContainText('Unmatched first line');
    const legacy = await runTool(NOTES_OP.LIST, { category: 'note', limit: 1 }, '"title":"Newest note"');
    await expect(legacy).not.toContainText('"matches"');
    await expect(legacy).not.toContainText('Unrelated');
  });

  test('unified Notes shows both project origins and keeps App records read-only', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    const owner = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0].id);
    const childId = await page.evaluate(async ({ owner, cwd }) => (await window.shelfApi.project.add({
      name: 'Branch Notes', parentProjectId: owner, cwd, connection: { type: 'local' }, maxTabs: 5,
    })).id, { owner, cwd: path.join(userDataDir, 'branch') });
    const legacyId = '13d70136-2f0e-4fea-af96-82c099ab45c4';
    const legacyNotes = path.join(userDataDir, 'projects', owner, 'notes');
    const legacyFile = path.join(legacyNotes, `${legacyId}.md`);
    const legacy = '---\ntitle: Legacy user note\n---\nRead by its existing UUID.';
    await fs.mkdir(legacyNotes, { recursive: true });
    await fs.writeFile(legacyFile, legacy);
    const appId = 'fedcba01';
    const boardDirectory = path.join(userDataDir, 'agent-message-board');
    await fs.mkdir(boardDirectory, { recursive: true });
    await fs.writeFile(path.join(boardDirectory, `${appId}.json`), JSON.stringify({
      id: appId, scope: 'app', source: { projectId: owner, sessionId: 'legacy-session' },
      category: 'feedback', title: 'Shared observation', body: 'Revisit the shared flow.',
      createdAt: '2025-01-01T00:00:00.000Z',
    }));
    const note = await page.evaluate(projectId =>
      window.shelfApi.notes.quickCreate(projectId, '# User note\n\nReadable through MCP.'), childId);
    expect(note?.id).toMatch(/^[a-f0-9]{8}$/);
    await sendAgentPrompt(page, `apptool:board.get:{"id":"${note!.id}"}`);
    await expect(page.locator('.agent-messages').getByText(/apptool board\.get/).last()).toContainText('Readable through MCP.');
    await sendAgentPrompt(page, `apptool:notes.update:${JSON.stringify({
      id: note!.id, expectedRevision: note!.revision, body: { kind: 'append', text: '\nA shared edit.' },
    })}`);
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.update/).last()).toContainText('"ok":true');
    const updated = await page.evaluate(({ projectId, id }) => window.shelfApi.notes.get(projectId, id),
      { projectId: childId, id: note!.id });
    expect(updated?.body).toContain('A shared edit.');
    await sendAgentPrompt(page, `apptool:notes.get:${JSON.stringify({ id: note!.id, startLine: 4, endLine: 4 })}`);
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.get/).last()).toContainText('"body":"A shared edit."');
    await sendAgentPrompt(page, `apptool:board.get:{"id":"${legacyId}"}`);
    await expect(page.locator('.agent-messages').getByText(/apptool board\.get/).last()).toContainText('Read by its existing UUID.');
    expect(await fs.readFile(legacyFile, 'utf8')).toBe(legacy);

    await sendAgentPrompt(page, 'apptool:board.post:{"category":"feedback","title":"Project observation","body":"Reorder the local check."}');
    await expect(page.locator('.agent-messages')).toContainText(/apptool board\.post \{"ok":true/);
    await sendAgentPrompt(page, 'apptool:board.post:{"category":"feedback","title":"Shared observation","body":"Revisit the shared flow.","scope":"app"}');
    await expect(page.locator('.agent-messages').getByText(/apptool board\.post/).last()).toContainText('App Board records are read-only');

    await shell.locator('.right-tab-btn', { hasText: 'Notes' }).click();
    const notes = shell.getByRole('complementary', { name: 'Notes' });
    for (const title of ['User note', 'Legacy user note', 'Project observation']) {
      await expect(notes.locator('.notes-list-title').getByText(title, { exact: true })).toBeVisible();
    }
    await expect(notes.getByRole('button', { name: /^Shared observation/ })).toHaveCount(0);
    await notes.getByRole('button', { name: /^Project observation/ }).click();
    await expect(notes.getByText('Reorder the local check.')).toBeVisible();
    await notes.getByRole('button', { name: /Back/ }).click();
    await notes.getByRole('button', { name: 'Legacy App notes' }).click();
    await notes.getByRole('button', { name: /^Shared observation/ }).click();
    await expect(notes.getByText('Revisit the shared flow.')).toBeVisible();
    await expect(notes.getByText('Read-only legacy App note')).toBeVisible();
  });

  test('confirms the exact Done batch and shares Trash moves and restores with the Agent', async ({ shelfApp: { app, page: shell } }, testInfo) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const owner = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0].id);
    await sendAgentPrompt(page, 'apptool:notes.create:{"title":"Agent Done","body":"Agent content","isDone":true}');
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.create/).last()).toContainText('"ok":true');
    const user = await shell.evaluate(async id => {
      const note = await window.shelfApi.notes.create(id);
      await window.shelfApi.notes.update(id, note.id, { expectedRevision: note.revision, title: 'User Done', body: 'User content', isDone: true });
      return note.id;
    }, owner);
    const active = await shell.evaluate(id => window.shelfApi.notes.listRoot(id), owner);
    const agent = active.find(note => note.title === 'Agent Done')!;
    await shell.locator('.right-tab-btn', { hasText: 'Notes' }).click();
    await shell.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(shell.getByRole('button', { name: /^Agent Done/ })).toBeVisible();
    await expect(shell.getByRole('button', { name: /^User Done/ })).toBeVisible();
    await shell.locator('.notes-view').screenshot({ path: testInfo.outputPath('done-batch-action.png') });
    const confirmation = await stubNativeConfirmation(app, true);
    await shell.getByRole('button', { name: 'Move 2 notes to Trash' }).click();
    await expect.poll(confirmation).toMatchObject({ message: expect.stringContaining(`${agent.id}, revision 1`) });
    expect((await confirmation())?.message).toContain(`${user}, revision 2`);
    await expect.poll(() => shell.evaluate(id => window.shelfApi.notesTrash.list(id).then(rows => rows.map(row => row.id).sort()), owner))
      .toEqual([agent.id, user].sort());
    await sendAgentPrompt(page, `apptool:${NOTES_OP.LIST}:{"textContains":"Agent content"}`);
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.list/).last()).toContainText('"notes":[]');

    const prompt = (tool: string, revision: number) => `apptool:${tool}:${JSON.stringify({ id: agent.id, expectedRevision: revision })}`;
    await sendAgentPrompt(page, prompt(NOTES_TRASH_MCP.restore.operation, agent.revision));
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.restore_from_trash/).last()).toContainText('"ok":true');
    expect(await shell.evaluate(({ owner, id }) => window.shelfApi.notes.getRoot(owner, id), { owner, id: agent.id }))
      .toMatchObject({ origin: 'agent', revision: 2, body: 'Agent content' });
    await sendAgentPrompt(page, prompt(NOTES_TRASH_MCP.move.operation, 2));
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.move_to_trash/).last()).toContainText('"ok":true');
    expect(await shell.evaluate(id => window.shelfApi.notesTrash.list(id), owner))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: agent.id, revision: 2 })]));
  });

  test('filtered Done confirmation keeps its snapshot and reports partial failure', async ({ shelfApp: { app, page: shell } }, testInfo) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const owner = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0].id);
    await sendAgentPrompt(page, 'apptool:notes.create:{"title":"Hidden Agent","body":"Agent content","isDone":true}');
    await expect(page.locator('.agent-messages').getByText(/apptool notes\.create/).last()).toContainText('"ok":true');
    const user = await shell.evaluate(async id => {
      const note = await window.shelfApi.notes.create(id);
      await window.shelfApi.notes.update(id, note.id, { expectedRevision: note.revision, title: 'Visible User', isDone: true });
      return note.id;
    }, owner);
    await shell.getByRole('button', { name: 'Notes', exact: true }).click();
    const notes = shell.getByRole('complementary', { name: 'Notes' });
    await notes.getByRole('button', { name: 'Done', exact: true }).click();
    await notes.getByRole('button', { name: 'Filter by source or type' }).click();
    await notes.getByRole('group', { name: 'Source' }).getByRole('button', { name: 'User note' }).click();
    await expect(notes.getByRole('button', { name: /^Hidden Agent/ })).toHaveCount(0);
    const confirmed = await stubNativeConfirmation(app, true);
    await notes.getByRole('button', { name: 'Move 1 note to Trash' }).click();
    await expect.poll(confirmed).toMatchObject({ message: expect.stringContaining('Move 1 visible Done note') });
    expect((await confirmed())?.message).not.toContain('Hidden Agent');
    await expect.poll(() => shell.evaluate(id => window.shelfApi.notesTrash.list(id), owner))
      .toMatchObject([{ id: user }]);

    await notes.getByRole('button', { name: 'Open Trash', exact: true }).click();
    await notes.getByRole('button', { name: /^Visible User/ }).click();
    await notes.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(notes.getByText('Trash is empty.')).toBeVisible();
    await notes.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(notes.getByRole('button', { name: /^Visible User/ })).toBeVisible();
    await shell.evaluate(async id => {
      const note = await window.shelfApi.notes.create(id);
      await window.shelfApi.notes.update(id, note.id, { expectedRevision: note.revision, title: 'Stable User', isDone: true });
    }, owner);
    const batch = notes.getByRole('button', { name: 'Move 2 notes to Trash' });
    await expect(batch).toBeVisible();
    await notes.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await notes.screenshot({ scale: 'css', path: testInfo.outputPath('notes-filtered-batch-280.png') });
    await app.evaluate(({ dialog }) => {
      const original = dialog.showMessageBox;
      dialog.showMessageBox = async () => new Promise(resolve => {
        Object.assign(dialog, { acceptNotesBatch: () => {
          dialog.showMessageBox = original;
          resolve({ response: 0, checkboxChecked: false });
        } });
      });
    });
    await batch.click();
    await expect.poll(() => app.evaluate(({ dialog }) => 'acceptNotesBatch' in dialog)).toBe(true);
    await shell.evaluate(async ({ owner, user }) => {
      const note = await window.shelfApi.notes.getRoot(owner, user);
      if (!note) throw new Error('Missing test note');
      await window.shelfApi.notes.update(owner, user, { expectedRevision: note.revision, body: 'New revision' });
      const added = await window.shelfApi.notes.create(owner);
      await window.shelfApi.notes.update(owner, added.id, {
        expectedRevision: added.revision, title: 'New Done after confirmation', isDone: true,
      });
    }, { owner, user });
    await app.evaluate(({ dialog }) => (dialog as typeof dialog & { acceptNotesBatch: () => void }).acceptNotesBatch());
    await expect(notes.getByRole('alert')).toContainText('Moved 1 of 2 notes to Trash');
    await expect(notes.getByRole('alert')).toContainText('Visible User: revision conflict');
    await expect(notes.getByRole('button', { name: /^New Done after confirmation/ })).toBeVisible();
    expect(await shell.evaluate(id => window.shelfApi.notesTrash.list(id), owner)).toMatchObject([{ title: 'Stable User' }]);
    await notes.getByRole('button', { name: 'Clear source filter' }).click();
    await expect(notes.getByRole('button', { name: /^Hidden Agent/ })).toBeVisible();
  });

  test('app_skill.list round-trips agent-server → main → skills-store → reply', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    await sendAgentPrompt(page, 'apptool:app_skill.list');

    // The reply carries the bridge result. The handler reached skills-store and
    // returned ok:true (empty list under the isolated test userData) — proving
    // the whole server→main→skills-store→back chain, not a stub.
    const reply = page.locator('.agent-messages');
    await expect(reply).toContainText('apptool app_skill.list', { timeout: 8_000 });
    await expect(reply).toContainText('"ok":true');
    await expect(reply).toContainText('"skills":');

    // Agent-server startup reclaims expired App projections under its HOME.
    // Even a read-only Skills tool case must launch into the fixture's HOME.
    await sendAgentPrompt(page, 'env:HOME');
    await expect(reply.locator('.agent-msg-reply').last()).toHaveText(`env HOME=${path.join(userDataDir, 'home')}`);
  });

  test('unknown op comes back as ok:false (handler never throws)', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    await sendAgentPrompt(page, 'apptool:app_skill.frobnicate');

    const reply = page.locator('.agent-messages');
    await expect(reply).toContainText('"ok":false', { timeout: 8_000 });
    await expect(reply).toContainText('unknown app_tool op');
  });
});

test.describe('Skill MCP writes with an isolated local HOME', () => {
  test('validation errors leave source and projection untouched while warnings save verbatim', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const name = 'validation-fixture';
    const renamed = 'validation-renamed';
    const source = path.join(userDataDir, 'skills', 'skills');
    const createContent = '---\nname: validation-fixture\ndescription: "Example <tag>"\n---\nBody\n';
    const unreadableName = '---\n"name": validation-renamed # YAML comment\ndescription: Updated fixture\n---\n[TODO: finish]\n';
    const updateContent = '---\nname: "validation-renamed"\ndescription: >-\n  Updated\n  fixture\n---\n[TODO: finish]\n';
    const nameRejection = {
      ok: false, error: 'Shelf could not read back the YAML name. Declare it on a standalone line, for example: name: demo. Use LF line endings.',
    };
    const invoke = async (op: string, args: Record<string, string>, result: object) => {
      const label = `apptool app_skill.${op}`;
      const replies = page.locator('.agent-messages').getByText(label, { exact: false });
      const next = await replies.count();
      await sendAgentPrompt(page, `apptool:app_skill.${op}:${JSON.stringify(args)}`);
      await expect(replies.nth(next)).toHaveText(`${label} ${JSON.stringify(result)}`);
    };

    const invalid = { content: `---\nname: ${renamed}\n---\nMissing description` };
    const rejection = { ok: false, error: 'SKILL.md frontmatter description must be a non-empty string.' };
    await invoke('create', invalid, rejection);
    await invoke('create', { content: unreadableName }, nameRejection);
    await expect(fs.access(source)).rejects.toMatchObject({ code: 'ENOENT' });
    await invoke('create', { content: createContent }, {
      ok: true, data: { name, warnings: ['Codex compatibility: description contains angle brackets.'] },
    });
    const appId = (await fs.readFile(path.join(userDataDir, 'app-instance-id'), 'utf8')).trim();
    const projection = path.join(userDataDir, 'home', '.shelf', 'apps', appId, 'skills', 'skills');
    const original = path.join(source, name, 'SKILL.md');
    const projected = path.join(projection, name, 'SKILL.md');
    await expect(fs.readFile(original, 'utf8')).resolves.toBe(createContent);
    await expect(fs.readFile(projected, 'utf8')).resolves.toBe(createContent);

    await invoke('update', { name, ...invalid }, rejection);
    await invoke('update', { name, content: unreadableName }, nameRejection);
    expect(await fs.readdir(source)).toEqual([name]);
    expect(await fs.readdir(projection)).toEqual([name]);
    await expect(fs.readFile(original, 'utf8')).resolves.toBe(createContent);
    await expect(fs.readFile(projected, 'utf8')).resolves.toBe(createContent);

    await shell.evaluate(name => window.shelfApi.skills.setLocked(name, true), name);
    await invoke('update', { name, content: updateContent }, {
      ok: false, error: `skill '${name}' is locked against agent edits; unlock it in the Skills panel`,
    });
    await expect(fs.readFile(original, 'utf8')).resolves.toBe(createContent);
    await shell.evaluate(name => window.shelfApi.skills.setLocked(name, false), name);

    await invoke('update', { name, content: updateContent }, {
      ok: true, data: { name: renamed, warnings: ['Skill template still contains a [TODO: …] placeholder.'] },
    });
    expect(await fs.readdir(source)).toEqual([renamed]);
    expect(await fs.readdir(projection)).toEqual([renamed]);
    await expect(fs.readFile(path.join(source, renamed, 'SKILL.md'), 'utf8')).resolves.toBe(updateContent);
    await expect(fs.readFile(path.join(projection, renamed, 'SKILL.md'), 'utf8')).resolves.toBe(updateContent);

    const editorContent = updateContent.replace('[TODO: finish]', 'Saved through the existing editor');
    const saved = await shell.evaluate(
      request => window.shelfApi.skills.saveEditor(request),
      { name: renamed, activeFile: 'SKILL.md', content: editorContent },
    );
    expect(saved).toMatchObject({ ok: true, name: renamed, saved: { content: true } });
    await expect(fs.readFile(path.join(source, renamed, 'SKILL.md'), 'utf8')).resolves.toBe(editorContent);

    const cleanContent = '---\nname: validation-renamed\ndescription: Complete fixture\n---\nBody\n';
    await invoke('update', { name: renamed, content: cleanContent }, { ok: true, data: { name: renamed } });
    await expect(fs.readFile(path.join(source, renamed, 'SKILL.md'), 'utf8')).resolves.toBe(cleanContent);
  });

  test('reads ordered batches and legacy single Skill results over the Main bridge', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const invoke = async (op: string, args: object, result: object) => {
      const label = `apptool ${op}`;
      const replies = page.locator('.agent-messages').getByText(label, { exact: false });
      const next = await replies.count();
      await sendAgentPrompt(page, `apptool:${op}:${JSON.stringify(args)}`);
      await expect(replies.nth(next)).toHaveText(`${label} ${JSON.stringify(result)}`);
    };

    const name = 'batch-fixture';
    const content = `---\nname: ${name}\ndescription: Read batch fixture\n---\nFull instructions`;
    const guide = { name, path: 'references/guide.md', content: '完整參考內容' };
    const tips = { name, path: 'tips.md', content: 'Complete tips' };
    await invoke('app_skill.create', { content }, { ok: true, data: { name } });
    await invoke('app_skill.write_file', guide, { ok: true, data: { name, path: guide.path } });
    await invoke('app_skill.write_file', tips, { ok: true, data: { name, path: tips.path } });

    const skill = { name, content, files: [guide.path, tips.path] };
    await invoke(SKILL_READ_OP.GET, { names: ['missing-skill', name] }, { ok: true, data: { results: [
      { index: 0, ok: false, error: 'skill not found: missing-skill' },
      { index: 1, ok: true, ...skill },
    ] } });
    const paths = [guide.path, 'sub/../SKILL.md', 'missing.md', '../outside.md', '.locked', '.disabled', tips.path];
    await invoke(SKILL_READ_OP.READ_FILE, { name, paths }, { ok: true, data: { results: [
      { index: 0, ok: true, ...guide },
      { index: 1, ok: false, error: 'invalid or reserved skill file path: sub/../SKILL.md' },
      { index: 2, ok: false, error: 'file not found: missing.md' },
      { index: 3, ok: false, error: 'invalid or reserved skill file path: ../outside.md' },
      { index: 4, ok: false, error: 'invalid or reserved skill file path: .locked' },
      { index: 5, ok: false, error: 'invalid or reserved skill file path: .disabled' },
      { index: 6, ok: true, ...tips },
    ] } });
    await invoke(SKILL_READ_OP.GET, { name }, { ok: true, data: skill });
    await invoke(SKILL_READ_OP.READ_FILE, { name, path: guide.path }, { ok: true, data: guide });
    await invoke(SKILL_READ_OP.READ_FILE, { name, path: 'missing.md' }, { ok: false, error: 'file not found: missing.md' });
  });

  test('app tool updates and deletes files through the source while the projection rejects edits', async ({ shelfApp: { page: shell, userDataDir } }) => {
    test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'Requires a non-root POSIX user');
    const page = await setupProject(shell);
    await openAgentTab(page);
    const name = 'projection-fixture';
    const rel = 'references/nested/guide.md';
    const instructions = `---\nname: ${name}\ndescription: Projection fixture\n---\nBody`;
    const invoke = async (op: string, args: Record<string, string>) => {
      await sendAgentPrompt(page, `apptool:app_skill.${op}:${JSON.stringify(args)}`);
      await expect(page.locator('.agent-messages').getByText(`apptool app_skill.${op}`).last()).toContainText('"ok":true');
    };
    await invoke('create', { content: instructions });
    const appId = (await fs.readFile(path.join(userDataDir, 'app-instance-id'), 'utf8')).trim();
    const projection = path.join(userDataDir, 'home', '.shelf', 'apps', appId, 'skills', 'skills', name);
    const guide = path.join(projection, rel);

    await invoke('write_file', { name, path: rel, content: 'original guide' });
    expect(await fs.readFile(guide, 'utf8')).toBe('original guide');
    await expect(fs.writeFile(guide, 'accidental edit')).rejects.toMatchObject({ code: 'EACCES' });
    const replacement = path.join(userDataDir, 'replacement');
    await fs.writeFile(replacement, 'accidental replacement');
    await expect(fs.rename(replacement, guide)).rejects.toMatchObject({ code: 'EACCES' });

    await invoke('update', { name, content: instructions + ' updated' });
    expect(await fs.readFile(path.join(projection, 'SKILL.md'), 'utf8')).toBe(instructions + ' updated');
    await expect(fs.writeFile(path.join(projection, 'SKILL.md'), 'accidental edit')).rejects.toMatchObject({ code: 'EACCES' });

    await invoke('delete_file', { name, path: rel });
    await expect(fs.access(guide)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

/**
 * Skill reload feedback — end-to-end over the fake provider. A skill change on a
 * LIVE agent session re-scans the provider (`reload_skills`), which emits a
 * executionId-less `skills_reloaded` session event; main surfaces it as a system line
 * in that tab's agent view.
 */
test.describe('skill reload feedback via fake provider', () => {
  test('a skill change surfaces a "Skills reloaded" line in the live agent view', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    // Run a execution so the session is "live" (the fake captures its send) — a no-op
    // reload (no live session) would emit nothing.
    await sendAgentPrompt(page, 'text:hello');
    await expect(page.locator('.agent-messages')).toContainText('hello', { timeout: 8_000 });

    // Change a skill via the Skills panel → onSkillsChanged → reload_skills →
    // fake.reloadSkills(reloaded:true) → skills_reloaded → a system line here.
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await expect(shell.locator('.skills-view')).toBeVisible();
    await shell.locator('.skills-view .notes-new-btn').click();

    await expect(page.locator('.agent-msg-system', { hasText: 'Skills reloaded' }))
      .toBeVisible({ timeout: 8_000 });
  });

  test('a failed reload surfaces an error line (fail-loud)', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    // Run a execution that arms the next reload to fail (also makes the session live).
    await sendAgentPrompt(page, 'reloadfail');
    await expect(page.locator('.agent-messages')).toContainText('reload armed to fail', { timeout: 8_000 });

    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-view .notes-new-btn').click();

    await expect(page.locator('.agent-msg-error', { hasText: 'Skills reload failed' }))
      .toBeVisible({ timeout: 8_000 });
  });

  test('a reload with no live session emits no line', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    // No execution was ever run → reloadSkills is a no-op (reloaded:false) → no line.
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-view .notes-new-btn').click();
    await page.waitForTimeout(1_500);

    await expect(page.locator('.agent-msg-system', { hasText: 'Skills reloaded' })).toHaveCount(0);
  });

  // Optional (disable-able) skills — the mount toggle's OPPOSITE-of-lock wiring.
  // A skill is created BEFORE the session goes live (so create's own reload is a
  // no-op and cannot confound the assertion); the ONLY reload line can then come
  // from the toggle under test. See context/skills#11.
  test('DISABLING a skill hot-reloads the live session (full pipeline)', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    // Create a skill first — no live session yet, so this emits no reload line.
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-view .notes-new-btn').click();
    await shell.locator('.skills-view .notes-back').click();
    await expect(shell.locator('.skills-list-name')).toHaveText('my-skill');

    // Make the session live, THEN disable → onSkillsChanged → reload → one line.
    await sendAgentPrompt(page, 'text:hello');
    await expect(page.locator('.agent-messages')).toContainText('hello', { timeout: 8_000 });
    await shell.locator('.skills-enable-toggle').click();

    await expect(shell.locator('.skills-list-item.disabled')).toBeVisible();
    await expect(page.locator('.agent-msg-system', { hasText: 'Skills reloaded' }))
      .toHaveCount(1, { timeout: 8_000 });
  });

  test('LOCKING a skill does NOT reload the live session (badge-only)', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-view .notes-new-btn').click();
    await shell.locator('.skills-view .notes-back').click();
    await expect(shell.locator('.skills-list-name')).toHaveText('my-skill');

    await sendAgentPrompt(page, 'text:hello');
    await expect(page.locator('.agent-messages')).toContainText('hello', { timeout: 8_000 });
    await shell.locator('.skills-lock-toggle').click();

    // Lock is main-only enforcement — badge repaint, no re-project/re-sync/reload.
    await expect(shell.locator('.skills-lock-toggle.locked')).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(page.locator('.agent-msg-system', { hasText: 'Skills reloaded' })).toHaveCount(0);
  });
});
