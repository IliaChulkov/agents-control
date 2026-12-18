---
name: ag-review
description: External code review in a separate agterm tab by Codex and/or a separate Claude. Run as `/ag-review [--claude | --codex | --both] [--auto | --raw | --branch [base] | --commit [sha]] [--to <session>] [--repo <path>]`. Creates a new agterm session (two in parallel for `--both`), starts a read-only reviewer in it (Claude by default) and asks it to review the uncommitted changes (`--raw`, the default), the changes of the branch against its base (`--branch`) or one commit (`--commit`), git submodules included. Waits for the result, then either validates the comments and fixes what is needed in the current session, or (`--to`) hands them to the given child Claude session with the same request, and then closes the reviewer tabs (the log is saved to a file). Use when the user writes "/ag-review", "review this with codex", "send it to codex/claude for review", "external review of the branch/commit/changes", or when a master session wants to run a review for a child tab.
---

# /ag-review - external code review in a separate agterm tab

Script: `~/.claude/skills/ag-review/scripts/ag-review.sh` (run it with `bash`).
Required: the agterm app is running (the control socket answers `agtermctl version`), `jq`, and `codex` and/or `claude`. You can call it from any terminal, not only from an agterm tab: the `AGTERM_*` variables are optional. Outside agterm the reviewer tabs are created in the active window and the active workspace. Do not check `AGTERM_ENABLED` yourself and do not refuse because it is missing: just run the script, it reports if agterm is not available.

## Arguments

Reviewer:
- `--claude` (default) - a separate `claude -p` with read-only tools: Read, Grep, Glob, `ls`, `cd` and only these git subcommands: `diff`, `log`, `show`, `status`, `blame`, `ls-files`, `rev-parse`, `merge-base`, `branch --show-current`, `submodule status`. Edit and Write are denied. Git options before the subcommand (`git -c`, `git -C`) and the flags `--ext-diff`, `--textconv`, `--open-files-in-pager`, `--output` are denied, so text inside the reviewed code cannot make the reviewer run a command through git. `cat` and `rg` are not allowed: the reviewer reads with Read and searches with Grep.
- `--codex` - `codex exec -s read-only`.
- `--both` - both in parallel, in two tabs.

Scope:
- `--auto` (default for the Review button) - choose the scope from the work in this session before running the script.
- `--raw` (default) - uncommitted changes: `git diff HEAD` plus new untracked files.
- `--branch [base]` - changes of the current branch against the base (`base...HEAD`). The default base is `origin/HEAD`, otherwise `origin/main` / `origin/master` / `origin/dev`. If the branch was forked from another base (for example `dev`), pass it.
- `--commit [sha]` - one commit, `HEAD` by default.
- `--range <from> [to]` - `git diff <from> <to>`; without `to`, from `<from>` to the working tree together with untracked files.

Other:
- `--to <session>` - the name or id of the agterm tab with Claude that gets the comments ("master -> child session" mode). Without `--to` the current session handles the result.
- `--repo <path>` - the repository, if it is not the current one. With `--to`, take the repo of that tab (`cwd` from `agtermctl tree --json`).
- `--path <file>` - restrict review to a file relative to the repository root. Repeat for each file. The script saves the list in `paths.json` for `send`.
- `--json <file>` - machine-readable mode for one reviewer (not with `--both`). The reviewer answers with a JSON array `[{path, line, from?, side, severity, text}]` over the lines of the reviewed diff (`side`: `new` - the line number in the new version, `old` - a deleted line; `line: null` - a comment on the file; `severity`: `HIGH|MEDIUM|LOW`). When the reviewer is done, the script puts the array into `<file>`. An empty array means the status `no-findings`. This is how "Call a reviewer" in the agents-control diff works.
- `--context <file>` - a description of the task (requirements, clarifications from the user). The reviewer also checks the changes against the requirements and adds the section "Requirement coverage". Use it when the user asks to check that the business requirements are fully covered: write the original task and the user's answers into the file, without your own conclusions about the implementation.

The script picks up submodules by itself: for a changed pointer, the commit range of the submodule goes into the prompt; in `--raw`, also the dirty working trees of submodules.

What the reviewer looks for: bugs, regressions, races, edge cases, leaks, security, violations of the project rules. It checks two more things separately:
- new comments in the code (except toolchain directives);
- significant duplication: the same logic written twice, or something created again that the repository already has.

When you handle findings about code comments, delete those comments. Accept findings about duplication only if reuse of the existing code is really simpler and does not change behavior.

## Step 1. Start

For `--auto`, match the most recent task in the conversation and the user's note to files and commits in the target repository. Check `git status --porcelain`, `git diff HEAD`, new files, the current branch and `git log --oneline --decorate -20`. Verify candidates with `git show` or `git diff <base>...HEAD`. Unrelated edits and the latest commit alone do not determine the scope.

If neither the conversation nor the note identifies a task (for example after `/clear`) and the working tree has one coherent set of edits, choose `--raw` and explain why. For unrelated sets of changes or a clean tree, ask what to review. Do not guess a commit.

- All task changes are uncommitted - use `--raw`.
- One commit contains the entire task - use `--commit <sha>` even if newer commits exist.
- Several commits on a dedicated task branch - use `--branch <base>` with the actual base branch.
- The task covers part of the history or includes both commits and uncommitted changes - use `--range <parent-of-first-commit> [last-commit]`. Omit the end to include the working tree.

Check the files included in the chosen diff, including new files (`git status --porcelain -uall` for the working tree). If the diff includes unrelated changes, tell the user which files belong to the task and pass one `--path` per task file to `start`. Include both paths for a rename. If unrelated edits affect the same files and a narrower range cannot exclude them, clarify the scope before starting. In step 3a reject findings outside the task and leave unrelated edits untouched. In step 3b `send` passes the restriction to the child session.

