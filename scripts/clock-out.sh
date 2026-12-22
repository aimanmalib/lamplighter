#!/usr/bin/env bash
# Clock out: start night <tag> from the commit of tag <tag>, keep its crew alive until the night is over, then seal it.
# Cron starts it in the evening, for example: env -i HOME="$HOME" PATH=/usr/bin:/bin scripts/clock-out.sh <tag>
# Exit codes: 0 the night is FINISHED (now or before), 1 it ended FAILED now, 2 refused (usage, Node, lock, a FAILED
# night, a stop file, the worktree), 143/130 stopped by SIGTERM/SIGINT: the same command continues the night.
#
# Bash reads a script while it runs it, and this one runs for hours from a repository where people keep working. So
# everything lies in functions and the last line calls main: the whole file is parsed before anything runs, and a
# changed file on disk does not change the running night.

check_args() {
  if [[ $# -ne 1 || ! "$1" =~ $NIGHT_NAME ]]; then
    die 'usage: clock-out.sh <tag>   (<tag> names the night: 1 to 64 of a-z, 0-9 and -, starting with a letter or digit)'
  fi
  tag="$1"
  case "$tag" in
    logs | tirion | run-*) die "the night name $tag is reserved" ;;
  esac
}

find_state() {
  : "${HOME:?HOME must be set}"
  state="${LAMPLIGHTER_STATE:-$HOME/.local/state/lamplighter}"
  mkdir -p "$state"
  state="$(cd "$state" && pwd -P)"
  export LAMPLIGHTER_STATE="$state"
  night="$state/$tag"
  run="$state/run-$tag"
  logs="$state/logs/$tag"
}

# Node 22: LAMPLIGHTER_NODE_BIN, else the highest v22 of nvm.
find_node() {
  local dir version major node_bin="${LAMPLIGHTER_NODE_BIN:-}"
  if [[ -z "$node_bin" ]]; then
    for dir in "$HOME"/.nvm/versions/node/v22.*/bin; do
      if [[ -d "$dir" ]]; then node_bin="$(printf '%s\n%s\n' "$node_bin" "$dir" | sort -V | tail -n 1)"; fi
    done
  fi
  [[ -n "$node_bin" && -x "$node_bin/node" ]] || die 'no Node 22: set LAMPLIGHTER_NODE_BIN or install a v22 with nvm'
  export PATH="$node_bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
  # node --version prints v22.x.y and starts no engine.
  version="$(node --version 2>/dev/null || true)"
  major="${version#v}"
  major="${major%%.*}"
  [[ "$major" == 22 ]] || die "node reports major version ${major:-none}; 22 is needed"
}

# One supervisor per night: the lock lives on descriptor 9, which every child inherits.
take_night() {
  exec 9>>"$state/$tag.lock"
  flock -n 9 || die "another supervisor runs night $tag"

  repo="$(git_clean -C "$script_dir" rev-parse --show-toplevel 2>/dev/null)" || die 'the script does not lie in a git repository'
  commit="$(git_clean -C "$repo" rev-parse --verify --quiet "refs/tags/$tag^{commit}")" || die "there is no tag $tag"

  if [[ -f "$night/FINISHED" ]]; then
    echo "clock-out: night $tag is finished already; nothing to do"
    exit 0
  fi
  [[ ! -f "$night/FAILED" ]] || die "night $tag failed; a failed night is kept as it is and never continued"

  renice -n 10 -p "$$" >/dev/null 2>&1 || true
  ionice -c3 -p "$$" >/dev/null 2>&1 || true
  mkdir -p "$logs"
}

on_signal() {
  trap '' TERM INT
  say "stopped by SIG$1: the crew and the drill are ended; the same command continues the night"
  end_children "$crew_pid" "$drill_pid" "$child_pid"
  exit "$2"
}

set_traps() {
  crew_pid=''
  drill_pid=''
  child_pid=''
  trap 'on_signal TERM 143' TERM
  trap 'on_signal INT 130' INT
  trap 'end_children "$crew_pid" "$drill_pid" "$child_pid"' EXIT
}

# --- The worktree of the tag -----------------------------------------------------------------------------------------
enter_worktree() {
  local top head
  if [[ -e "$run" ]]; then
    top="$(git_clean -C "$run" rev-parse --show-toplevel 2>/dev/null || true)"
    head="$(git_clean -C "$run" rev-parse HEAD 2>/dev/null || true)"
    [[ "$top" == "$run" && "$head" == "$commit" ]] || die "the worktree run-$tag is not at the commit of tag $tag"
  else
    git_clean -C "$repo" worktree prune >>"$logs/setup.log" 2>&1 || true
    git_clean -C "$repo" worktree add --detach "$run" "$commit" >>"$logs/setup.log" 2>&1 || die 'git worktree add failed; see the setup log'
  fi
  cd "$run"
}

# --- The configuration: a running night uses only its own copy -------------------------------------------------------
read_night_config() {
  local values
  new_night=0
  if [[ -f "$night/config.json" ]]; then
    config="$night/config.json"
  elif [[ -n "${LAMPLIGHTER_CONFIG:-}" ]]; then
    new_night=1
    config="$LAMPLIGHTER_CONFIG"
    [[ "$config" == /* ]] || config="$OLDPWD/$config"
  else
    new_night=1
    config="$run/lamplighter.config.json"
  fi
  values="$(read_config "$config" "$state" "$run" 2>>"$logs/setup.log")" || values=''
  mapfile -t cfg <<<"$values"
  if ((new_night)) && [[ ${#cfg[@]} -ne 12 ]]; then die 'the configuration cannot be used; see the setup log'; fi
  key_env="${cfg[0]:-}"
  token_env="${cfg[1]:-}"
  stop_file="${cfg[2]:-}"
  restart_delay="${cfg[3]:-}"
  restart_us="${cfg[4]:-0}"
  ready_attempts="${cfg[5]:-1}"
  ready_delay="${cfg[6]:-}"
  quick_us="${cfg[7]:-0}"
  quick_failures="${cfg[8]:-1}"
  quick_delay="${cfg[9]:-}"
  quick_delay_us="${cfg[10]:-0}"
  limit_us="${cfg[11]:-0}"

  if ((new_night)) && [[ -e "$stop_file" ]]; then
    die "a stop file is there before night $tag started; the crew would stop at once. Remove it and start again"
  fi

  crew_starts=0
  if [[ -f "$logs/crew-starts" ]]; then crew_starts="$(<"$logs/crew-starts")"; fi
  [[ "$crew_starts" =~ ^[0-9]+$ ]] || crew_starts=0
  outcome=''
}

# Waits at most 30 s for the drill to end by itself, then ends it.
finish_drill() {
  local until
  [[ -n "$drill_pid" ]] || return 0
  now_us
  until=$((NOW + DRILL_END_US))
  while alive "$drill_pid"; do
    now_us
    if ((NOW >= until)); then
      say 'the drill still runs 30 s after the crew ended: ending it'
      end_children "$drill_pid"
      drill_pid=''
      return 0
    fi
    sleep "$TICK"
  done
  drill_ended
}

# Seals the night: $1 is finished or failed, $2 the reason of a failure. FINISHED or FAILED is put in place last.
end_night() {
  local name=FINISHED code=0 tmp
  if [[ "$1" == failed ]]; then
    name=FAILED
    code=1
  fi
  finish_drill
  mkdir -p "$night"
  tmp="$logs/$name.tmp"
  {
    printf 'night: %s\ncommit: %s\nended: %s\ncrew starts: %s\n' "$tag" "$commit" "$(iso)" "$crew_starts"
    if [[ "$1" == failed ]]; then printf 'reason: %s\n' "$2"; fi
  } >"$tmp"
  if [[ "$1" == failed ]]; then say "night $tag failed: $2"; else say "night $tag finished"; fi
  write_sums "$name" "$tmp"
  mv -f "$tmp" "$night/$name"
  echo "clock-out: night $tag sealed with $name and SHA256SUMS"
  if [[ -f "$state/on-end" && -x "$state/on-end" ]]; then
    "$state/on-end" "$1" "$tag" </dev/null >>"$logs/setup.log" 2>&1 || true
  fi
  exit "$code"
}

setup_failed() {
  if [[ -d "$night" ]]; then end_night failed "$1"; fi
  die "$1"
}

open_night() {
  [[ ${#cfg[@]} -eq 12 ]] || setup_failed 'the configuration of the night cannot be used'
  if ((new_night)); then
    mkdir -p "$night"
    cp "$config" "$logs/config.json.tmp"
    mv -f "$logs/config.json.tmp" "$night/config.json"
    say "night $tag starts from commit ${commit:0:12}"
  else
    say "night $tag continues from commit ${commit:0:12}"
  fi
  export LAMPLIGHTER_CONFIG="$night/config.json"
}

# The secrets: only ready and the crew get them, never on a command line. A value in the environment wins.
read_secrets() {
  model_key="${!key_env:-}"
  sonar_token="${!token_env:-}"
  unset "$key_env" "$token_env"
  if [[ -z "$model_key" ]]; then
    secret_from_files "$key_env"
    model_key="$secret_value"
  fi
  if [[ -z "$sonar_token" ]]; then
    secret_from_files "$token_env"
    sonar_token="$secret_value"
  fi
  secret_value=''
}

# Runs "$@" with both secrets in its environment.
with_secrets() {
  if [[ -n "$model_key" ]]; then export "$key_env=$model_key"; fi
  if [[ -n "$sonar_token" ]]; then export "$token_env=$sonar_token"; fi
  exec "$@"
}

# --- Install and build, once per commit ------------------------------------------------------------------------------
build_commit() {
  local attempt=1
  if [[ -f "$logs/built" && "$(<"$logs/built")" == "$commit" ]]; then
    say "commit ${commit:0:12} is built already"
    return 0
  fi
  until run_child npm ci --no-audit --no-fund >>"$logs/setup.log" 2>&1; do
    if ((attempt >= ready_attempts)); then setup_failed "npm ci failed $attempt times"; fi
    say "npm ci failed (attempt $attempt of $ready_attempts); trying again in $ready_delay s"
    pause "$ready_delay"
    attempt=$((attempt + 1))
  done
  run_child npm run -s build >>"$logs/setup.log" 2>&1 || setup_failed 'npm run build failed'
  printf '%s\n' "$commit" >"$logs/built"
  say "installed and built commit ${commit:0:12}"
}

# --- Ready -----------------------------------------------------------------------------------------------------------
wait_ready() {
  local attempt=1 rc
  while :; do
    rc=0
    run_child with_secrets node dist/cli.js ready >>"$logs/setup.log" 2>&1 || rc=$?
    if ((rc == 0)); then break; fi
    if ((rc == 2)); then setup_failed 'ready: the configuration is not ready for a night'; fi
    if ((attempt >= ready_attempts)); then setup_failed "ready failed $attempt times"; fi
    say "ready failed (attempt $attempt of $ready_attempts); trying again in $ready_delay s"
    pause "$ready_delay"
    attempt=$((attempt + 1))
  done
  say 'ready: everything the crew needs answers'
}

# --- Supervising -----------------------------------------------------------------------------------------------------
start_crew() {
  now_us
  crew_starts=$((crew_starts + 1))
  printf '%s\n' "$crew_starts" >"$logs/crew-starts"
  if ((deadline == 0)); then
    printf '%s\n' "$NOW" >"$logs/first-start"
    deadline=$((NOW + limit_us))
  fi
  crew_started=$NOW
  term_at=0
  killed=0
  with_secrets node dist/cli.js night "$tag" >>"$logs/crew.out" 2>&1 &
  crew_pid=$!
  say "crew started (start $crew_starts)"
}

crew_ended() {
  local rc=0 ran wait_s=$restart_delay wait_us=$restart_us
  wait "$crew_pid" || rc=$?
  crew_pid=''
  now_us
  ran=$((NOW - crew_started))
  say "crew ended: $(how_it_ended "$rc") after $(((ran + 500000) / 1000000)) s"
  if ((rc != 0 && term_at > 0)); then
    outcome=failed
    reason="$TIME_LIMIT"
  elif ((rc == 0)); then
    outcome=finished
  elif ((rc == 2)); then
    outcome=failed
    reason='the crew ended with exit code 2: it is not started again'
  else
    # Quick failures count ends by an exit code only; a longer run or a signal starts the count again.
    if ((rc <= 128 && ran < quick_us)); then quick=$((quick + 1)); else quick=0; fi
    if ((quick >= quick_failures)); then
      wait_s=$quick_delay
      wait_us=$quick_delay_us
    fi
    crew_next=$((NOW + wait_us))
    say "starting it again in $wait_s s"
  fi
}

start_drill() {
  now_us
  drill_started=$NOW
  node dist/cli.js drill "$tag" >>"$logs/drill.out" 2>&1 &
  drill_pid=$!
  say 'drill started'
}

drill_ended() {
  local rc=0
  wait "$drill_pid" || rc=$?
  drill_pid=''
  now_us
  say "drill ended: $(how_it_ended "$rc") after $(((NOW - drill_started + 500000) / 1000000)) s"
  if ((rc == 0 || rc == 2)); then
    drill_wanted=0
  elif [[ -z "$outcome" ]]; then
    drill_next=$((NOW + restart_us))
    say "starting the drill again in $restart_delay s"
  fi
}

# The time limit: a running crew gets SIGTERM, 10 s later SIGKILL; an ended one is not started again.
check_deadline() {
  ((deadline > 0)) || return 0
  now_us
  ((NOW >= deadline)) || return 0
  if [[ -z "$crew_pid" ]]; then
    outcome=failed
    reason="$TIME_LIMIT"
  elif ((term_at == 0)); then
    say 'the time limit has passed: ending the crew (SIGTERM, SIGKILL 10 s later)'
    kill -TERM "$crew_pid" 2>/dev/null || true
    term_at=$NOW
  elif ((killed == 0 && NOW - term_at >= KILL_GRACE_US)); then
    kill -KILL "$crew_pid" 2>/dev/null || true
    killed=1
  fi
}

supervise() {
  local first
  deadline=0
  if [[ -f "$logs/first-start" ]]; then
    first="$(<"$logs/first-start")"
    if [[ "$first" =~ ^[0-9]+$ ]]; then deadline=$((first + limit_us)); fi
  fi
  outcome=''
  reason=''
  crew_next=0
  crew_started=0
  term_at=0
  killed=0
  quick=0
  drill_next=0
  drill_wanted=1
  drill_started=0
  while [[ -z "$outcome" ]]; do
    if [[ -n "$crew_pid" ]] && ! alive "$crew_pid"; then crew_ended; fi
    if [[ -n "$drill_pid" ]] && ! alive "$drill_pid"; then drill_ended; fi
    if [[ -z "$outcome" ]]; then check_deadline; fi
    if [[ -n "$outcome" ]]; then break; fi
    now_us
    if [[ -z "$crew_pid" ]] && ((NOW >= crew_next)); then start_crew; fi
    if [[ -z "$drill_pid" ]] && ((drill_wanted && NOW >= drill_next)); then start_drill; fi
    sleep "$TICK"
  done
}

main() {
  set -euo pipefail
  export LC_ALL=C
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
  # shellcheck source=scripts/clock-out-lib.sh
  source "$script_dir/clock-out-lib.sh"
  check_args "$@"
  find_state
  find_node
  take_night
  set_traps
  enter_worktree
  read_night_config
  open_night
  read_secrets
  build_commit
  wait_ready
  supervise
  end_night "$outcome" "$reason"
}

main "$@"; exit
