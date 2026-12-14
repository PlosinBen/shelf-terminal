import posixCwd from './posix-cwd.sh?raw';
import bashRc from './bash-rc.sh?raw';
import { BASH_SHIM_VERSION } from './shim-versions';
import { installShellShim, type ShellShimRuntime } from './install-shell-shim';
import { RUNNER_KIND } from './selector';

const BASH_SHIM_MARKER = `shelf-bash-shim-${BASH_SHIM_VERSION}`;
export const BASH_SHIM_CONTENT = ['# ' + BASH_SHIM_MARKER, posixCwd, bashRc].join('\n');

export function installBashShim(runtime: ShellShimRuntime, home: string, shimPath: string): Promise<void> {
  return installShellShim(runtime, home, shimPath, {
    kind: RUNNER_KIND.bash, version: BASH_SHIM_VERSION, marker: BASH_SHIM_MARKER, content: BASH_SHIM_CONTENT,
  });
}
