[← README](../README.md)

# The agc command

Contents: [Where it is](#where-it-is) · [Service](#service) · [Cards](#cards) · [New sessions and backlog](#new-sessions-and-backlog) · [Votes](#votes) · [Subtasks and child sessions](#subtasks-and-child-sessions) · [Review](#review) · [Screenshots, artifacts, images](#screenshots-artifacts-images) · [Remote access and push](#remote-access-and-push) · [Language](#language) · [Environment and exit codes](#environment-and-exit-codes)

`agc` is the command line of agents-control. You use a few commands: `agc service`, `agc open`, `agc lang`, `agc remote`. Agents use most of the others: the rules that the installer links into `~/.claude/rules` tell them when.

`agc --help` prints the full list in the current language.

## Where it is

The installer links the command to `~/.agents-control/bin/agc`. To type the short name `agc`, add this line to `~/.zshrc`:

```bash
export PATH="$HOME/.agents-control/bin:$PATH"
```

## Service

| Command | What it does |
| --- | --- |
| `agc service start [--open]` | Starts the launchd service and waits until it answers. Does nothing if the service already runs. |
| `agc service stop` | Stops the service. |
| `agc service restart [--open]` | Restarts the service. Use it after an edit of `config.json`. |
| `agc service status` | Prints the launchd state and the health answer. Exit code 0: the service answers. Exit code 10: it does not. |
| `agc health` | Prints the health JSON of the service: version, data folder, whether agterm is found. |
| `agc open [path]` | Opens the board in the browser, or a page of it, for example `agc open /inbox`. |

`--open` opens the board after the start. The `/agents-start` and `/agents-stop` skills do the same from a Claude Code session.

## Cards

`agc statusline` reads Claude Code status line JSON from stdin and reports only the session ID and context window size. With `--pipe` it also forwards the original input to the next command, even when the service is offline. The installer configures this automatically.

| Command | What it does |
| --- | --- |
| `agc sessions` | Prints a table of the sessions that the board knows. |
| `agc card` | Prints the card of the current session. |
| `agc card [--title ..] [--summary ..] [--emoji ..] [--stage planning\|working\|testing\|review\|done\|auto]` | Changes the title, the summary or the stage. `auto` brings the automatic stage back. |
| `agc card --issue PROJ-123` | Links the card to a YouTrack issue: the card appears at the issue on the YouTrack board, and the number goes to the start of the title. `--issue none` unlinks it. |

The card is the session of the tab where the command runs. A child agent changes the card of its parent.

## Concurrent sessions

`agc mailbox` lists other active and waiting agents on this Mac with their project, folder, branch and task. Add `--all` to include idle agents. Use `agc mailbox set "Fix validation in login.ts"` for a note of up to 160 characters for this turn. Leave out secrets. The note lives in memory until the next prompt or service restart. For agents without prompt timestamps it expires when work ends. Without a note, peers see the task or card title set by the user, agent or summarizer. If unavailable, they see the folder name.

The controller also mirrors active notices to local agent panes via `agtermctl msg` where supported. It removes its outdated notices and leaves other messages alone. On older terminals, use `agc mailbox` directly.

## New sessions and backlog

| Command | What it does |
| --- | --- |
| `agc launch [--cwd <folder>] [--prompt <text> \| --prompt-file <file\|->] [--name ..] [--agent claude\|codex\|kilo] [--model ..] [--effort ..] [--no-wait]` | Starts a new session in a separate agterm tab, like the "New session" form. The board gets a separate card, not a child one. |
| `agc backlog add --title .. [--prompt <text> \| --prompt-file <file\|->] [--cwd <folder> \| --project <name>]` | Saves a task without starting it. Specify a folder or project, or use the current session repo by default. |
| `agc backlog projects` | Lists folders and names for `--project` from folder names, origin repository names and board columns with a launch folder. Use `--cwd` for ambiguous names. |
| `agc backlog list` | Prints the open backlog tasks. |

`agc launch`: the default folder is the current one. The agent, the model and the effort come from the settings of the form, see [launch](config.md#launch). Without `--model` the agent starts with the default model of its own CLI. The task is up to 12000 characters: put a longer one into a file and give the agent the path. The command waits for the card for up to 45 s and prints its link. `--no-wait` does not wait.

## Votes

| Command | What it does |
| --- | --- |
| `agc vote create <file.vote.json> [--open]` | Creates a vote from a JSON file and prints its id and link. |
| `agc vote update <id> <file.vote.json>` | Changes the items of a vote that has no answer yet, in place. The id and the link stay the same, and an open page refreshes itself. |
| `agc vote wait <id> [--timeout 1800]` | Waits for the answer. Exit code 2 on a timeout. |
| `agc vote get <id>` | Prints the vote with the answer. Exit code 3 if there is no answer yet. |
| `agc vote list` | Prints the votes. |
| `agc vote tasks <id> [--decision approve]` | Turns the items of the answer into subtasks of the card. By default the items of the `approve` group. |
| `agc vote delete <id>` | Deletes the vote. |

The format of the JSON file is in the `/vote-page` skill. See also [Votes](board.md#votes).

## Subtasks and child sessions

| Command | What it does |
| --- | --- |
| `agc task set <id> [--title ..] [--state ..] [--branch ..] [--browser true\|false\|n/a\|<text>] [--browser-note ..] [--ag-review ..] [--review-note ..] [--agent ..] [--note ..]` | Creates or changes a subtask in the card of the current session. |
| `agc tasks push <status.json>` | Writes the whole table of subtasks from a file. The `/status-page` skill uses it. |
| `agc child-register` | Marks the current agterm tab as a service tab of a card (from `AGC_PARENT_SESSION`, `AGC_ROLE`, `AGC_TASK`). Agents without Claude Code hooks, for example Codex, need it. |
| `agc ask-parent "<question>" [--option "<option>"]...` | From a subtask: types the question into the tab of the parent. After the command the subtask ends its turn and waits for the answer in a new message. |
| `agc child reply <S1> "<answer>"` | The parent answers the question of the subtask. |
| `agc child escalate <S1> [--note "<why>"]` | The parent hands the question to you. |

A question that the parent did not answer in 15 minutes goes to you by itself. See [Subtasks](board.md#subtasks).

## Review

| Command | What it does |
| --- | --- |
| `agc review reply <number\|qN> "<text>" [--round <n>]` | The agent answers in the thread of a diff comment. `<number>` is the number of the comment in the last review round ("1.", "2." in the message). `--round` selects an older round. `qN` is the number of a question about a hunk. |

You see the answer in the diff under the comment, see [Review rounds](board.md#review-rounds).

## Screenshots, artifacts, images

| Command | What it does |
| --- | --- |
| `agc shot add <file.png> --before\|--after [--label <screen>] [--task <S1>] [--card <id>]` | Attaches a screenshot to the card for the "Before / after" section. Use the same `--label` for the same screen. The file is copied. The task defaults to `AGC_TASK` or the registered child task. Codex sends `CODEX_THREAD_ID`. When several cards share the folder and the caller cannot be identified, pass `--card <id>` and optionally `--task <S1>`. |
| `agc artifact add <file\|url> [--title ..]` | Shows a file or a link in the "Artifacts" list of the card. The file is not copied. Documents that an agent writes with the `Write` tool get there by themselves. |
| `agc img mark <shot.png> [--rect x,y,w,h[:label]]... [--arrow x1,y1,x2,y2[:label]]... [--text x,y:text]... [--crop x,y,w,h] [--frame WxH] [--color #e5252a] [-o out.svg]` | Draws frames, arrows and labels over a screenshot and writes an svg with the image inside. Prints the path and a ready `![](path)` for an answer or a vote. Works without the service. |
| `agc img size <file>` | Prints the size of an image in pixels. |

`agc img mark`: the coordinates are in pixels of the image. With `--frame WxH` they are in the coordinate frame of a screenshot of this size, for example one from Claude in Chrome.

## Remote access and push

| Command | What it does |
| --- | --- |
| `agc remote setup --ssh <root@server> --domain <domain> --name <machine name> [--color #rrggbb] [--https-port 443\|8443] [--port 17788] [--allow ip,ip,..] [--user agc]` | Opens this Mac to your phone through your server. |
| `agc remote status` | Shows the tunnel, the entry and the answer from outside. |
| `agc remote allow <ip>..`, `agc remote deny <ip>..` | Adds or removes addresses in the IP allowlist. |
| `agc remote password [--rotate]` | Copies the password to the clipboard. `--rotate` makes a new one and signs every device out. |
| `agc remote remove [--force]` | Removes the site, the key, the tunnel and the password. |
| `agc push test` | Sends a test push to ntfy. A tap on it opens the inbox. |

The server requirements and the details: [Phone](phone.md).

## Language

`agc lang` prints the language, `ru` or `en`. `agc lang ru` or `agc lang en` switches the language of the interface, of `agc`, of the skills and of the rules. It works without the service too.

## Environment and exit codes

`agc` reads `AGC_PORT`, `AGC_HOME` and `AGC_LANG`, see [Environment variables](config.md#environment-variables). It finds the current session by `CLAUDE_CODE_SESSION_ID`, `AGTERM_SESSION_ID` and `AGTERM_PANE`, which Claude Code and agterm set.

| Exit code | Meaning |
| --- | --- |
| 0 | ok |
| 1 | error |
| 2 | timeout of a wait |
| 3 | no answer yet |
| 10 | the service does not answer |
