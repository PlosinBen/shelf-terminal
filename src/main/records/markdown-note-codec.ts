import { dump, load, JSON_SCHEMA } from 'js-yaml';
import { z } from 'zod';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { recordIdSchema } from '@shared/agent-message-board-schema';
import type { MarkdownNote } from '@shared/markdown-note';
import { isSafeFilename } from './legacy-note-codec';

const windowsDeviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

export const noteRootIdSchema = recordIdSchema.refine(id => !windowsDeviceName.test(id));
export const noteImageNameSchema = z.string().max(255).refine(
  name => isSafeFilename(name) && !name.endsWith('.') && !windowsDeviceName.test(name),
);

const metadataSchema = z.strictObject({
  id: recordIdSchema,
  title: z.string(),
  rootProjectId: noteRootIdSchema,
  origin: z.enum(RECORD_ORIGIN),
  source: z.strictObject({
    projectId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    viewId: z.string().min(1).optional(),
  }),
  category: z.string(),
  isDone: z.boolean(),
  revision: z.number().int().positive(),
  images: z.array(noteImageNameSchema).refine(names => new Set(names.map(name => name.toLowerCase())).size === names.length),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export function encodeMarkdownNote({ body, ...metadata }: MarkdownNote): string {
  return `---\n${dump(metadataSchema.parse(metadata), { schema: JSON_SCHEMA, noRefs: true, lineWidth: -1 })}---\n${body}`;
}

export function decodeMarkdownNote(raw: string): MarkdownNote {
  const frontmatter = /^---\r?\n([\s\S]*?)^---\r?\n/m.exec(raw);
  if (!frontmatter || frontmatter.index !== 0) throw new Error('Missing Markdown note frontmatter');
  const metadata = metadataSchema.parse(load(frontmatter[1], { schema: JSON_SCHEMA }));
  return { ...metadata, body: raw.slice(frontmatter[0].length) };
}
