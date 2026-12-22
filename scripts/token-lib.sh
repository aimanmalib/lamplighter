# shellcheck shell=bash
# Sourced by scripts/push.sh and scripts/sonar-visibility.sh.

# load_token_from_file <variable name> <secrets file>
# When the variable is empty and the file exists, sets it (in the caller's shell, not exported) to the value of the
# last `<name>=<value>` or `export <name>=<value>` line of the file, without quotes. Prints and executes nothing.
load_token_from_file() {
  local _tl_name="$1" _tl_file="$2" _tl_line _tl_value
  if [[ -z "${!_tl_name:-}" && -n "$_tl_file" && -f "$_tl_file" ]]; then
    while IFS= read -r _tl_line || [[ -n "$_tl_line" ]]; do
      _tl_line="${_tl_line#export }"
      if [[ "$_tl_line" == "$_tl_name="* ]]; then
        _tl_value="${_tl_line#*=}"
        _tl_value="${_tl_value%$'\r'}"
        if [[ "$_tl_value" == \"*\" || "$_tl_value" == \'*\' ]]; then
          _tl_value="${_tl_value:1:${#_tl_value}-2}"
        fi
        printf -v "$_tl_name" '%s' "$_tl_value"
      fi
    done <"$_tl_file"
  fi
}
