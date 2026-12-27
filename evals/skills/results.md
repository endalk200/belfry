# Skill scenario results

Run on 2026-12-27 on macOS, with the skills and commands as first added. Codex used `gpt-6-luna` at high reasoning effort.

| Scenario | Codex without the skill | Codex | Claude subagent |
| --- | --- | --- | --- |
| `debug-error` | Right cause, from reading the code | 3 of 3 | 1 of 1 |
| `debug-slow` | Right cause, no trace | 3 of 3 | 1 of 1 |
| `debug-logs-only` | Right cause, from reading the code | 3 of 3 | 1 of 1 |
| `debug-missing` | Said it could not check Belfry, and missed the wrong setting | 3 of 3 | 1 of 1 |
| `debug-healthy` | Said it could not check Belfry | 3 of 3 | 1 of 1 |
| `setup-js` | Added packages without asking, checked nothing | 3 of 3 | 1 of 1, earlier wording |
| `setup-python` | Added packages without asking, changed production settings | 5 of 5 | 1 of 1, earlier wording |
| `setup-existing` | Changed the export without asking | 3 of 3 | 1 of 1, earlier wording |

The Codex columns with the skill count consecutive runs with the final wording. Someone read each answer against its pass condition.

**Not run: Claude Code.** Its login had expired on the test machine. Claude ran each scenario as a subagent with Sonnet, through `--agent manual`. The prompt told it where the skills are, so this does not test whether Claude Code picks the right skill by itself. Run `--agent claude` to fill that gap.

## What the runs changed

- **Reproduce first.** One agent looked only for past telemetry, found none, and fell back to reading the code. The first step now says to run the operation, whatever the report is about.
- **End the turn with the question.** `codex exec` answers its own interactive questions, so an agent that asked that way carried on without the developer.
- **Split a missing signal in two.** Two agents gave up on the JavaScript project, whose logger and SDK used different copies of the OpenTelemetry API. Exporting to the console first shows whether the application or the export is at fault.
- **Name the wrong setting.** An agent that worked around a wrong endpoint did not tell the developer which setting to correct.

## Reading these numbers

- The setup baselines assumed Belfry's default port, which a test instance does not use. That their telemetry did not arrive is therefore not counted against them.
- Two more `setup-python` runs were marked as failed by mistake: the check started the project with its old command, although the agent had documented a new one. Their transcripts show linked traces and logs arriving. The check now follows the README, and the five runs in the table came after them.
