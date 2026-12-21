# 0006. Analyse with the built-in "Sonar way comprehensive" profile; the quality gate stays "Sonar way"

- Status: accepted
- Date: 2026-12-22

## Context

A SonarQube quality **profile** decides which rules raise issues. A quality **gate** decides whether an analysis passes. The
event's rule is about the gate: it must be the default and must not be changed or weakened.

New organisations on SonarQube Cloud get "Sonar way core" as the default JavaScript and TypeScript profile (257 and 256 active
rules). Its 53 JavaScript code-smell rules are about accessibility, tests and architecture; dead stores, `for-of`, unused
variables, regular-expression and string-method rules are not in it. Measured on seven popular libraries, it found almost no
issue a night crew could safely fix (ADR 0005). The built-in profiles on offer are "Sonar way core", "Sonar way extended",
"Sonar way comprehensive" and "Sonar agentic AI".

Assigning a profile to a single project (`api/qualityprofiles/add_project`) is refused on this plan ("is not allowed to perform
this action"). Setting the organisation's default profile (`api/qualityprofiles/set_default`) is allowed (204).

## Decision

1. The organisation's default profile for `js` and `ts` is the built-in "Sonar way comprehensive" (481 and 496 rules). No rule is
   switched off and no custom profile is used.
2. It applies to every project in the organisation, the crew's own project included: the crew is held to the same rules as the
   code it fixes.
3. The quality gate is untouched: still the organisation default "Sonar way".

## Consequences

- More rules means more issues found, never fewer; the gate can only get harder to pass, not easier.
- The crew's next analyses may raise new maintainability issues in its own new code; they are fixed in follow-up commits before
  merge, as for any other issue.
- Undo: `api/qualityprofiles/set_default` with the "Sonar way core" keys for `js` and `ts`.
