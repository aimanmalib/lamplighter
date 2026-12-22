#!/usr/bin/env bash
# Opens each SonarQube project once its own GitHub repository is public, then checks as an anonymous visitor that the
# quality gates can be read and are green, so the README's SonarQube links work without an account.
# A scheduler runs it every five minutes, for example: env -i HOME="$HOME" PATH=/usr/bin:/bin scripts/sonar-visibility.sh
# Usage: sonar-visibility.sh [--late-after <minutes>] [<owner/name>=<SonarQube project key> ...]
# Without pairs: the crew (origin, sonar-project.properties) and the target (target.repo, target.sonarProject).
# Exit codes: 0 done, 1 a request failed (the other pairs still ran), 2 refused (arguments, config, token).
# State folder (LAMPLIGHTER_STATE, else ~/.local/state/lamplighter): sonar-public.since, sonar-public.ok,
# sonar-public.late and an optional executable hook on-visibility-late.
set -euo pipefail

readonly REPO_NAME='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
readonly PROJECT_KEY='^[A-Za-z0-9_.:-]+$'
readonly VAR_NAME='^[A-Za-z_][A-Za-z0-9_]*$'
readonly SECONDS_VALUE='^[0-9]{1,6}(\.[0-9]{1,3})?$'
readonly MINUTES='^[0-9]{1,6}$'
readonly EPOCH='^[0-9]{1,12}$'
readonly USAGE='usage: sonar-visibility.sh [--late-after <minutes>] [<owner/name>=<SonarQube project key> ...]'

repos=()
keys=()
problems=()
failed=0
any_public=0
all_public=1
token_value=''

die() {
  echo "sonar-visibility: $1" >&2
  exit 2
}

# request_failed <pair index> <request> <problem>: one line on stderr; the script exits 1 at the end.
request_failed() {
  echo "sonar-visibility: ${repos[$1]}=${keys[$1]}: $2 failed" >&2
  problems[$1]="$3"
  failed=1
}

add_pair() {
  local repo="${1%%=*}" key="${1#*=}"
  if [[ "$1" != *=* || ! "$repo" =~ $REPO_NAME || ! "$key" =~ $PROJECT_KEY ]]; then
    die "not an <owner/name>=<project key> pair: $1"
  fi
  repos+=("$repo")
  keys+=("$key")
  problems+=('')
}

