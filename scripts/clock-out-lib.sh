# shellcheck shell=bash
# Helpers of scripts/clock-out.sh, which sources this file; they use its variables (state, night, logs, the pids).

readonly NIGHT_NAME='^[a-z0-9][a-z0-9-]{0,63}$'
readonly ASSIGNMENT='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$'
readonly KILL_GRACE_US=10000000
readonly DRILL_END_US=30000000
readonly TICK=0.2
readonly TIME_LIMIT='night.maxHours plus supervisor.graceMinutes have passed since the first crew start'

die() {
  echo "clock-out: $1" >&2
  exit "${2:-2}"
}

# Runs git with nothing of this environment but HOME and PATH, so no secret reaches it.
git_clean() { env -i HOME="$HOME" PATH="$PATH" LC_ALL=C git "$@"; }

iso() { date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }

# One line of what the supervisor did: stdout, and supervisor.log once the night folder exists. Never a path or secret.
say() {
  local line
  line="$(iso) supervisor: $*"
  printf '%s\n' "$line" || true
  if [[ -d "$night" ]]; then printf '%s\n' "$line" >>"$night/supervisor.log"; fi
}

# Sets NOW to the time in microseconds.
now_us() { NOW="${EPOCHREALTIME/./}"; }

# A process that runs and is no zombie.
alive() {
  local stat
  [[ -n "$1" ]] && kill -0 "$1" 2>/dev/null || return 1
  { stat="$(<"/proc/$1/stat")"; } 2>/dev/null || return 1
  stat="${stat##*) }"
  [[ "${stat:0:1}" != Z ]]
}

# Ends the given processes: SIGTERM, SIGKILL after 10 s, then reaps them.
end_children() {
  local pid deadline pids=()
  for pid in "$@"; do
    if alive "$pid"; then
      kill -TERM "$pid" 2>/dev/null || true
      pids+=("$pid")
    fi
  done
  now_us
  deadline=$((NOW + KILL_GRACE_US))
  for pid in ${pids[@]+"${pids[@]}"}; do
    while alive "$pid"; do
      now_us
      if ((NOW >= deadline)); then
        kill -KILL "$pid" 2>/dev/null || true
        break
      fi
      sleep "$TICK"
    done
  done
  for pid in "$@"; do
    if [[ -n "$pid" ]]; then wait "$pid" 2>/dev/null || true; fi
  done
}

# Runs "$@" as a child the signal handler can end; returns its exit status.
run_child() {
  local rc=0
  "$@" &
  child_pid=$!
  wait "$child_pid" || rc=$?
  child_pid=''
  return "$rc"
}

pause() { run_child sleep "$1"; }

# `killed by SIGKILL` or `exit code 1` for the wait status $1.
how_it_ended() {
  if (($1 > 128)); then
    printf 'killed by SIG%s' "$(kill -l "$1" 2>/dev/null || echo "$(($1 - 128))")"
  else
    printf 'exit code %s' "$1"
  fi
}

# Prints the values the script needs from config file $1, one per line (see the list at the end); state root $2,
# worktree $3. Problems go to stderr.
read_config() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const [file, state, cwd] = process.argv.slice(1);
    const num = (v, what) => {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${what} is not a number of at least 0`);
      return v;
    };
    const count = (v, what) => {
      if (!Number.isInteger(v) || v < 1) throw new Error(`${what} is not a whole number of at least 1`);
      return v;
    };
    const name = (v, what) => {
      if (typeof v !== "string" || !/^[A-Za-z_]\w*$/.test(v)) throw new Error(`${what} is not a variable name`);
      return v;
    };
    const us = (seconds) => String(Math.round(seconds * 1e6));
    try {
      const c = JSON.parse(fs.readFileSync(file, "utf8"));
      const s = c.supervisor ?? {};
      // The stop file as the crew finds it (inState): below paths.state it follows the state root.
      const own = path.normalize(c.stopFile);
      const root = path.normalize(c.paths.state).replace(/[/\\]+$/, "");
      let stop = path.resolve(cwd, c.stopFile);
      if (own === root) stop = state;
      else if (own.startsWith(root + path.sep)) stop = path.join(state, own.slice(root.length + 1));
      const restart = num(s.restartDelaySeconds, "supervisor.restartDelaySeconds");
      const quickDelay = num(s.quickFailureDelaySeconds, "supervisor.quickFailureDelaySeconds");
      const limit = num(c.night.maxHours, "night.maxHours") * 3600 + num(s.graceMinutes, "supervisor.graceMinutes") * 60;
      const lines = [
        name(c.models.tirion.keyEnv, "models.tirion.keyEnv"),
        name(c.sonar.tokenEnv, "sonar.tokenEnv"),
        stop,
        String(restart),
        us(restart),
        String(count(s.readyAttempts, "supervisor.readyAttempts")),
        String(num(s.readyDelaySeconds, "supervisor.readyDelaySeconds")),
        us(num(s.quickFailureSeconds, "supervisor.quickFailureSeconds")),
        String(count(s.quickFailures, "supervisor.quickFailures")),
        String(quickDelay),
        us(quickDelay),
        us(limit),
      ];
      for (const line of lines) console.log(line.replaceAll(/[\r\n]/g, ""));
    } catch (error) {
      console.error(`clock-out: the configuration cannot be used: ${error.message}`);
      process.exit(1);
    }
  ' "$1" "$2" "$3"
}

# Writes SHA256SUMS: every regular file of the night folder but itself, the end file $1 with the content of file $2.
write_sums() {
  local tmp="$logs/SHA256SUMS.tmp" path file sum
  : >"$tmp"
  while IFS= read -r -d '' path; do
    file="$night/$path"
    if [[ "$path" == "$1" ]]; then file="$2"; fi
    sum="$(sha256sum <"$file")"
    printf '%s  %s\n' "${sum%% *}" "$path" >>"$tmp"
  done < <({ (cd "$night" && find . -type f ! -path ./SHA256SUMS -printf '%P\0'); printf '%s\0' "$1"; } | sort -z -u)
  mv -f "$tmp" "$night/SHA256SUMS"
}

# Sets secret_value to the last non-empty assignment of variable $1 in secrets.env, then model.env; read, never run.
secret_from_files() {
  local file line value
  secret_value=''
  for file in "$state/secrets.env" "$state/model.env"; do
    [[ -r "$file" ]] || continue
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ "$line" =~ $ASSIGNMENT && "${BASH_REMATCH[2]}" == "$1" ]] || continue
      value="${BASH_REMATCH[3]%$'\r'}"
      value="${value#"${value%%[![:space:]]*}"}"
      value="${value%"${value##*[![:space:]]}"}"
      if [[ ${#value} -ge 2 && ("$value" == \"*\" || "$value" == \'*\') ]]; then value="${value:1:${#value}-2}"; fi
      if [[ -n "$value" ]]; then secret_value="$value"; fi
    done <"$file"
  done
}
