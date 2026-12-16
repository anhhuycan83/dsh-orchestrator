# dsh-orchestrator

Planner–Executor orchestration for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness):

- **Planner / Reviewer — Codex** (`openai-codex`): reads the repository, writes a structured JSON plan, then scores the finished work on five weighted axes.
- **Executor — CommandCode** (`commandcode`): implements the plan in the workspace, with shell, filesystem, search, and job tools.
- **Loop — deterministic, in plugin code**: `plan → execute → review → feedback → execute again`, until the weighted score clears the threshold or the round budget is spent.

Codex never edits the workspace. CommandCode never grades itself. The plugin — not a model — computes the total, applies the gate, and decides when to stop.

## Install

```powershell
# in the DSH profile that should carry the plugin
cd "$env:USERPROFILE\.dsh\profiles\web"
pnpm add github:anhhuycan83/dsh-orchestrator
```

Then add it to the profile's bundle list in `~/.dsh/profiles/web/package.json`:

```json
"dsh": { "profile": { "bundles": [ "...", "dsh-orchestrator" ] } }
```

Restart DSH Web. On a machine managed by `fix-dsh-agy.py`, run that tool after any `pnpm install` before restarting.

Both provider plugins must be installed and signed in:

| Role | Provider plugin | Model source |
|---|---|---|
| Planner / Reviewer | `dsh-codex-workbench` (`openai-codex`) | Codex OAuth sign-in in Settings → Models |
| Executor | `dsh-commandcode` (`commandcode`) | `COMMANDCODE_API_KEY` |

## Use

Pick the **Orchestrator** preset for a new session, then ask for implementation work. The agent hands the task to `orchestrator_run` instead of editing files itself; the tool returns a verdict, the five scores, and a report path.

```
orchestrator_run(task="Add a --json flag to bin/report.js and a test for it")
```

Optional per-call overrides: `max_rounds`, `min_score`, `test_command`.

Artifacts land in `<workspace>/.dsh/orchestrator/runs/<run-id>/`:

| File | Content |
|---|---|
| `plan.json` | the structured plan Codex handed to CommandCode |
| `round-N-executor.md` | that round's executor report (summary, changed files, checks actually run) |
| `round-N-review.json` | that round's five-axis review |
| `round-N-evidence.diff` | the diff the reviewer judged |
| `report.md` | the human-readable run report |

## Contracts

The planner returns (validated by the subagent `outputSchema`, never parsed by hand):

```json
{
  "goal": "one verifiable sentence",
  "steps": [{ "id": 1, "title": "...", "files": ["src/a.ts"], "action": "...", "acceptance": "..." }],
  "expected": [{ "check": "...", "how": "command or inspection" }],
  "constraints": ["..."]
}
```

The reviewer returns five scores plus findings:

```json
{
  "scores": { "correctness": 85, "codeQuality": 80, "security": 90, "performance": 75, "maintainability": 82 },
  "criticalIssues": [{ "dimension": "security", "summary": "...", "evidence": "src/a.ts:42" }],
  "feedback": ["..."],
  "nextActions": ["..."]
}
```

`total` and `pass` are **not** in that schema: the plugin computes
`total = Σ weight × score` and fails the round when any of these holds:

- `total < minScore` (default 70),
- any dimension `< dimensionFloor` (default 40),
- `criticalIssues` is non-empty,
- a read-only role modified the workspace (when `strictReadOnly` is on).

## Configuration

Every field lives on the preset row (`orchestrator-tools`) and can be edited in the Web preset editor or in the profile patch:

