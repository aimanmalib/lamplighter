#!/usr/bin/env bash
# One command for a judge: build, check the recorded night offline, then pull the plug of a rehearsal crew.
# Usage: demo/run.sh [night folder]   (exit 2: bad arguments, missing folder or wrong Node.js)
set -euo pipefail

readonly DEFAULT_NIGHT='runs/2026-12-22-night-1'

usage() {
  echo "usage: demo/run.sh [night folder]"
  echo "  builds lamplighter, checks the night offline (default: $DEFAULT_NIGHT) and runs the plug test"
}

fail_usage() {
  usage >&2
  exit 2
}

# Prints the absolute path of a folder given relative to the caller's folder.
absolute() {
  if [[ "$1" == /* ]]; then
    printf '%s\n' "$1"
  else
    printf '%s\n' "$PWD/$1"
  fi
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "demo: Node.js 22 is needed; found no node on the PATH" >&2
    exit 2
  fi
  local version major
  version="$(node --version 2>/dev/null || echo unknown)"
  major="${version#v}"
  major="${major%%.*}"
  if [[ "$major" != 22 ]]; then
    echo "demo: Node.js 22 is needed; found $version" >&2
    exit 2
  fi
}

cleanup() {
  local code=$?
  rm -rf "$work"
  exit "$code"
}

run_step() {
  local n=$1 title=$2
  shift 2
  echo
  echo "== $n of 3: $title"
  local code=0
  "$@" || code=$?
  if ((code != 0)); then
    echo "demo failed in step $n of 3" >&2
    exit "$code"
  fi
}

step_build() {
  npm ci --ignore-scripts --no-audit --no-fund --loglevel=error || return
  npm run -s build || return
}

step_verify() {
  if [[ ! -d "$night" ]]; then
    echo "the recorded night $given is not in this copy; step skipped"
    night_skipped=1
    return 0
  fi
  local out="$work/verify.txt" code=0 left_out=0 line
  node dist/cli.js verify "$night" --offline >"$out" || code=$?
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == skip* ]]; then
      left_out=$((left_out + 1))
    else
      printf '%s\n' "$line"
    fi
  done <"$out"
  echo "$left_out checks left out because they ask SonarQube or GitHub; to ask them: npm run verify -- $given"
  return "$code"
}

step_plug() {
  node dist/cli.js plug
}

main() {
  if (($# > 1)); then fail_usage; fi
  given="$DEFAULT_NIGHT"
  local from_caller=0
  if (($# == 1)); then
    case "$1" in
      -h | --help) usage; exit 0 ;;
      -*) fail_usage ;;
    esac
    given="$1"
    from_caller=1
    night="$(absolute "$1")"
    if [[ ! -d "$night" || ! -f "$night/run.jsonl" ]]; then
      echo "demo: $1 is not a folder with a run.jsonl" >&2
      exit 2
    fi
  fi

  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  if ((from_caller == 0)); then night="$PWD/$DEFAULT_NIGHT"; fi

  unset SONAR_TOKEN ANTHROPIC_API_KEY GH_TOKEN GITHUB_TOKEN
  check_node

  work="$(mktemp -d)"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  export TMPDIR="$work"

  echo "demo: no token is used; SONAR_TOKEN, ANTHROPIC_API_KEY, GH_TOKEN and GITHUB_TOKEN are removed"
  night_skipped=0
  run_step 1 'install and build (the only step that uses the network)' step_build
  run_step 2 'check the recorded night offline' step_verify
  run_step 3 'pull the plug of a rehearsal crew' step_plug

  echo
  if ((night_skipped == 1)); then
    echo "demo passed, without the recorded night"
  else
    echo "demo passed"
  fi
}

main "$@"
