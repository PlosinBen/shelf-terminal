import { expect, type Page } from '@playwright/test';

const attachment = Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQMAAAAASUVORK5CYII=', 'base64'));

export async function createWorktreeRetentionNote(page: Page, projectId: string) {
  const created = await page.evaluate(async ({ projectId, attachment }) => {
    const saved = await window.shelfApi.notes.quickCreate(projectId,
      '# Keep this root Note\n\nThe child checkout can be removed.',
      [{ buffer: Uint8Array.from(attachment).buffer, ext: 'png' }]);
    return saved ? window.shelfApi.notes.getRoot(projectId, saved.id) : null;
  }, { projectId, attachment });
  if (!created || created.images.length !== 1) throw new Error('Could not create the retention fixture');
  return { id: created.id, revision: created.revision, body: created.body, images: created.images, source: created.source };
}

export async function expectWorktreeRetentionNote(page: Page, rootId: string, note: Awaited<ReturnType<typeof createWorktreeRetentionNote>>) {
  const persisted = await page.evaluate(async ({ rootId, id }) => {
    const note = await window.shelfApi.notes.getRoot(rootId, id);
    if (!note || note.images.length !== 1) return null;
    const bytes = await window.shelfApi.notes.readImage(rootId, id, note.images[0]);
    return { note, attachment: bytes ? Array.from(new Uint8Array(bytes)) : null };
  }, { rootId, id: note.id });
  expect(persisted).toMatchObject({ note, attachment });
}
