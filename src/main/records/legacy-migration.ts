import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BOARD_SCOPE, RECORD_ORIGIN, type BoardRecord } from '@shared/agent-message-board';
import { recordIdSchema } from '@shared/agent-message-board-schema';
import { decodeLegacyNote, isSafeFilename } from './legacy-note-codec';
import { recordFile, shortRecordIdSchema } from './record-codec';
import { createProjectRootResolver, type ProjectIdentity } from './project-root';

type ImportLegacy = (rootProjectId: string, record: BoardRecord, images: ReadonlyMap<string, Uint8Array>) => Promise<void>;
type LegacySource = { record: BoardRecord; file: string };
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

async function directoryExists(directory: string): Promise<boolean> {
  try {
    if (!(await fs.lstat(directory)).isDirectory()) throw new Error(`Expected a directory: ${directory}`);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function readLegacyFile(file: string): Promise<Buffer> {
  if (!(await fs.lstat(file)).isFile()) throw new Error(`Expected a regular file: ${file}`);
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Expected a regular file: ${file}`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function readRecords(
  directory: string,
  suffix: string,
  matchesId: (id: string) => boolean,
  decode: (raw: string, id: string) => BoardRecord,
): Promise<LegacySource[]> {
  if (!await directoryExists(directory)) return [];
  const records: LegacySource[] = [];
  for (const name of (await fs.readdir(directory)).sort()) {
    if (!name.endsWith(suffix)) continue;
    const id = name.slice(0, -suffix.length);
    if (!matchesId(id)) continue;
    const file = path.join(directory, name);
    try {
      records.push({ file, record: decode(utf8.decode(await readLegacyFile(file)), id) });
    } catch (cause) {
      throw new Error(`Could not decode legacy record: ${file}`, { cause });
    }
  }
  return records;
}

function readBoardRecords(userData: string) {
  return readRecords(path.join(userData, 'agent-message-board'), '.json', id => shortRecordIdSchema.safeParse(id).success,
    (raw, id) => recordFile.decode(raw, id));
}

export async function assertOrphanNotesEmpty(userData: string, id: string): Promise<void> {
  const occupied = () => new Error(`Cannot remove orphan Project ${id} with Notes data and unknown root ownership`);
  const projects = path.join(userData, 'projects');
  const project = path.join(projects, id);
  if (await directoryExists(projects) && await directoryExists(project)) {
    for (const name of ['notes', 'images', 'trash']) {
      const directory = path.join(project, name);
      if (await directoryExists(directory) && (await fs.readdir(directory)).length) throw occupied();
    }
  }

  const board = await readBoardRecords(userData);
  if (board.some(({ record }) => record.scope === BOARD_SCOPE.PROJECT && record.source.projectId === id)) throw occupied();
}

export function createLegacyRecordMigration(userData: string, importLegacy: ImportLegacy) {
  const projectsDir = path.join(userData, 'projects');

  return async function migrate(projectId: string, projects: readonly ProjectIdentity[]): Promise<void> {
    const resolveRoot = createProjectRootResolver(projects);
    const rootId = resolveRoot(projectId);
    const children = new Map<string, string[]>();
    for (const project of projects) {
      if (project.parentProjectId === null) continue;
      const siblings = children.get(project.parentProjectId) ?? [];
      siblings.push(project.id);
      children.set(project.parentProjectId, siblings);
    }
    const sourceIds = new Set([rootId]);
    for (const id of sourceIds) {
      for (const childId of children.get(id) ?? []) {
        resolveRoot(childId);
        sourceIds.add(childId);
      }
    }
    const sources = (await readBoardRecords(userData))
      .filter(({ record }) => record.scope === BOARD_SCOPE.PROJECT && sourceIds.has(record.source.projectId));

    if (await directoryExists(projectsDir)) {
      for (const id of sourceIds) {
        const directory = path.join(projectsDir, id);
        if (!await directoryExists(directory)) continue;
        sources.push(...await readRecords(path.join(directory, 'notes'), '.md', noteId => recordIdSchema.safeParse(noteId).success,
          (raw, noteId) => decodeLegacyNote(raw, noteId, id, true)));
      }
    }

    const filesById = new Map<string, string>();
    for (const { record, file } of sources) {
      const key = record.id.toLowerCase();
      const previous = filesById.get(key);
      if (previous) throw new Error(`Ambiguous legacy record ID ${record.id}: ${previous}, ${file}`);
      filesById.set(key, file);
    }

    const failures: Error[] = [];
    for (const { record, file } of sources) {
      try {
        const images = new Map<string, Uint8Array>();
        if (record.origin === RECORD_ORIGIN.USER && record.images.length > 0) {
          const sourceDir = path.join(projectsDir, record.source.projectId);
          const imageDir = path.join(sourceDir, 'images');
          for (const directory of [projectsDir, sourceDir, imageDir]) {
            if (!await directoryExists(directory)) throw new Error(`Missing legacy image directory: ${directory}`);
          }
          for (const name of new Set(record.images)) {
            if (!isSafeFilename(name) || name === '.') throw new Error(`Invalid legacy image filename: ${name}`);
            images.set(name, await readLegacyFile(path.join(imageDir, name)));
          }
        }
        await importLegacy(rootId, record, images);
      } catch (cause) {
        failures.push(new Error(`Could not import legacy record: ${file}`, { cause }));
      }
    }
    if (failures.length) throw new AggregateError(failures, `Legacy record migration incomplete for root ${rootId}`);
  };
}
