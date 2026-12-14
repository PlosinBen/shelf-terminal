function __shelf_terminal_preexec() {
  __shelf_command_running=1
  builtin printf '\033]133;C;aid=%s\007' "$__shelf_terminal_id"
}

function __shelf_terminal_precmd() {
  local __shelf_status=$?
  if (( __shelf_command_running )); then
    builtin printf '\033]133;D;%s;aid=%s\007' "$__shelf_status" "$__shelf_terminal_id"
    __shelf_command_running=0
  else
    builtin printf '\033]133;D;aid=%s\007' "$__shelf_terminal_id"
  fi
  local __shelf_prompt="${PROMPT#"$__shelf_prompt_start"}"
  local __shelf_cwd=$(__shelf_cwd_sequence)
  __shelf_prompt_start=$'%{\e]133;A;aid='"$__shelf_terminal_id"$'\a'"${__shelf_cwd//\%/%%}"'%}'
  PROMPT="$__shelf_prompt_start${__shelf_prompt%"$__shelf_prompt_end"}$__shelf_prompt_end"
  return 0
}

function __shelf_install_integration() {
  [[ -o prompt_percent && -z ${TMUX:-} && $TERM != tmux* && $TERM != screen* ]] || return 0
  typeset -g __shelf_command_running=0
  typeset -g __shelf_prompt_start='' __shelf_prompt_end=$'%{\e]133;B;aid='"$__shelf_terminal_id"$'\a%}'
  add-zsh-hook preexec __shelf_terminal_preexec
  add-zsh-hook precmd __shelf_terminal_precmd
  # The first prompt is already in precmd. Some zsh versions defer new hooks
  # until the next prompt, so emit its cwd and delimiters here.
  __shelf_terminal_precmd
}