Briefly state the chosen scope and why. Replace `--auto` with that scope before calling the script, preserve the reviewer selection and treat the note as text. If there are no task changes, report that and stop. If you cannot separate them from unrelated work, ask for clarification. In auto mode only commit fixes on explicit request. Otherwise use `no-commit` with `--to`.

Before the start, check that there is something to review: in `--raw`, `git status --porcelain` is not empty; in `--branch`, there are commits in `base..HEAD`. Otherwise report it and stop.

```bash
bash ~/.claude/skills/ag-review/scripts/ag-review.sh start [--claude|--codex|--both] [--raw|--branch [base]|--commit [sha]|--range <from> [to]] [--path <file>]... [--repo <path>] [--name <tab-prefix>] [--context <file>] [--json <file>]
```

The output is TSV: `dir`, `mode`, `scope` and one line `agent <name> <tab> <session-id> <review.md>` per reviewer. Remember `dir`. The tabs are named `<prefix>-codex` / `<prefix>-claude`; with `--to`, a handy prefix is `review-<child name>`.

## Step 2. Wait

Run it in the background (Bash with `run_in_background: true`), do not poll by hand:

```bash
bash ~/.claude/skills/ag-review/scripts/ag-review.sh wait <dir> 3600
```

The result is one line per reviewer: `agent <name> <status> <review.md>`, where `status` = `findings` | `no-findings` | `failed` | `timeout`.
- `failed` / `timeout` - look at the tab (`agtermctl session text --target <id>`), report the cause, do not invent a result. If the second reviewer finished, continue with it.
- All `no-findings` - report that there are no findings, close the tabs (section "Closing the tabs") and finish.

While you wait, tell the user in short that the review is running and in which tabs.

## Step 3a. Without `--to` - handle it in the current session

1. Read every `review.md` with the status `findings`. With `--both`, merge duplicates and note which reviewer found what. Right after reading, close the reviewer tabs (section "Closing the tabs").
2. Validate each finding against the code: does the scenario hold. Reproduce it if needed (tests, a run, the browser by the project rules).
3. Decide yourself for each one: fix or reject. Do not fix what needs a product decision or goes beyond the scope of the changes - note it in the report.
4. Check what you fixed (lint/typecheck/tests of the project).
5. Commit: with explicit `--branch` / `--commit`, a separate commit with only your fixes (`<context> Code review fixes` in the style of the repo messages), no stash and no push; in `--raw`, do not commit. The user's rules about commits win.
6. Report: for each finding, accepted or rejected and why, and the commit hash (if there was one).

## Step 3b. With `--to` - hand it to the child session

```bash
bash ~/.claude/skills/ag-review/scripts/ag-review.sh send <session> <dir> commit|no-commit
```

`commit` is for explicit `--branch` / `--commit`, `no-commit` is for `--raw` and `--auto`. The script finds the tab by name or id and sends its Claude a request to read all reviews with findings, merge duplicates, validate them, fix what is needed and report. If Claude there is busy, the message is queued.

After a successful `send`, close the reviewer tabs at once (section "Closing the tabs"): the child session reads `review.md` from `dir` and does not need the tabs.

To the user, in short: how many findings and of which severity, and which session got them. If you are a master session that watches its children, wait for the result of the child and retell it.

## Closing the tabs

If you miss `close`, the runner saves the log and exits one minute after a successful review. This timer skips failures and `--json` runs. If the user asks to keep the tab, set `AG_REVIEW_KEEP_OPEN=1` at launch.

```bash
bash ~/.claude/skills/ag-review/scripts/ag-review.sh close <dir>
```

Closes the tabs of the reviewers that finished. Before closing, it saves the full text of the tab to `<dir>/<agent>/log.txt`. The output is one line per reviewer:
- `closed` - the tab is closed, the log is saved;
- `gone` - the tab already closed manually or on timeout;
- `kept` - the reviewer still works (`timeout`), the tab stays open so that the process is not killed. Tell the user about it.

When to close: in 3a, as soon as you have read the `review.md` files; in 3b, after `send`; with all `no-findings`, at once. With `failed`, first look at the tab and name the cause, then close. Leave the tabs open only if the user directly asked to keep them.

## Pitfalls

- Run folders are created in `~/.agents-control/runs/ag-review.XXXXXX` (override with `AG_RUNS_DIR`), not in `$TMPDIR`. If you trust `~/.agents-control/runs` in Claude Code once (run `claude` there and agree), tabs with `--add-dir` on its subfolders do not ask about trust. `start` deletes folders older than 7 days by itself.
- Reviewer binaries are taken by absolute path from the calling environment (`CODEX_BIN`, `CLAUDE_BIN`): a non-interactive `zsh -l` has a different PATH and can find an old codex without `exec -o` - the script checks this.
- The prompt goes through stdin, not as an argument: otherwise quotes and `$(...)` break the call.
- Every `agtermctl session type/text` call goes only with `--target <id>`, otherwise the text lands in the user's active tab.
- Reviewer tabs are closed with `close`, the full log stays in `<dir>/<agent>/log.txt`.
- Reviewers are read-only: only the Claude that handles the result makes changes. For Claude this is the list of allowed tools above, for Codex the `read-only` sandbox.
- `run.sh` of a tab gets the repo path, the run folder and the binaries as quoted values: a path with a space, a quote, `$(...)` or a backtick is safe.
- House-style review rules are optional. The rule "no new code comments" and the demand to write the comments in plain technical English are in the prompt only when the style rules are installed (`"rules": { "style": true }` in `~/.agents-control/config.json`, set by `node install/install.mjs --with-style-rules`). Without them the reviewer looks for bugs and duplication only.
