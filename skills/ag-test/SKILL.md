---
name: ag-test
description: External UI testing of changes in separate agterm tabs by Claude (Claude in Chrome) and/or Codex (its browser), with an optional check in the iOS Simulator. Run as `/ag-test [--claude | --codex | --both] [--raw | --branch [base] | --commit [sha]] [--ios] [--repo <path>]`. The current session collects the requirements and the task context (from the conversation, or from the branch/commit/changes if there is none), makes sure the app is running and creates the tab of a lead tester through agterm. The lead writes the test cases, hands them to workers - new agterm tabs - rechecks the failures and writes a report. The default is uncommitted changes and Claude. Use when the user writes "/ag-test", "test this through agterm", "hand it to agents for testing", "run UI tests in the browser/simulator in tabs", "external testing of the branch/commit/changes".
---

# /ag-test - external UI testing in agterm tabs

Script: `~/.claude/skills/ag-test/scripts/ag-test.sh` (run it with `bash`).
Required: the agterm app is running (`agtermctl version` answers), `jq`, `claude` and/or `codex`. The script looks for codex in this order: `CODEX_BIN`, `command -v codex` of the login shell (`/bin/zsh -lic`), the PATH of the calling shell, then `~/.nvm/versions/node/*/bin/codex`. If it finds the wrong one, pass `CODEX_BIN=<path>`. You can call it from any terminal: the `AGTERM_*` variables are optional, do not check them and do not refuse because they are missing.

## Arguments

