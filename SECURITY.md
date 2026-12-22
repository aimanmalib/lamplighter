# Security

## Report a problem

Use [private vulnerability reporting](https://github.com/aimanmalib/lamplighter/security/advisories/new). It reaches only the maintainer. Please do not open a public issue. Fixes go to `main`; there are no older versions to maintain.

## What the crew can do

Know this before you point it at a repository of your own.

- It runs an AI coding agent without a person present, and it runs the target's own install and test commands on your machine. Use a machine and an account you can afford to lose, and a target whose code you trust.
- It pushes branches and merges pull requests in `target.repo` with the rights of the GitHub CLI's login. Give that login access to that repository only.
- It spends money at your model provider, up to `night.maxUsd`.

## What limits it

- Tirion runs with `--prompt-permission-mode fail-on-ask`. A command that needs approval is refused, not granted.
- The Fixer reads SonarQube through a server that is registered read-only. The configuration schema does not accept anything else.
- A fix may change at most `limits.maxChangedLines` lines in `limits.maxChangedFiles` files below `target.sources`, and it may not change the pin test.
- Only `Gatekeeper.merge` merges, and only with a green gate receipt for exactly the head commit.

## Secrets

- The SonarQube token and the model key come from the environment or from a file in the state folder, which git ignores. That file is parsed and never executed.
- The supervisor gives them to the evening check and to the crew. The drill process, `npm ci` and `git` do not get them.
- The journal refuses absolute paths, and the values of both secrets are removed from the output of every command the crew runs.
