#!/usr/bin/env bash
# on-end-webhook.sh <finished|failed> <night>: posts a short version of the morning report to a Slack or Discord
# incoming webhook. scripts/clock-out.sh runs it after the night is sealed. Needs bash, curl and jq.
# Install: cp docs/examples/on-end-webhook.sh ~/.local/state/lamplighter/on-end, then put the
#   webhook URL in LAMPLIGHTER_WEBHOOK_URL or on the first line of ~/.local/state/lamplighter/webhook-url (chmod 600;
#   cron has no environment). LAMPLIGHTER_REPORT_URL, when set, is the link sent instead of the path of the report.
# The URL is a secret: it is never printed and reaches curl on standard input only.
# Exit codes: 0 posted, 1 the post failed (curl or an HTTP status other than 2xx), 2 refused (usage, no or bad URL).
set -euo pipefail

readonly DISCORD_LIMIT=2000
readonly NAME_RE='^[A-Za-z0-9][A-Za-z0-9._-]*$'
readonly SCHEME_RE='^https?://'
readonly BAD_URL_RE='[[:space:]"\\]'
readonly STATUS_RE='^2[0-9][0-9]$'

# The body: the paragraph is shortened for Discord, never the head or the tail; Slack gets &, < and > escaped.
# The $ names are jq variables, expanded by jq and not by the shell, so the single quotes are meant.
# shellcheck disable=SC2016
readonly JQ_PROGRAM='
def block($s): if $s == "" then [] else [$s] end;
def compose($p): (block($head) + block(if $p == "" then "" else "What went wrong\n" + $p end) + block($tail))
  | join("\n\n");
def fitted:
  if (compose($para) | length) <= $limit then $para
  else ($limit - (compose("") | length) - ("\n\nWhat went wrong\n" | length) - 3) as $room
    | if $room > 0 then ($para | .[0:$room]) + "..." else "" end
  end;
def slack: gsub("&"; "&amp;") | gsub("<"; "&lt;") | gsub(">"; "&gt;");
if $discord == 1 then {content: compose(fitted), allowed_mentions: {parse: []}}
else {text: (compose($para) | slack)} end'

OUTCOME='' NIGHT='' STATE='' REPORT='' URL='' BODY='' HEAD='' PARA='' TAIL=''

say_error() { printf 'on-end-webhook: %s\n' "$1" >&2; }

usage() {
  printf 'usage: on-end-webhook.sh <finished|failed> <night>\n' >&2
  exit 2
}

check_args() {
  [[ $# -eq 2 ]] || usage
  [[ "$1" == finished || "$1" == failed ]] || usage
  [[ "$2" =~ $NAME_RE ]] || usage
  OUTCOME="$1"
  NIGHT="$2"
}

# Sets URL from the variable, else from the file, and takes the variable out of the environment of every child.
read_url() {
  URL="${LAMPLIGHTER_WEBHOOK_URL:-}"
  unset LAMPLIGHTER_WEBHOOK_URL
  if [[ -z "$URL" && -r "$STATE/webhook-url" ]]; then
    IFS= read -r URL <"$STATE/webhook-url" || true
    URL="${URL%$'\r'}"
  fi
  if [[ -z "$URL" ]]; then
    say_error "no webhook URL: set LAMPLIGHTER_WEBHOOK_URL or write it to $STATE/webhook-url"
    exit 2
  fi
  if [[ ! "$URL" =~ $SCHEME_RE || "$URL" =~ $BAD_URL_RE ]]; then
    say_error 'the webhook URL is malformed: it must start with http:// or https:// and hold no white space, a double quote or a backslash'
    exit 2
  fi
}

# True when the host of URL, not its path, is discord.com, discordapp.com or a subdomain of either.
is_discord() {
  local host="${URL#*://}"
  host="${host%%[/?#]*}"
  host="${host##*@}"
  host="${host%%:*}"
  host="${host,,}"
  host="${host%.}"
  case "$host" in
    discord.com | discordapp.com | *.discord.com | *.discordapp.com) return 0 ;;
    *) return 1 ;;
  esac
}

# Removes the backslash that escapes a punctuation character in Markdown.
unescape() { sed 's/\\\([[:punct:]]\)/\1/g'; }

nonempty_lines() { sed '/^$/d'; }

report_title() { awk 'substr($0, 1, 2) == "# " { print substr($0, 3); exit }' "$REPORT"; }

report_number() { awk -v label="- $1: " 'index($0, label) == 1 { print substr($0, 3); exit }' "$REPORT"; }

report_went_wrong() {
  awk 'found && substr($0, 1, 1) == "#" { exit }
    found && NF { printf "%s%s", sep, $0; sep = " " }
    $0 == "## What went wrong" { found = 1 }' "$REPORT"
}

report_link() {
  if [[ -n "${LAMPLIGHTER_REPORT_URL:-}" ]]; then
    printf 'Report: %s\n' "$LAMPLIGHTER_REPORT_URL"
  elif [[ -f "$REPORT" ]]; then
    printf 'Report: %s\n' "$REPORT"
  fi
}

finished_text() {
  local label
  HEAD="$({
    report_title
    for label in 'Merged' 'Needs you' 'Open issues, before and after'; do report_number "$label"; done
  } | unescape | nonempty_lines)"
  PARA="$(report_went_wrong | unescape)"
  TAIL="$(report_link)"
}

failed_text() {
  local failed="$STATE/$NIGHT/FAILED" reason=''
  if [[ -f "$failed" ]]; then
    reason="$(awk 'index($0, "reason: ") == 1 { print; exit }' "$failed")"
  fi
  HEAD="$(printf '%s\n' "Night $NIGHT failed. No fix is lost: merged work stays merged." "$reason" "$(report_link)" |
    nonempty_lines)"
}

compose_text() {
  if [[ "$OUTCOME" == failed ]]; then
    failed_text
  elif [[ -f "$REPORT" ]]; then
    finished_text
  else
    HEAD="Night $NIGHT finished, but there is no morning report."
  fi
}

build_body() {
  local discord=0
  if is_discord; then discord=1; fi
  jq -n -c --arg head "$HEAD" --arg para "$PARA" --arg tail "$TAIL" \
    --argjson discord "$discord" --argjson limit "$DISCORD_LIMIT" "$JQ_PROGRAM" >"$BODY"
}

# One POST, no retry, no redirect followed. The URL goes to curl on standard input, never as an argument.
post() {
  local status code=0
  status="$(printf 'url = "%s"\n' "$URL" |
    curl --disable --silent --output /dev/null --write-out '%{http_code}' \
      --header 'Content-Type: application/json' --data-binary "@$BODY" \
      --connect-timeout 10 --max-time 20 --proto '=http,https' --config - 2>/dev/null)" || code=$?
  if ((code != 0)); then
    say_error "the post of night $NIGHT failed: curl ended with exit code $code"
    exit 1
  fi
  if [[ ! "$status" =~ $STATUS_RE ]]; then
    say_error "the post of night $NIGHT failed: HTTP status $status"
    exit 1
  fi
  printf 'on-end-webhook: posted %s\n' "$NIGHT"
}

main() {
  check_args "$@"
  STATE="${LAMPLIGHTER_STATE:-$HOME/.local/state/lamplighter}"
  REPORT="$STATE/$NIGHT/MORNING-REPORT.md"
  read_url
  compose_text
  BODY="$(mktemp)"
  trap 'rm -f "$BODY"' EXIT
  build_body
  post
}

main "$@"
