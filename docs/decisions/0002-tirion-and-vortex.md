# 0002. Run Tirion headless as the Fixer, pinned to one model; Vortex waits for the SonarQube token

- Status: accepted
- Date: 2026-12-22

## Context

The Fixer role (writing the pin test, then the fix) is delegated to Tirion running without a screen. The crew needs four things
from it: a single non-interactive command, a machine-readable result with a session id and token usage, a predictable exit code,
and no surprise changes to the host or to the model it runs. Vortex, Tirion's SonarQube-aware mode, could help the Fixer see the
issue as SonarQube sees it, but it needs a SonarQube token and project.

Measured on 2026-12-22 with Tirion `0.5.0.983` (`x86_64-unknown-linux-musl`):

- The official installer verifies the release archive's SHA-256 and its signature with the publisher's release key before
  installing. It was run with `--no-app --no-shell-update`: CLI only, no desktop app, no edits to shell start-up files. The
  binary lives in the user's `~/.local/bin`; no administrator rights are used.
- `TIRION_HOME` points at `state/tirion` inside the checkout. `state/` is ignored by git and owner-only.
- Tirion refuses to keep its files, or to run shell tools, when the checkout or the user's application-data folder is writable
  by other accounts. The checkout and the data folder were made owner-writable only (`chmod go-w`). Before this, the headless
  run exited 0 but every shell tool call failed, so a zero exit code alone is not proof that the Fixer can act.
- With routing left on, a trivial prompt was answered by a cheaper model than the one configured. Routing is now off, so every
  turn runs on the configured Build model.
- `tirion --prompt "print the Node version" --format result-json --prompt-permission-mode fail-on-ask` exits 0, reports
  `outcome.status = completed`, one successful tool call, the model `claude-opus-5-5`, a `session_id` and an
  `estimated_usd_micros` cost.
- `tirion vortex status --json` exits 1 with `phase: disabled` ("Vortex is off."): no SonarQube token exists on the host yet.

## Decision

- The Fixer command is `tirion --prompt <brief> --cd <worktree> --format result-json|jsonl --timeout <s>
  --prompt-permission-mode fail-on-ask`, with `TIRION_HOME` under the state folder.
- The Anthropic provider profile takes its key from the environment variable `ANTHROPIC_API_KEY`, which the crew sets for the
  child process only, at run time, from the host's secret file. No key is stored in Tirion's settings, the repository, the
  journal or the logs.
- One Build model profile, `anthropic` / `claude-opus-5-5`, and `[routing] enabled = false`. The crew never picks a cheaper model
  on its own; an operator can change the model in `lamplighter.config.json`.
- The crew treats a result as successful only when `exit_code` is 0, `outcome.status` is `completed` and the tool error count
  is what the step expects. It does not trust the exit code alone.
- Vortex (K9): currently **off** (status exit 1, no token). Once the SonarQube token and the crew's SonarQube project exist,
  `tirion vortex setup --cloud <region> --organization <org> --project <key>` is run with the token on standard input and the
  status is measured again. If it reaches ready, it is used for the Fixer; if not, the SonarQube MCP server is tried; if both
  fail, the Verifier alone checks issues against the SonarQube Web API and the README says so.

## Consequences

- The Fixer's behaviour depends on host permissions; the night run's start-up script must check them and stop with a clear
  message instead of running with broken shell tools.
- Pinning the model makes cost predictable per step and visible in the cost ledger, at a higher price than automatic routing.
- Rollback: run the official installer with `--uninstall --keep-user-data`; removing `state/tirion` drops all Tirion data for
  this project. Restoring group write on the folders undoes the permission change.