Tester:
- `--claude` (default) - an interactive `claude --chrome` in a tab, the browser is Claude in Chrome (with the user's logins).
- `--codex` - an interactive `codex` in a tab, the browser is its browser plugin / playwright MCP.
- `--both` - both in parallel, each with its own workers.

Scope (as in `/ag-review`):
- `--raw` (default) - uncommitted changes.
- `--branch [base]` - changes of the branch against the base (`origin/HEAD` by default, otherwise `origin/main` / `origin/master` / `origin/dev`).
- `--commit [sha]` - one commit, `HEAD` by default.

Other:
- `--ios` - also check in the iOS Simulator. Only Claude does this: not allowed with `--codex`; with `--both`, iOS goes to Claude.
- `--repo <path>` - the repository, if it is not the current one (for example, a worktree with the task).

The tabs open interactively: the user sees what the tester does and can answer a permission request (for example, computer use access to Device Hub). Claude testers get the common tools in advance. Edit is denied: testers do not change code.

## Step 1. Scope

Check that there is something to test: in `--raw`, `git status --porcelain` is not empty; in `--branch`, there are commits in `base..HEAD`. Otherwise report it and stop.

## Step 2. Requirements and context

Write to a file (for example, `$TMPDIR/ag-test-context-<time>.md`) everything the tester needs to know and that is not in the code:
- **Task statement** - from the current conversation: the user's original request and clarifications close to the original text, links to the issue or the Slack thread, acceptance criteria. If the conversation has no task, skip the section: the tester reconstructs it from the diff and the commits.
- **Mockups** - Figma links (with node-id) to the affected screens, if there were any. The tester can open them only when the Figma tools are allowed: start the script with `AG_TEST_EXTRA_TOOLS='mcp__plugin_figma_figma__*'`.
- **Test data and access** - which account to test with and what is allowed with it: which account is logged in in Chrome, whether it can be changed, which data must not be touched. Do not write passwords into the file.
- **Project specifics for testing** - what you know from the project rules and memory: how to open the screen, where the known traps are (service worker cache, flags, experiments), which external services must not be touched.
- **Ready test cases**, if they are already in the conversation or in a file - the path to them.

Do not write your own conclusions about whether the implementation works - the tester must check it.

## Step 3. The app

Testers do not start the app. You must pass the address of a running app that executes exactly the code under test:
- find out how the project runs locally (project rules, CLAUDE.md/AGENTS.md, `package.json`, memory);
- if a server already runs from this same folder, use its address;
- if the code is in another folder (a worktree) or no server runs, start it in the background yourself by the project rules; if the rules forbid your own server or it is not clear how, ask the user;
- for `--ios` the address must open in the simulator (the host's localhost is reachable);
- if the project rules or memory describe a fixed set of ports with a ready login session (for example `localhost:3000-3003`), start the server only on them and give the testers exactly this address. Do not move them to another host or port (`<name>.localhost`, `127.0.0.1`): the login session is bound to the origin, and on a new address the app becomes anonymous. The exception is a check that needs another host by the project rules (for example, experiments only on `127.0.0.1`): then warn in the context that the user is anonymous there;
- if the tests need a logged-in account, check in the browser at this address before the start who is logged in (for example, request the current user's profile). Testers do not type passwords into external login providers. So if the wrong account or nobody is logged in, ask the user to log in and wait for the confirmation, and write the actual account and its initial state into the context.

## Step 4. Start

```bash
bash ~/.claude/skills/ag-test/scripts/ag-test.sh start --url <address> [--claude|--codex|--both] [--ios] [--raw|--branch [base]|--commit [sha]] [--context <file>] [--repo <path>] [--name <tab-prefix>]
```

The output is TSV: `dir`, `mode`, `scope`, `url` and a line `agent <name> <tab> <session-id> <report.md>` per lead. Remember `dir`. Tabs: `<prefix>-claude` / `<prefix>-codex`, workers: `<lead tab>-<name>`.

The lead tester, by its assignment:
1. studies the changes and the requirements, writes `test-cases.md`;
2. hands the cases to workers (`ag-test.sh worker`): Codex uses its own model and effort settings, Claude uses `sonnet` and low effort by default (for Claude, override them with `AG_TEST_WORKER_MODEL` / `AG_TEST_WORKER_EFFORT`); up to 3 browser workers and 1 iOS worker at a time;
3. waits for them, closes their tabs, rechecks every FAIL, makes sure the test data is cleaned up;
4. writes `report.md` and sets the `done` marker.

## Step 5. Wait

Run it in the background (Bash with `run_in_background: true`), do not poll by hand:

```bash
bash ~/.claude/skills/ag-test/scripts/ag-test.sh wait <dir> 7200
```

The result is one line per lead: `agent <name> done|failed|timeout <report.md>`.
- `failed` - the tab closed or the tester ended without a report: look at the tab (`agtermctl session text --target <id>`), name the cause, do not invent a result.
- `timeout` - look at the tab: the tester may be waiting for the user's answer (a permission request). Tell the user.

While you wait, tell the user in short that the testing is running and in which tabs, and that permission requests can appear in the tabs.

## Step 6. Handle the result

1. Read the `report.md` of each lead (and, if needed, `test-cases.md`, the worker reports in `<dir>/<agent>/workers/*/report.md`, the screenshots in `shots/`). With `--both`, merge duplicates and note who found what.
2. If agents-control is available (`~/.agents-control/bin/agc health`), attach the screenshots of the checked screens from `shots/` to the card as "after": `~/.agents-control/bin/agc shot add <png> --after --label "<screen>"`. Use the same `--label` as the "before" shot if the agent captured the screen before the change. The test folder is temporary, and the card keeps a copy.
3. Close the tabs (section "Closing the tabs").
4. Validate each bug against the code and reproduce it yourself if needed.
5. Decide for each one: fix or not. Do not fix backend bugs and things that need a product decision - put them into the report for the user.
6. Check what you fixed (lint/typecheck/tests of the project, the browser by the project rules).
7. Commit: in `--branch` / `--commit`, a separate commit with only your fixes (`<context> UI test fixes` in the repo style), no stash and no push; in `--raw`, do not commit. The user's rules about commits win.
8. Report to the user: a summary of the cases, the confirmed bugs (fixed or not, and why), the state of the test data and devices, the path to `report.md`.

## Closing the tabs

```bash
bash ~/.claude/skills/ag-test/scripts/ag-test.sh close <dir>
```

Closes the tabs of the workers and the leads. Before closing, it saves the full text of the tab to `<folder>/log.txt`. The output is one line per tab: `closed` (closed, the log is saved), `gone` (already closed by hand), `kept` (the tester still works - the tab stays, tell the user). Close after you have read the reports; with `failed`, look at the tab first.

## Pitfalls

- Run folders are created in `~/.agents-control/runs/ag-test.XXXXXX` (override with `AG_RUNS_DIR`), not in `$TMPDIR`. If you trust `~/.agents-control/runs` in Claude Code once (run `claude` there and agree), tabs with `--add-dir` on its subfolders do not ask about trust. `start` deletes folders older than 7 days by itself.
- Binaries are taken by absolute path (`CLAUDE_BIN`, `CODEX_BIN`): the `zsh -l` of a tab has a different PATH. For Codex the script adds the folder of the binary to PATH (it needs node).
- The assignment of a tester is in `<dir>/<agent>/prompt.md`, and the argument carries only a short request to read the file: quotes and `$(...)` in an argument would break the start.
- Every `agtermctl session type/text` call goes only with `--target <id>`, otherwise the text lands in the user's active tab.
- Chrome is shared: several workers work each in its own tab; a window resize by another session changes the layout - hence the rule "a fresh screenshot before a click".
- Claude in Chrome tab group: if a tester opened a group and closed all its tabs in it, it must delete the group too (the rule is in the common rules of the prompt). Do not touch other groups.
- Computer use is one per machine: there is always one iOS worker. If another session holds the lock, the cases become BLOCKED; testers do not release the lock.
- Testers write only to `<dir>` and do not change code. The current session makes the fixes after the result.
- A tester is not sandboxed, by design: it has to drive the browser and the simulator. The Claude tester runs `curl`, `python3`, `osascript`, `agtermctl`, `xcrun`, `git` and a few file commands without a prompt, and uses Claude in Chrome and computer use. The Codex tester runs with `-s workspace-write` and network access. Start `/ag-test` only on code and pages you trust.
- `AG_TEST_EXTRA_TOOLS` (comma-separated) adds tools to the allowed list of the Claude testers, the lead and its workers, for example `AG_TEST_EXTRA_TOOLS='mcp__plugin_figma_figma__*'`. The Figma tools are not allowed by default.
- `run.sh` of a tab gets the repo path, the run folder, the tab name and the binaries as quoted values: a path with a space, a quote, `$(...)` or a backtick is safe.
- The line "write the report in plain technical English" is in the prompt only when the style rules are installed (`"rules": { "style": true }` in `~/.agents-control/config.json`).
