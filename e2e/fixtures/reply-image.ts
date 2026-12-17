import { expect, type Page } from '@playwright/test';
import { sendAgentPrompt } from '../helpers';

export const replyImagePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC',
  'base64',
);

export async function expectWorkerReplyImage(page: Page, cwd: string) {
  await sendAgentPrompt(page, `text:![Worker PNG](<${cwd}/reply-image.png>)\n\n![Worker alias](reply-alias.png)`);
  const reply = page.locator('.agent-msg-reply').last();
  const image = reply.getByRole('img', { name: 'Worker PNG' });
  await expect(image).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
  await expect(reply.getByText('Worker alias', { exact: true })).toBeVisible();
  await expect(reply.getByRole('img')).toHaveCount(1);
}
