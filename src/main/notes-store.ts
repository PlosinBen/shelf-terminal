import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { projectDir } from './project-storage';
import { log } from '@shared/logger';
import type { UserRecord } from '@shared/agent-message-board';
import { getRecordRepository } from './records/repository';
import { isSafeFilename } from './records/legacy-note-codec';

export interface NoteMeta {
  id: string;
  title: string;
  isDone: boolean;
  created: string;
  updated: string;
}

export interface Note extends NoteMeta {
  body: string;
  images: string[];
}

export function imagesDir(projectId: string): string {
  return path.join(projectDir(projectId), 'images');
}

function noteMeta({ id, title, isDone, createdAt, updatedAt }: UserRecord): NoteMeta {
  return { id, title, isDone, created: createdAt, updated: updatedAt };
}

export async function listNotes(projectId: string): Promise<NoteMeta[]> {
  return (await getRecordRepository().listUser(projectId)).map(noteMeta);
}

export async function getNote(projectId: string, noteId: string): Promise<Note | null> {
  const record = await getRecordRepository().getUser(projectId, noteId);
  return record ? { ...noteMeta(record), body: record.body, images: record.images } : null;
}

export async function readImage(projectId: string, filename: string): Promise<ArrayBuffer | null> {
  if (!isSafeFilename(filename)) return null;
  try {
    const buf = await fs.promises.readFile(path.join(imagesDir(projectId), filename));
    // Return a fresh ArrayBuffer over the file bytes (avoid the underlying
    // Node Buffer's pool offset surfacing through the IPC boundary).
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  } catch {
    return null;
  }
}

export async function createNote(projectId: string): Promise<NoteMeta> {
  const note = await getRecordRepository().createUser(projectId, { title: '', isDone: false, body: '', images: [] });
  return noteMeta(note);
}

export async function quickCreateNote(projectId: string, body: string, images: string[] = []): Promise<NoteMeta | null> {
  if (!body.trim() && images.length === 0) return null;

  const heading = body.match(/^#\s+(.+?)\s*$/m)?.[1].trim();
  const firstLine = body.split('\n').map(line => line.trim()).find(Boolean) ?? '';
  const title = heading || firstLine.replace(/^#+\s+/, '').slice(0, 80);
  const note = await getRecordRepository().createUser(projectId, { title, body, images, isDone: false });
  return noteMeta(note);
}

export async function updateNote(
  projectId: string,
  noteId: string,
  patch: { title?: string; isDone?: boolean; body?: string; images?: string[] },
): Promise<NoteMeta | null> {
  const { title, isDone, body, images } = patch;
  const updated = await getRecordRepository().updateUser(projectId, noteId, {
    ...(title === undefined ? {} : { title }),
    ...(isDone === undefined ? {} : { isDone }),
    ...(body === undefined ? {} : { body }),
    ...(images === undefined ? {} : { images }),
  });
  if (!updated) return null;
  await garbageCollectImages(projectId);
  return noteMeta(updated);
}

export async function deleteNote(projectId: string, noteId: string): Promise<void> {
  if (await getRecordRepository().deleteUser(projectId, noteId)) await garbageCollectImages(projectId);
}

export async function deleteAllDone(projectId: string): Promise<number> {
  const repository = getRecordRepository();
  let removed = 0;
  for (const record of await repository.listUser(projectId)) {
    if (record.isDone && await repository.deleteUser(projectId, record.id)) removed++;
  }
  if (removed > 0) await garbageCollectImages(projectId);
  return removed;
}

export async function saveImage(projectId: string, buffer: ArrayBuffer, ext: string): Promise<string> {
  const safeExt = sanitizeExt(ext);
  const dir = imagesDir(projectId);
  await fs.promises.mkdir(dir, { recursive: true });
  const filename = `${crypto.randomUUID()}${safeExt}`;
  await fs.promises.writeFile(path.join(dir, filename), Buffer.from(buffer));
  return filename;
}

export async function garbageCollectImages(projectId: string): Promise<number> {
  const dir = imagesDir(projectId);
  let files: string[];
  try {
    files = await fs.promises.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }

  const records = await getRecordRepository().listUser(projectId);
  const refs = new Set(records.flatMap(record => record.images));
  let removed = 0;
  for (const file of files) {
    if (refs.has(file)) continue;
    try {
      await fs.promises.unlink(path.join(dir, file));
      removed++;
    } catch (err) {
      log.error('notes-store', `gc unlink failed: ${file}`, err);
    }
  }
  return removed;
}

function sanitizeExt(ext: string): string {
  const cleaned = ext.toLowerCase().replace(/^\./, '');
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(cleaned)) return `.${cleaned}`;
  return '.png';
}