parse_args() {
  late_after=20
  while (($# > 0)); do
    case "$1" in
      --late-after)
        (($# >= 2)) || die "--late-after needs a number of minutes ($USAGE)"
        late_after="$2"
        shift 2
        ;;
      -*) die "unknown option $1 ($USAGE)" ;;
      *)
        add_pair "$1"
        shift
        ;;
    esac
  done
  [[ "$late_after" =~ $MINUTES ]] || die "--late-after takes whole minutes, not $late_after"
  late_after=$((10#$late_after))
}

positive_seconds() {
  [[ "$1" =~ $SECONDS_VALUE && "$1" =~ [1-9] ]]
}

load_config() {
  local file="${LAMPLIGHTER_CONFIG:-lamplighter.config.json}" values cfg
  [[ -f "$file" ]] || die "config file $file not found"
  values="$(jq -r '[.sonar.host, .sonar.tokenEnv, .sonar.requestTimeoutSeconds, .github.command,
    .github.timeoutSeconds, .paths.secretsFile, .target.repo, .target.sonarProject]
    | .[] | (. // "") | tostring | gsub("[\r\n]"; "")' "$file" 2>/dev/null)" || die "config file $file is not usable JSON"
  mapfile -t cfg <<<"$values"
  host="${cfg[0]:-}"
  host="${host%/}"
  token_env="${cfg[1]:-}"
  request_timeout="${cfg[2]:-}"
  gh_command="${cfg[3]:-}"
  gh_timeout="${cfg[4]:-}"
  secrets_file="${cfg[5]:-}"
  target_repo="${cfg[6]:-}"
  target_project="${cfg[7]:-}"
  [[ "$host" == https://* || "$host" == http://* ]] || die 'sonar.host is not an http(s) URL'
  [[ "$token_env" =~ $VAR_NAME ]] || die 'sonar.tokenEnv is not a valid variable name'
  positive_seconds "$request_timeout" || die 'sonar.requestTimeoutSeconds is not a positive number of seconds'
  [[ -n "$gh_command" ]] || die 'github.command is empty'
  positive_seconds "$gh_timeout" || die 'github.timeoutSeconds is not a positive number of seconds'
}

# Sets crew_repo to the owner/name of an https or ssh GitHub URL. The URL is never printed: it may hold credentials.
origin_repo() {
  local url="$1"
  url="${url%/}"
  url="${url%.git}"
  if [[ "$url" == *://* ]]; then
    url="${url#*://}"
    url="${url#*/}"
  else
    url="${url#*:}"
  fi
  crew_repo="$url"
  [[ "$crew_repo" =~ $REPO_NAME ]] || die 'the origin remote is not an https or ssh GitHub URL'
}

# Sets crew_key to sonar.projectKey of sonar-project.properties.
properties_key() {
  local line
  crew_key=''
  [[ -f sonar-project.properties ]] || die 'sonar-project.properties is missing'
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" == sonar.projectKey=* ]]; then crew_key="${line#*=}"; fi
  done <sonar-project.properties
  [[ "$crew_key" =~ $PROJECT_KEY ]] || die 'sonar-project.properties has no usable sonar.projectKey'
}

default_pairs() {
  local origin
  origin="$(git remote get-url origin 2>/dev/null)" || die 'this repository has no origin remote'
  origin_repo "$origin"
  properties_key
  [[ "$target_repo" =~ $REPO_NAME ]] || die 'target.repo is not <owner/name>'
  [[ "$target_project" =~ $PROJECT_KEY ]] || die 'target.sonarProject is not a project key'
  add_pair "$crew_repo=$crew_key"
  add_pair "$target_repo=$target_project"
}

# The token stays in token_value, unexported: the named variable is unset so that gh and the hook never see it.
load_token() {
  load_token_from_file "$token_env" "$secrets_file"
  token_value="${!token_env:-}"
  if [[ "$token_env" != token_value ]]; then unset "$token_env"; fi
  [[ -n "$token_value" ]] || die "no SonarQube token: set $token_env or put it in paths.secretsFile"
  [[ "$token_value" != *[[:cntrl:]]* ]] || die "$token_env holds a control character"
  token_value="${token_value//\\/\\\\}"
  token_value="${token_value//\"/\\\"}"
}

find_state() {
  state="${LAMPLIGHTER_STATE:-}"
  if [[ -z "$state" ]]; then
    [[ -n "${HOME:-}" ]] || die 'neither LAMPLIGHTER_STATE nor HOME is set'
    state="$HOME/.local/state/lamplighter"
  fi
  mkdir -p "$state" 2>/dev/null || die 'the state folder cannot be created'
  since_file="$state/sonar-public.since"
  ok_file="$state/sonar-public.ok"
  late_file="$state/sonar-public.late"
}

# sonar_call <auth|anon> <api path and query> [curl options]: prints the body; fails on any error or HTTP error status.
# With auth the token reaches curl as a config file on standard input (-K -), never as an argument.
sonar_call() {
  local mode="$1" url="$host/$2"
  shift 2
  if [[ "$mode" == auth ]]; then
    printf 'header = "Authorization: Bearer %s"\n' "$token_value" |
      curl -q -K - --silent --fail --max-time "$request_timeout" "$@" "$url" 2>/dev/null
  else
    curl -q --silent --fail --max-time "$request_timeout" "$@" "$url" </dev/null 2>/dev/null
  fi
}

repo_visibility() {
  timeout "$gh_timeout" "$gh_command" api "repos/$1" --jq .visibility </dev/null 2>/dev/null
}

# json_field <jq path> <body>: prints the string at the path, nothing when it is absent or the body is not JSON.
json_field() {
  jq -r "$1 // empty" <<<"$2" 2>/dev/null || true
}

open_project() {
  local i="$1" key="${keys[$1]}" body visibility
  local show="GET api/components/show?component=$key"
  if ! body="$(sonar_call auth "api/components/show?component=$key")"; then
    request_failed "$i" "$show" 'SonarQube request failed'
    return 0
  fi
  visibility="$(json_field .component.visibility "$body")"
  case "$visibility" in
    public) ;;
    private)
      if sonar_call auth api/projects/update_visibility \
        --data-urlencode "project=$key" --data-urlencode visibility=public >/dev/null; then
        echo "$key: now public"
      else
        request_failed "$i" "POST api/projects/update_visibility project=$key" 'SonarQube request failed'
      fi
      ;;
    *) request_failed "$i" "$show (no visibility in the answer)" 'SonarQube request failed' ;;
  esac
}

check_pair() {
  local i="$1" visibility
  if ! visibility="$(repo_visibility "${repos[$i]}")"; then
    request_failed "$i" "$gh_command api repos/${repos[$i]}" 'GitHub request failed'
    all_public=0
  elif [[ "$visibility" != public ]]; then
    problems[i]='repository not public'
    all_public=0
  else
    any_public=1
    open_project "$i"
  fi
}

# write_atomically <file> <content>
write_atomically() {
  local tmp
  tmp="$(mktemp "$1.XXXXXX")"
  printf '%s' "$2" >"$tmp"
  mv -f "$tmp" "$1"
}

record_since() {
  [[ -f "$since_file" ]] && return 0
  ((any_public)) || return 1
  write_atomically "$since_file" "$(date +%s)"$'\n'
}

write_ok() {
  local content key
  [[ -f "$ok_file" ]] && return 0
  content="$(date -u +%Y-%m-%dT%H:%M:%SZ)"$'\n'
  for key in "${keys[@]}"; do content+="$key"$'\n'; done
  write_atomically "$ok_file" "$content"
  echo "SonarQube gates green and readable without an account: ${keys[*]}"
}

# Reads every gate WITHOUT the token. Any other status than OK removes sonar-public.ok; a failed request keeps it.
check_gates() {
  local i body status unread=0 red=()
  for i in "${!keys[@]}"; do
    local request="api/qualitygates/project_status?projectKey=${keys[i]}"
    body="$(sonar_call anon "$request")" || body=''
    status="$(json_field .projectStatus.status "$body")"
    if [[ -z "$status" ]]; then
      request_failed "$i" "anonymous GET $request" 'gate unreadable'
      unread=1
    elif [[ "$status" != OK ]]; then
      problems[i]="gate $status"
      red+=("${keys[i]}=$status")
    fi
  done
  if ((${#red[@]} > 0)); then
    rm -f "$ok_file"
    echo "SonarQube gate not green, no sonar-public.ok: ${red[*]}"
  elif ((unread == 0)); then
    write_ok
  fi
}

late_sentence() {
  local i joined list=()
  for i in "${!keys[@]}"; do
    if [[ -n "${problems[i]}" ]]; then list+=("${repos[i]}=${keys[i]} ${problems[i]}"); fi
  done
  ((${#list[@]} > 0)) || list=('gates not confirmed green')
  printf -v joined '%s; ' "${list[@]}"
  sentence="SonarQube is not open with a green gate $late_after minutes after a repository went public: ${joined%; }."
}

run_hook() {
  local hook="$state/on-visibility-late"
  if [[ -d "$hook" || ! -x "$hook" ]]; then
    echo "sonar-visibility: $sentence" >&2
    : >"$late_file"
  elif "$hook" "$sentence" </dev/null; then
    : >"$late_file"
  else
    echo "sonar-visibility: on-visibility-late failed; it runs again next time" >&2
  fi
}

check_late() {
  local since now
  [[ -f "$ok_file" || -f "$late_file" ]] && return 0
  since="$(<"$since_file")"
  since="${since%$'\n'}"
  if [[ ! "$since" =~ $EPOCH ]]; then
    echo "sonar-visibility: sonar-public.since holds no epoch seconds" >&2
    failed=1
    return 0
  fi
  now="$(date +%s)"
  ((now - 10#$since >= late_after * 60)) || return 0
  late_sentence
  run_hook
}

main() {
  local root i
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
  # shellcheck source=scripts/token-lib.sh
  source "$root/scripts/token-lib.sh"
  cd "$root"
  parse_args "$@"
  load_config
  if ((${#keys[@]} == 0)); then default_pairs; fi
  load_token
  find_state
  for i in "${!keys[@]}"; do check_pair "$i"; done
  record_since || exit "$failed"
  if ((all_public)); then check_gates; fi
  check_late
  exit "$failed"
}

main "$@"
