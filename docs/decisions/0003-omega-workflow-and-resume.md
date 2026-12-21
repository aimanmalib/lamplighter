# 0003. One Omega workflow per issue, a file checkpoint per step, and the crew's own idempotency journal

- Status: accepted
- Date: 2026-12-22

## Context

Every SonarQube issue the crew works on goes through six steps (brief, pin, fix, verify, merge, record). The night run is killed
on purpose by the plug-pull drill, so the crew must resume without redoing finished work and without repeating a side effect
(a Tirion run, a push, a pull request, an analysis, a merge). The Fixer step hands work to Tirion, a separate command-line
program.

A throwaway spike was built outside this repository with only the published Omega packages (`@future-agi/omega-core` and
`@future-agi/omega`, version `1.9.0`; nothing from the `@omega` scope). It follows Omega cookbook recipes 39 (crash-safe
workflow) and 52 (supervise CLI subagents). Measured on 2026-12-22 on Node 22:

- A three-step workflow (`brief`, `pin`, `fix`) built with `defineWorkflow`, `inputStep`, `toolStep` and `outputStep` ran in a
  child process. An `onEvent` handler wrote every `workflow.checkpointed` event to a file (write to a temporary file, then
  rename). The parent sent `SIGKILL` while step 2 was running.
- The saved checkpoint was `phase=after_superstep`, `completedNodeIds=[input, brief]`, `nextNodeIds=[pin]`.
  `AgentWorkflowRunner.resume(workflow, { input }, { checkpoint })` in a new process finished with `succeeded` and ran only
  `pin`, `fix` and `final`. Step 1 ran exactly once.
- Without a tool journal, Omega warns `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` and runs the interrupted step again: the `pin`
  side effect was recorded twice.
- With Omega's durable tool journal on (`OMEGA_TOOL_JOURNAL_DIR`), the resume does not run the interrupted step again. It fails
  the workflow instead: "its external effect is indeterminate, so Omega will not execute it again."
- Step 3 ran Tirion through `CommandSubagentRunner` with a `createShellSubagentProfile` profile and a `LocalSandbox` with
  `inheritEnv: false`. Tirion exited 0 with `outcome.status = completed`, one successful tool call and a `session_id`. The
  trace recorded `agent.task.delegated`, `subagent.started`, `subagent.finished`, `agent.task.completed`.
- The runner writes the task text to the child's standard input. Tirion appends standard input to `--prompt`, so the task was
  seen twice. Passing `stdin: ""` in the run input stops this.

## Decision

- Each issue is one Omega workflow of six tool steps, run by `AgentWorkflowRunner`. Every `workflow.checkpointed` event is
  written to the run's state folder by temporary file and rename before the next step starts. After a restart the night
  controller resumes the newest checkpoint of the unfinished issue with `AgentWorkflowRunner.resume`.
- Omega's durable tool journal is **not** turned on for these workflows. A drill can land in the middle of a Tirion run or a
  push, and with the journal on that would end the issue as failed instead of resuming it.
- Instead, every side effect goes through the crew's own journal (PRD K4). The key is `issue.key + base_sha + step`. Before
  acting, a step reads the journal and the real state (does the pull request exist, is it merged, does the analysis exist) and
  reuses the result when the effect already happened. Started-but-unfinished entries are reconciled against the real state,
  never assumed. This is what makes "0 repeated side effects" true when Omega re-runs an interrupted step.
- The Fixer runs Tirion through `CommandSubagentRunner` with `inheritEnv: false`. The profile passes only `PATH`,
  `TIRION_HOME` and the provider key variable, the brief goes in `--prompt`, and the run input sets `stdin: ""` and
  `traceValueFree: true` so command lines and paths stay out of the trace.
- Imports come only from `@future-agi/omega-core` (and the other three packages PRD K15 allows). Names used: `defineWorkflow`,
  `inputStep`, `toolStep`, `outputStep`, `tool`, `ToolRegistry`, `ProviderRegistry`, `OmegaRuntime`, `AgentWorkflowRunner`,
  `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox`, `InMemoryTraceSink`.

## Consequences

- An interrupted step is run again by Omega, so every step that touches the outside world must be written as "check, then act"
  against the crew journal. The resume test kills the crew at each of the six steps and counts repeated side effects.
- Checkpoint files are small JSON documents per issue; they live next to the run journal in the state folder and are copied
  into `runs/` with the rest of the run.
- Rollback: turning on `OMEGA_TOOL_JOURNAL_DIR` gives Omega's stricter "never re-run" behaviour; the controller would then have
  to treat an indeterminate step as "Needs you" instead of resuming it.
