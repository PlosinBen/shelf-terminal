# --rcfile runs after Bash enters interactive mode. Load the login startup
# files before installing hooks so their PROMPT_COMMAND assignments survive.
if [ -r /etc/profile ]; then . /etc/profile; fi
for __shelf_profile in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [ -r "$__shelf_profile" ]; then
    . "$__shelf_profile"
    break
  fi
done
if [ ! -r "$__shelf_profile" ] && [ -r ~/.bashrc ]; then . ~/.bashrc; fi
unset __shelf_profile

__shelf_terminal_host=$SHELF_TERMINAL_HOST
__shelf_terminal_id=$SHELF_TERMINAL_ID
unset SHELF_TERMINAL_HOST SHELF_TERMINAL_ID

__shelf_prompt_prefix=$'\e]133;A;aid='"$__shelf_terminal_id"$'\a'
__shelf_prompt_start=''
__shelf_prompt_suffix='\[\e]133;B;aid='"$__shelf_terminal_id"'\a\]'
__shelf_command_start=$'\e]133;C;aid='"$__shelf_terminal_id"$'\a'

__shelf_prompt_begin() {
  local __shelf_status=$?
  if (( __shelf_initializing )); then
    __shelf_initializing=0
    __shelf_terminal_init
  fi
  (( __shelf_integrate )) || return "$__shelf_status"
  if (( __shelf_ps0_supported )); then
    builtin printf '\033]133;D;%s;aid=%s\007' "$__shelf_status" "$__shelf_terminal_id"
  else
    builtin printf '\033]133;D;aid=%s\007' "$__shelf_terminal_id"
  fi
  return "$__shelf_status"
}

__shelf_prompt_end() {
  local __shelf_status=$?
  (( __shelf_integrate )) || return "$__shelf_status"
  local __shelf_prompt="${PS1#"$__shelf_prompt_start"}"
  __shelf_prompt_start='\['"$__shelf_prompt_prefix$(__shelf_cwd_sequence)"'\]'
  PS1="$__shelf_prompt_start${__shelf_prompt%"$__shelf_prompt_suffix"}$__shelf_prompt_suffix"
  if (( __shelf_ps0_supported )); then
    PS0="${PS0%"$__shelf_command_start"}$__shelf_command_start"
  fi
  return "$__shelf_status"
}

__shelf_terminal_init() {
  local __shelf_directive __shelf_status __shelf_token
  __shelf_token=$SHELF_INIT_RUNNER_READY
  HISTFILE=$SHELF_HISTORY_FILE
  builtin history -c
  builtin history -r "$HISTFILE" || __shelf_token=$SHELF_INIT_RUNNER_UNCONFIRMED
  builtin printf '\033]6973;terminal-init;1;%s\007' "$__shelf_token"
  IFS= read -r __shelf_directive

  if [[ "$__shelf_directive" == ": __SHELF_INIT_DIRECTIVE__ ${SHELF_INIT_NONCE} normal" ]]; then
    if [[ -n $SHELF_INIT_SCRIPT ]]; then
      builtin eval -- "$SHELF_INIT_SCRIPT"
      __shelf_status=$?
      case $__shelf_status in
        0) __shelf_token=$SHELF_INIT_SCRIPT_SUCCESS ;;
        130) __shelf_token=$SHELF_INIT_SCRIPT_CANCELLED ;;
        *) __shelf_token=$SHELF_INIT_SCRIPT_FAILURE ;;
      esac
      builtin printf '\033]6973;terminal-init;1;%s\007' "$__shelf_token"
    fi
  else
    __shelf_integrate=0
  fi
  unset SHELF_INIT_NONCE SHELF_INIT_RUNNER_READY SHELF_INIT_RUNNER_UNCONFIRMED
  unset SHELF_INIT_SCRIPT SHELF_INIT_SCRIPT_SUCCESS SHELF_INIT_SCRIPT_FAILURE SHELF_INIT_SCRIPT_CANCELLED
  unset SHELF_HISTORY_FILE
}

__shelf_initializing=1
__shelf_integrate=1
case "${TMUX:-}:$TERM" in :tmux*|:screen*|?*:*) __shelf_integrate=0 ;; esac
__shelf_ps0_supported=0
if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
  __shelf_ps0_supported=1
fi
# Before Bash 5.1 only element zero of an array is executed.
if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == 'declare -a '* ]] &&
  (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
  PROMPT_COMMAND=(__shelf_prompt_begin "${PROMPT_COMMAND[@]}" __shelf_prompt_end)
else
  PROMPT_COMMAND="__shelf_prompt_begin"$'\n'"${PROMPT_COMMAND[0]}"$'\n'"__shelf_prompt_end"
fi
