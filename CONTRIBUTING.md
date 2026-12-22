# Contributing

Thanks for looking. Lamplighter merges code while nobody is watching, so a change to the parts that decide what may be merged gets the closest reading.

## Set up

Node.js 22 (see `engines` in `package.json`).

```sh
npm ci
npm run typecheck
npm test
npm run plug        # a rehearsal crew is killed and has to resume; no token, no network
```

`npm run push` pushes the branch and then runs a SonarQube analysis. It needs `SONAR_TOKEN`; without one it pushes and says that nothing was analysed.

## Before you open a pull request

- One topic for each pull request. Say how you tested it.
- The quality gate is the default "Sonar way". Do not change it, and do not switch a rule off to get past it.
- `merge` in `src/agents/gatekeeper.ts` is the only code that may merge. A test reads every source file and fails if another one does.
- A side effect (a push, a pull request, an analysis, a merge) goes through `ctx.effect` with a `reconcile` function that asks the outside world, so that a restarted crew does not repeat it.
- Nothing in the journal, the logs or the report may hold an absolute path or a secret.
- Limits, rules, models and paths belong in `lamplighter.config.json` with a description in the schema. Add the row to [docs/configuration.md](docs/configuration.md); a test compares the two.
- Report texts go into `locales/en.json` and `locales/ms.json` with the same keys.
- Files stay below 400 lines. A decision that is hard to undo gets a short record in [docs/decisions](docs/decisions).

## Who wrote what

Code below `src/` is written in Tirion sessions. Its commits carry a `Tirion-Session:` trailer, and anything changed by hand is listed in [docs/BUILD-LEDGER.md](docs/BUILD-LEDGER.md). A pull request written another way is welcome; say so, and it is listed there.

## Security problems

Please do not open a public issue. See [SECURITY.md](SECURITY.md).

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE) and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
