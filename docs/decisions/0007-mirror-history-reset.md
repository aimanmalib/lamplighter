# 0007. Reset the target mirror to its first commit; the mirror carries only upstream history plus one mirror note

- Status: accepted
- Date: 2026-12-22

## Context

The crew works in a private mirror of markdown-it (ADR 0005). The mirror's `master` should hold upstream history up to
`eafcdc0` plus exactly one commit of ours, `6cead79`, which adds the mirror note and `sonar-project.properties`.

The helper that created the GitHub repository also registered it with an unrelated dependency auto-merge service and pushed a
second commit, `af70405`, adding `scripts/gate.sh`. That script was not written for this project: it is in another language than
the rest of the repository, names internal tooling, and would let an outside service merge branches without the crew's
Gatekeeper receipt. The mirror will become public at submission, so anything in its history is published with it.

No crew branch, pull request or tag existed on the mirror yet; nobody else clones it.

## Decision

1. `master` on both mirror remotes is moved back to `6cead79` with `--force-with-lease` pinned to `af70405`, so the push fails
   if anything else had landed. This is a one-time reset of a private, unused branch before any crew work, not a rewrite of
   crew history; the crew's own repository is never force-pushed.
2. The auto-merge registration is removed outside this repository; until then it has no gate script to run, so it cannot merge.
3. From here the mirror only receives commits through the crew's workflow (pin test, fix, SonarQube PR gate, Gatekeeper merge).

## Consequences

- The SonarQube project keeps an analysis of `af70405` in its activity; it contains no source from the removed script beyond
  what the scanner indexed, and the next analysis of `master` replaces it as the current state.
- Undo: `af70405` is still in the local reflog; pushing it back restores the old state.
