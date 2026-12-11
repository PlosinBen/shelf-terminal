import fs from 'fs';
import path from 'path';

export const READ_ONLY_MODE_MASK = 0o7777 & ~0o222;
export const SKILL_PROJECTION_STAGING_SUFFIX = '.staging';
export const SKILL_PROJECTION_BACKUP_SUFFIX = '.previous';

/** Walk only real directories and regular files. Links can be unlinked by rm. */
function visitProjection(
  target: string,
  visit: (target: string, stat: fs.Stats) => void,
): void {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isDirectory() || stat.isFile()) visit(target, stat);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target)) {
      visitProjection(path.join(target, entry), visit);
    }
  }
}

export function protectSkillProjectionContents(target: string): void {
  for (const child of fs.readdirSync(target)) {
    visitProjection(path.join(target, child), (entry, stat) => {
      // Windows chmod supports the file read-only attribute. POSIX also needs
      // non-writable directories to prevent unlink and rename replacement.
      if (!stat.isDirectory() || process.platform !== 'win32') {
        fs.chmodSync(entry, stat.mode & READ_ONLY_MODE_MASK);
      }
    });
  }
}

export function removeSkillProjection(target: string): void {
  if (process.platform !== 'win32') {
    visitProjection(target, (entry, stat) => {
      if (stat.isDirectory() && !(stat.mode & 0o200)) {
        fs.chmodSync(entry, (stat.mode & 0o7777) | 0o200);
      }
    });
  }
  fs.rmSync(target, { recursive: true, force: true });
}

export function removeAppSkillProjections(target: string): void {
  removeSkillProjection(target);
  removeSkillProjection(target + SKILL_PROJECTION_STAGING_SUFFIX);
  removeSkillProjection(target + SKILL_PROJECTION_BACKUP_SUFFIX);
}