| Field | Default | Meaning |
|---|---|---|
| `plannerProvider` / `plannerModel` | `openai-codex` / auto | Planner and reviewer route; an empty model resolves from the provider catalog |
| `executorProvider` / `executorModel` | `commandcode` / auto | Executor route |
| `minScore` | `70` | Acceptance threshold |
| `maxRounds` | `4` | Round budget (1–12) |
| `dimensionFloor` | `40` | Hard per-dimension failure line |
| `weightCorrectness` … | `.25/.20/.20/.15/.20` | Rubric weights; renormalized if they do not sum to 1 |
| `runTests` / `testCommand` / `testTimeoutMs` | `true` / empty / `180000` | Verification command run each round and handed to the reviewer |
| `collectDiff` / `maxDiffChars` | `true` / `40000` | Diff evidence, truncated head-and-tail with an explicit marker |
| `strictReadOnly` | `true` | A read-only role that mutates the workspace fails the round |
| `stopOnScoreRegression` / `regressionSlack` | `true` / `5` | Stop when a round scores below the previous one by more than the slack |
| `artifactsDir` | `.dsh/orchestrator/runs` | Where reports are written |

## Presets this package declares

| Preset id | Purpose |
|---|---|
| `orchestrator` | the public one: full working agent plus `orchestrator_run` |
| `orchestrator-executor` | role composition for CommandCode: shell, filesystem, search, jobs, compaction |
| `orchestrator-readonly` | role composition for planning and review: no orchestration tool, so a child cannot start another loop |

The two role presets are marked "internal" in their names; selecting one for a conversation by hand gives you a working agent without the orchestration tool.

## Verified in practice

A scripted run (`scripts/live-probe.mjs`, a verification-only host row that is not part of the package) booted a spare DSH instance, bound one Agent to the `orchestrator` preset, and sent it a task against a scratch git repository whose test suite failed on purpose:

| | |
|---|---|
| Task | fix `add()` and `slugify()` so both checks pass, without touching the test file |
| Planner / Reviewer | `openai-codex/gpt-6.2-sol` |
| Executor | `commandcode/gpt-5.6-luna` |
| Rounds | 1 |
| Scores | correctness 100 · code quality 100 · security 100 · performance 100 · maintainability 100 |
| Critical issues | 0 |
| Verdict | **PASSED** |
| Workspace after | `node --test` exits 0 with 2 passing tests; the only modified path is `math.js` |

The run wrote `plan.json`, `round-1-executor.md`, `round-1-review.json`, `round-1-evidence.diff`, and `report.md` into the scratch repository's `.dsh/orchestrator/runs/<run-id>/`.

## Troubleshooting

The preset registry reports a composition failure as `broken` in the roster instead of throwing, so an install check reads it back rather than watching for a crash. Set `DSH_ORCHESTRATOR_DIAG` to a file path before booting DSH and the plugin writes one JSON snapshot after its presets register:

```powershell
$env:DSH_ORCHESTRATOR_DIAG = "D:\tmp\orchestrator-diag.json"
dsh --profile web --port 3099 --no-open   # a spare instance; nothing is written when the variable is unset
```

A healthy snapshot has three entries under `presets` with no `broken` field, `"tools": ["orchestrator_run"]`, and every enabled row of each composition carrying `"fiberState": 2`.

Common failures:

| Symptom | Cause | Fix |
|---|---|---|
| `orchestrator` missing from the preset picker | the package is installed but not in the profile's `dsh.profile.bundles` | add `"dsh-orchestrator"` to the bundle list and restart |
| `broken: … invalid config` naming a `@deepseek-ai/*` row | a mounted stock plugin requires an explicit field | add that field to the row config in `lib/preset.js` |
| `orchestrator_run` returns `provider "…" is not registered` | the Codex or CommandCode provider plugin is not installed or not signed in | install `dsh-codex-workbench` / `dsh-commandcode` and sign in, or change the provider in the row config |
| a run fails with `the planner returned no structured plan` | the Codex model ended before satisfying the schema | use a stronger Codex model, or retry; the run leaves `plan.json` and the planner text in the error |

## Design notes

- **Role = composition, not instruction.** Each role runs as a child agent on its own preset, so the executor cannot call `orchestrator_run` — the row is not mounted there.
- **Evidence over claims.** The reviewer gets the repository diff, the changed-file list, and real test output, and it has read tools to verify the executor's report.
- **Honest failure.** When the budget runs out, the tool returns `status: "failed"` with the gate reasons; it never reports success it did not measure.
- **Cancellation.** `exec.signal` reaches every child; cancelling the tool call stops the running role.

## License

MIT
