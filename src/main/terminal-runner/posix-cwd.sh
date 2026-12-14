# Encode the shell's native bytes. A C locale makes indexing byte-based.
__shelf_cwd_sequence() {
  local LC_ALL=C __shelf_byte __shelf_encoded='' __shelf_index
  [ -n "$__shelf_terminal_host" ] || return 0
  [ "${#PWD}" -le 4096 ] || return 0
  for ((__shelf_index=0; __shelf_index<${#PWD}; __shelf_index++)); do
    __shelf_byte="${PWD:__shelf_index:1}"
    case "$__shelf_byte" in
      [a-zA-Z0-9._~/-]) ;;
      *) builtin printf -v __shelf_byte '%%%02X' "'$__shelf_byte" ;;
    esac
    __shelf_encoded="$__shelf_encoded$__shelf_byte"
  done
  builtin printf '\033]7;file://%s%s\007' "$__shelf_terminal_host" "$__shelf_encoded"
}
