import posixCwd from './posix-cwd.sh?raw';
import zshIntegration from './zsh-integration.zsh?raw';
import { ZSH_SHIM_VERSION } from './shim-versions';
import { installShellShim, type ShellShimRuntime } from './install-shell-shim';
import { RUNNER_KIND } from './selector';

export const ZSH_SHIM_VERSION_MARKER = `shelf-zsh-shim-${ZSH_SHIM_VERSION}`;

export const ZSH_SHIM_CONTENT = [
  '# ' + ZSH_SHIM_VERSION_MARKER,
  'if [[ -n ${SHELF_ORIGINAL_ZDOTDIR:-} ]]; then',
  '  export ZDOTDIR="$SHELF_ORIGINAL_ZDOTDIR"',
  '  [[ -r "$ZDOTDIR/.zshenv" ]] && source "$ZDOTDIR/.zshenv"',
  'else',
  '  unset ZDOTDIR',
  '  [[ -r "$HOME/.zshenv" ]] && source "$HOME/.zshenv"',
  'fi',
  'unset SHELF_ORIGINAL_ZDOTDIR',
  '__shelf_terminal_host=$SHELF_TERMINAL_HOST',
  '__shelf_terminal_id=$SHELF_TERMINAL_ID',
  'unset SHELF_TERMINAL_HOST SHELF_TERMINAL_ID',
  posixCwd,
  zshIntegration,
  '',
  'autoload -Uz add-zsh-hook',
  'function __shelf_terminal_init() {',
  '  add-zsh-hook -d precmd __shelf_terminal_init',
  '  local __shelf_runner_token="$SHELF_INIT_RUNNER_READY"',
  '  if [[ -z "$SHELF_HISTORY_FILE" ]] || ! builtin fc -p "$SHELF_HISTORY_FILE" || [[ "$HISTFILE" != "$SHELF_HISTORY_FILE" ]]; then',
  '    __shelf_runner_token="$SHELF_INIT_RUNNER_UNCONFIRMED"',
  '  fi',
  '  (( HISTSIZE > 0 )) || HISTSIZE=10000',
  '  (( SAVEHIST > 0 )) || SAVEHIST=10000',
  "  builtin printf '\\033]6973;terminal-init;1;%s\\007' \"$__shelf_runner_token\"",
  '',
  '  local __shelf_directive',
  '  IFS= read -r __shelf_directive',
  '  if [[ "$__shelf_directive" == ": __SHELF_INIT_DIRECTIVE__ ${SHELF_INIT_NONCE} normal" && -n "$SHELF_INIT_SCRIPT" ]]; then',
  '    builtin eval -- "$SHELF_INIT_SCRIPT"',
  '    local __shelf_status=$?',
  '    if (( __shelf_status == 0 )); then',
  "      builtin printf '\\033]6973;terminal-init;1;%s\\007' \"$SHELF_INIT_SCRIPT_SUCCESS\"",
  '    elif (( __shelf_status == 130 )); then',
  "      builtin printf '\\033]6973;terminal-init;1;%s\\007' \"$SHELF_INIT_SCRIPT_CANCELLED\"",
  '    else',
  "      builtin printf '\\033]6973;terminal-init;1;%s\\007' \"$SHELF_INIT_SCRIPT_FAILURE\"",
  '    fi',
  '  fi',
  '',
  '  if [[ "$__shelf_directive" == ": __SHELF_INIT_DIRECTIVE__ ${SHELF_INIT_NONCE} normal" ]]; then',
  '    __shelf_install_integration',
  '  fi',
  '  unset SHELF_INIT_NONCE SHELF_INIT_RUNNER_READY SHELF_INIT_RUNNER_UNCONFIRMED',
  '  unset SHELF_INIT_SCRIPT SHELF_INIT_SCRIPT_SUCCESS SHELF_INIT_SCRIPT_FAILURE SHELF_INIT_SCRIPT_CANCELLED',
  '  unset SHELF_HISTORY_FILE __shelf_runner_token __shelf_directive __shelf_status',
  '  unfunction __shelf_terminal_init',
  '}',
  'add-zsh-hook precmd __shelf_terminal_init',
  '',
].join('\n');

export function installZshShim(runtime: ShellShimRuntime, home: string, shimPath: string): Promise<void> {
  return installShellShim(runtime, home, shimPath, {
    kind: RUNNER_KIND.zsh, version: ZSH_SHIM_VERSION, marker: ZSH_SHIM_VERSION_MARKER, content: ZSH_SHIM_CONTENT,
  });
}
