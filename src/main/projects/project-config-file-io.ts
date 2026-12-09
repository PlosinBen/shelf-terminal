import fs from 'node:fs/promises';
import {
  fileFailure,
  readFileSync,
  writeAtomic,
  type FileFailure,
  type FileReadResult,
  type FileWriteResult,
} from '../storage/versioned-file';

type ProjectConfigFileFailure = Omit<FileFailure, 'cause'>;
export type ProjectConfigFileIoOperation = ProjectConfigFileFailure['operation'];

export interface ProjectConfigFileIo {
  read(filePath: string): FileReadResult<ProjectConfigFileFailure>;
  backup(sourcePath: string, backupPath: string): Promise<FileWriteResult<ProjectConfigFileFailure>>;
  writeAtomic(filePath: string, data: string | Uint8Array): Promise<FileWriteResult<ProjectConfigFileFailure>>;
}

export function createProjectConfigFileIo(): ProjectConfigFileIo {
  return {
    read: readFileSync,
    async backup(sourcePath, backupPath) {
      try {
        await fs.copyFile(sourcePath, backupPath);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: fileFailure('backup', sourcePath, error) };
      }
    },
    writeAtomic: (filePath, data) => writeAtomic(filePath, data, 'replace'),
  };
}
