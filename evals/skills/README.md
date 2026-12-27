# Skill scenarios

These scenarios test `belfry-setup` and `belfry-debug` on real coding agents. Each one gives a fresh agent a realistic task in a copy of a small project, with a disposable Belfry, and then checks what it did. Run them when you change a skill, or change the output of a command that a skill uses. They cost tokens and vary between runs, so CI does not run them.

```sh
evals/skills/run.ts debug-error --agent claude
evals/skills/run.ts debug-error --agent codex --without-skill
```

The command prints one result line. The agent's answers, the full transcript, and the diff of its changes are in `.verification/skill-scenarios/<scenario>-<agent>-<label>/`. Scripts check what can be checked, such as what reached Belfry, which files changed, and whether a cited trace exists. Read `report.md` against the line that starts with "Passes when", because a script cannot judge a diagnosis.

| Option | Meaning |
| --- | --- |
| `--agent claude` or `codex` | The agent to test, using your own login |
| `--agent manual` | Prints the task, and waits for you to give it to any other agent |
| `--model <model>` | A model other than the agent's default |
| `--without-skill` | Leaves the skill out, for a baseline |
| `--label <text>` | Names the run, so that you can repeat a scenario |

## Changing a skill

1. Read the `writing-for-agents` skill and its `SKILL-MECHANICS.md` completely.
2. Run the affected scenarios with `--without-skill` for a baseline. An instruction that does not improve on it does not belong in the skill.
3. Run them with the skill. For each failure, find the instruction that caused it in the transcript, change that instruction, and run again.
4. Finish when every scenario of that skill passes three times in a row on both Claude and Codex with the same text. Record the outcome in [results.md](results.md).

## Adding a scenario

Add it to `scenarios.ts`. Its project comes from `projects/`, where `dot-env` becomes `.env` with a free port and the run's Belfry endpoint. Plant what the agent has to find in `prepare`, and write the message the way a developer would, without naming Belfry's commands. The agent sees only the project: never the scenario, its checks, or earlier runs.

## Limits

- Claude runs with the project's settings only. Codex also loads your global instructions and skills.
- The agents run without permission prompts, in a temporary directory. The `belfry` they find on their `PATH` belongs to the run.
- The setup scenarios download packages.
