import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SHELF_UPLOAD_DIR_REL, SHELF_UPLOAD_GITIGNORE_REL } from '@shared/shelf-paths';
import { assertSafeCwd, buildPaths } from './file-utils';
import type { ConnectorRuntime } from './runtime';

function privateDirectory(directory: string): void {
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('Unsafe download directory');
}

function writeLocal(cwd: string, target: string, bytes: Buffer): void {
  const canonical = fs.realpathSync(cwd);
  const directory = path.join(canonical, SHELF_UPLOAD_DIR_REL);
  privateDirectory(path.dirname(directory));
  privateDirectory(directory);
  try {
    fs.writeFileSync(path.join(canonical, SHELF_UPLOAD_GITIGNORE_REL), '*\n', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stage = fs.mkdtempSync(path.join(directory, '.download-'));
  try {
    const stagedFile = path.join(stage, 'payload');
    fs.writeFileSync(stagedFile, bytes, { flag: 'wx', mode: 0o600 });
    fs.linkSync(stagedFile, path.join(directory, path.basename(target)));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

const WRITE_REMOTE = `
set -eu
umask 077
cd -P -- "$1"
root=$PWD
for dir in .tmp "$2"; do
  [ ! -L "$dir" ] || exit 1
  [ -d "$dir" ] || mkdir -- "$dir"
done
(set -C; printf '*\n' > "$3") 2>/dev/null || [ -f "$3" ]
cd -P -- "$2"
[ "$PWD" = "$root/$2" ] || exit 1
stage=$5
mkdir -- "$stage"
trap 'rm -f -- "$stage/$4"; rmdir -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
cat > "$stage/$4"
[ "$(wc -c < "$stage/$4")" -eq "$6" ]
ln -- "$stage/$4" .
`;

/** Publish complete bytes without overwriting an existing upload or following a static upload-directory symlink. */
export async function saveDownloadFile(runtime: ConnectorRuntime, cwd: string, filename: string,
  bytes: Buffer, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  assertSafeCwd(cwd);
  const paths = runtime.config.type === 'local' ? path : path.posix;
  if (!paths.isAbsolute(cwd) || paths.parse(cwd).root === cwd) throw new Error('Invalid download working directory');
  const target = paths.normalize(buildPaths(cwd, filename).remotePath);
  if (runtime.config.type === 'local') {
    writeLocal(cwd, target, bytes);
    return target;
  }

  await new Promise<void>((resolve, reject) => {
    const child = runtime.spawnProcess({
      executable: 'sh',
      args: ['-c', WRITE_REMOTE, 'shelf-download', cwd, SHELF_UPLOAD_DIR_REL, SHELF_UPLOAD_GITIGNORE_REL,
        paths.basename(target), `.download-${randomUUID()}`, String(bytes.length)],
      existingConnectionOnly: true,
    });
    const cancel = () => {
      child.stdin.destroy();
      child.kill();
    };
    signal.addEventListener('abort', cancel, { once: true });
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.on('error', () => child.kill());
    child.on('error', reject);
    child.on('close', code => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else reject(new Error('Connector could not save browser download'));
    });
    child.stdin.end(bytes);
  });
  return target;
}
