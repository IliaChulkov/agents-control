---
name: status-page
description: Build a local HTML page with the status of the current work - tasks, their branches, tested in the browser or not, passed ag-review or not, merged into the target branch or not, plus live agterm agent tabs, the target branch history, worktrees, postponed items and loose ends. Run as `/status-page`. Use when the user writes "/status-page", "show the status of tasks/agents/branches as a page", "make a status page", "what is in progress and what is merged", or when several agents work in parallel and the user asks for an overview.
---

# /status-page - work status page

The main path is the agents-control service: tasks are the subtasks of the current card (`agc tasks push`, `agc task set`), live, with no rebuild. `~/.agents-control/bin/agc card` prints the card id, the link to the card is `http://127.0.0.1:7788/cards/<id>`. The fallback path is the builder `~/.claude/skills/status-page/scripts/build.py`: the page is one HTML file that needs no network. It takes the static part (tasks, notes) from JSON and the live part (branches, merged or not, agterm tabs, worktrees, target branch history) from git and `agtermctl` at build time. It is a snapshot: rebuild it after changes.

## Step 1. JSON with the status

The file is `<name>.status.json`. Put it next to the task files of the project (for example `.claude/tasks/status.json`), otherwise into `.claude/status/`.

```json
{
  "title": "Checkout",
  "target_branch": "release/checkout",
  "base": "main",
  "tasks": [
    {"id": "S1", "title": "Cart total", "branch": "fix/cart-total", "state": "done",
     "browser": true, "ag_review": true, "review_note": "1 HIGH, 1 MED: 1 fixed, 1 rejected"},
    {"id": "B1-B5", "title": "Order export", "branch": "fix/order-export", "state": "done",
     "browser": "n/a", "browser_note": "API only, npm test", "ag_review": true},
    {"id": "F2", "title": "Coupon field", "branch": "fix/coupon", "state": "fixing", "agent": "tab coupon",
     "browser": false, "ag_review": false}
  ],
  "later": [{"id": "F5", "title": "..."}],
  "rejected": [{"id": "V3", "title": "..."}],
  "notes": ["Nothing is pushed", "..."]
}
```

Fields:
- `title`, `target_branch` (the branch all the work is merged into; the page has a column for it), `base` (the commits of the target branch are counted from it; by default the default branch of the repo: `origin/HEAD`, then `main`, then `master`).
- `repo` - the path to the repo, by default the git root of the folder with the JSON. `agent_cwd_prefix` - which agterm tabs to show, by default the repo path (it also catches neighbor worktrees `<repo>-*`).
- A task: `id` and `title` are required. `state`: `todo | in_progress | review | fixing | testing | waiting | blocked | done`. `branch` - the branch of the task (the script computes the head and "merged or not" by itself). `browser` and `ag_review`: `true` / `false` / `"n/a"` / your own short text, `null` = unknown. `browser_note`, `review_note`, `agent`, `note` - strings under the cell.
- `later`, `rejected`, `notes` - optional lists.

Honesty matters more than a nice picture: set `browser: true` only if it really was checked in the browser (by you, or by an agent according to its report). For backend tasks set `"n/a"` and explain how it was checked. If you do not know, set `null`.

## Step 2. Send

First check the service: `~/.agents-control/bin/agc health`.

The service works (exit code 0) - send the same JSON to the board:

```bash
~/.agents-control/bin/agc tasks push <name>.status.json
```

The command prints the url (the subtasks of the card open at `/cards/<id>`; `~/.agents-control/bin/agc card` shows the id and the link) - give the user the link to the card. A push replaces the whole list of subtasks of the card, so send the full JSON. No card for the session (error 409) - the service does not see the session, check `agc card`. The service computes the branches, merged or not, agterm tabs and the target branch history by itself.

The service is not available (exit code 10) - the old path:

```bash
python3 ~/.claude/skills/status-page/scripts/build.py <name>.status.json --open
```

The HTML goes next to the JSON (`<name>.status.html`, for `status.json` - `status.html`), `-o` changes the path. The script validates `state` and the required fields.

To check the look in the browser (Claude in Chrome does not open `file://`): run `python3 -m http.server <port> --bind 127.0.0.1` in the page folder in the background, open the page, then stop the server. A rebuild from an unchanged template needs no check.

## Step 3. Keep it up to date

While the work goes on, update the status on every event (an agent finished, a review passed, merged, checked in the browser).

With the service - one task at a time, no rebuild (the task is written into the card of the current session; for a child agent, into the card of the parent; it is created if it is missing, and then `--title` is required):

```bash
~/.agents-control/bin/agc task set F2 --state testing --browser true --ag-review "1 MED fixed"
~/.agents-control/bin/agc task set S4 --title "Title" --branch fix/x --state in_progress --agent "tab f4"
```

Flags: `--title --state --branch --browser true|false|n/a|<text> --browser-note --ag-review --review-note --agent --note`. The card in the browser updates by itself. Give the user the link to the card and a short summary: what is done, what is in progress, what is not merged.

Without the service - edit the JSON and rebuild with build.py. Give the user the absolute path to the HTML and the same summary.
