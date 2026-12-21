# 0001. Ship a CLI crew and a static morning report, not a web app

- Status: accepted
- Date: 2026-12-22

## Context

Lamplighter runs unattended overnight against one open-source repository, fixes a narrow class of SonarQube issues, and
merges only the fixes it can prove. The people it serves read the result once, in the morning. Nothing in that loop needs a
live user interface, a hosted service, user accounts or a server-side database.

A web application would add a deployment, an attack surface and moving parts that can fail during the night, without making
any merge more trustworthy.

## Decision

- Lamplighter is a Node 22 TypeScript command-line tool: `night`, `plug`, `status`, `report`, `verify` and `ledger`, exposed
  as npm scripts.
- The morning report is a static Markdown file plus a static HTML file generated from the run journal. It opens from disk and
  needs no server.
- No web app scaffold, no hosted demo, no containers. The project does not start from a web application template; the crew
  code is written from scratch during the event.
- A reviewer can reproduce the headline claims locally with `demo/run.sh`, which replays a recorded night offline and runs the
  pull-the-plug test from a clean clone.

## Consequences

- Fewer things can break overnight: the only long-running process is the night run itself, started once by a scheduler.
- There is no public URL to demo. Judges use the repository, the recorded runs under `runs/`, the SonarQube project links and
  `demo/run.sh`.
- If a live view is ever needed, it can be built on top of the same journal without changing the crew. Rollback for this
  decision is additive: nothing here blocks a future UI.
