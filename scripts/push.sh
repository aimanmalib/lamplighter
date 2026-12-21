#!/usr/bin/env bash
# Push the current branch, then run a SonarQube analysis of it.
# Exit 3 means: pushed, but NOT analysed (reason on stderr).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

git push "$@"

skip() {
  echo "push: pushed; SonarQube analysis skipped ($1)" >&2
  exit 3
}

# Config values, one per line: tokenEnv, organization, secretsFile, host.
config_values="$(node -e '
  const fs = require("node:fs");
  const file = process.env.LAMPLIGHTER_CONFIG || "lamplighter.config.json";
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const v of [c.sonar.tokenEnv, c.sonar.organization, c.paths.secretsFile, c.sonar.host]) {
    console.log(String(v).replace(/[\r\n]/g, ""));
  }
')"
mapfile -t cfg <<<"$config_values"
token_env="${cfg[0]:-}"
organization="${cfg[1]:-}"
secrets_file="${cfg[2]:-}"
host="${cfg[3]:-}"

if [[ ! "$token_env" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  skip "sonar.tokenEnv is not a valid variable name"
fi

# Load only the token variable from the secrets file, without printing or executing anything.
if [[ -z "${!token_env:-}" && -n "$secrets_file" && -f "$secrets_file" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#export }"
    if [[ "$line" == "$token_env="* ]]; then
      value="${line#*=}"
      value="${value%$'\r'}"
      if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
        value="${value:1:${#value}-2}"
      fi
      export "$token_env=$value"
    fi
  done <"$secrets_file"
fi

if [[ -z "${!token_env:-}" ]]; then
  skip "$token_env is not set"
fi
if [[ -z "$organization" ]]; then
  skip "sonar.organization is empty"
fi
if [[ ! -f sonar-project.properties ]]; then
  skip "sonar-project.properties is missing"
fi
if [[ ! -x node_modules/.bin/sonar-scanner-npm ]]; then
  skip "npx --no-install sonar-scanner-npm is unavailable: run npm ci"
fi

# The free SonarQube Cloud plan analyses only the main branch and pull requests targeting it.
# Sets `analysis` to the scanner parameters for the current branch, or skips.
choose_analysis() {
  local branch main pr
  branch="$(git rev-parse --abbrev-ref HEAD)"
  main="$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || true)"
  main="${main#origin/}"
  main="${main:-main}"
  analysis=()
  [[ "$branch" == "$main" ]] && return 0
  pr="$(gh pr view --json number,baseRefName,headRefName -q '.number,.baseRefName' 2>/dev/null || true)"
  mapfile -t pr <<<"$pr"
  if [[ ! "${pr[0]:-}" =~ ^[0-9]+$ || -z "${pr[1]:-}" ]]; then
    skip "no open pull request for $branch; open one, then push again"
  fi
  analysis=(
    -Dsonar.pullrequest.key="${pr[0]}"
    -Dsonar.pullrequest.branch="$branch"
    -Dsonar.pullrequest.base="${pr[1]}"
  )
}
choose_analysis

# Fresh coverage/lcov.info for the pushed commit; a red suite is not analysed.
if ! npm run coverage >&2; then
  skip "npm run coverage failed"
fi

# The scanner reads the token from SONAR_TOKEN; it is never put on the command line.
SONAR_TOKEN="${!token_env}" npx --no-install sonar-scanner-npm \
  -Dsonar.host.url="$host" \
  -Dsonar.organization="$organization" \
  "${analysis[@]}"
