# 0008. Give the Fixer SonarQube through Sonar's hosted MCP server, read-only; Vortex is not offered to the organization

- Status: accepted
- Date: 2026-12-22
- Supersedes: the Vortex part of [0002](0002-tirion-and-vortex.md) (the rest of 0002 stands)

## Context

ADR 0002 left Vortex off because no SonarQube token existed yet, and set the order to try once one did: Vortex first, then a
SonarQube MCP server running without a screen, then the Verifier alone (requirement K9).

Measured on 2026-12-22 with Tirion `0.5.0.983`, the SonarQube Cloud token and the crew project `aimanmalib_lamplighter`:

- `tirion vortex setup --cloud eu --organization aimanmalib --project aimanmalib_lamplighter --json` (token on standard input)
  exits 1 with `Vortex is not enabled for the organization "aimanmalib" · nothing was saved`. The organization is on the free
  plan; enabling Vortex is an organization offer, not a setting this project can change, and buying a plan is out of scope.
  `tirion vortex status --json` still reports `phase: disabled`.
- Sonar's hosted SonarQube MCP server (`https://api.sonarcloud.io/mcp`, HTTP transport, bearer token, `SONARQUBE_ORG` header)
  answers on the free plan. `initialize` reports `sonarqube-mcp-server` `1.33.0.5260`. `tools/list` returns 19 tools, two of
  which write (`change_sonar_issue_status`, `change_security_hotspot_status`). With `SONARQUBE_READ_ONLY: true` it returns 17
  tools and neither writer.
- Passing the server with `--mcp-config` works for the handshake but every call stops at an approval under
  `--prompt-permission-mode fail-on-ask`: that flag does not accept a per-server permission, and adding `MCP(...)` and
  `Resource(...)` rules to the user settings did not settle it.
- Registering the server once with `tirion mcp add sonarqube --user --transport http --url https://api.sonarcloud.io/mcp
  --bearer-token-env-var SONAR_TOKEN --http-header SONARQUBE_ORG=aimanmalib --http-header SONARQUBE_READ_ONLY=true
  --permission-default allow` works. `tirion mcp test sonarqube` reports a good handshake and 17 tools. A headless
  `tirion --prompt … --format result-json --prompt-permission-mode fail-on-ask` run then completes (exit 0, no denials). It
  reads the crew project's main gate (OK, 5 conditions) and the same 6 open issues the Web API lists. The settings file
  holds only the name of the environment variable, never the token.
- With `SONAR_TOKEN` unset the same run still exits 0. The agent reports that the server needs sign-in and does not guess.
  A zero exit code therefore does not prove that the Fixer had SonarQube.

## Decision

- K9 takes its second branch. The Fixer gets SonarQube through the hosted MCP server, registered in Tirion's user settings
  under the crew's state folder, **read-only** and with `permission default = allow` for that server only. The crew sets
  `SONAR_TOKEN` for the Tirion child process at run time from the host's secret file, as it does for the model key (0002).
- The Fixer uses it to read the rule description, the issue location and the coverage of the lines it touches. It cannot
  change an issue's status, so it cannot make an issue disappear by marking it, and it never sees a write tool.
- The Verifier does not trust the Fixer's reading. It checks the gate, the issue key and the analysis receipt itself through
  the SonarQube Web API (ADR 0004). The merge rule does not change.
- Before a night run starts, the start-up step runs `tirion mcp test sonarqube` with the token set and stops with a clear
  message if the handshake fails. A Fixer step that reports no SonarQube access is recorded in the journal as such.
- The server URL, the organization and the read-only switch are operator values in `lamplighter.config.json`. They are not
  hard-coded in the crew.
- Vortex stays off. If the organization is later offered Vortex, `tirion vortex setup` is re-run and this ADR is superseded.

## Consequences

- The Fixer sees issues the way SonarQube describes them, without Docker or Java on the host and without a paid plan.
- Each Fixer step makes a few extra network calls to SonarQube Cloud; MCP tool time and tokens appear in the Tirion usage
  that the cost ledger already records.
- The README states that Vortex was not available on the free organization and that the hosted MCP server is used instead.
- Rollback: `tirion mcp remove sonarqube` (or `tirion mcp disable sonarqube`) returns the Fixer to the Verifier-only branch;
  nothing in the repository depends on the server being present.
