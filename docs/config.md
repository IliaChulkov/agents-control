[← README](../README.md)

# Data and settings

Contents: [Data folder](#data-folder) · [config.json](#configjson) · [launch](#launch) · [summarizer](#summarizer) · [editor](#editor) · [home](#home) · [kb](#kb) · [tickets](#tickets) · [youtrack](#youtrack) · [pipeline](#pipeline) · [rules](#rules) · [remote](#remote) · [push](#push) · [voice](#voice) · [openai](#openai) · [Environment variables](#environment-variables)

## Data folder

Everything is in `~/.agents-control/`. The folder is readable only by you: the folder has mode `0700`, the database, `config.json`, logs and backups have mode `0600`. The service sets the modes on every start, and the installer sets them too.

| Path | What it holds |
| --- | --- |
| `agents.db`, `agents.db-wal`, `agents.db-shm` | The SQLite database: cards, events of hooks, votes, subtasks, review rounds, backlog. Each machine has its own. |
| `config.json` | The settings, see below. |
| `youtrack.env` | The YouTrack token and address, only if you use the YouTrack board. You create it. |
| `awake.json` | The timer of the "keep the Mac awake" button. |
| `logs/` | `server.out.log` and `server.err.log` of the launchd service. |
| `backup/<time>/` | The previous `~/.claude/settings.json`, and your own skills and rules that the installer replaced. |
| `shots/<card>/` | Before / after screenshots. |
| `uploads/` | Images that you attached to a message or to the new session form. Removed after 30 days. |
| `prereview/` | Drafts of the reviewer that you called from the diff, until you handle them. |
| `tmp/` | Temporary files of the service, for example sound for voice input. |
| `runs/` | Run folders of `/ag-review` and `/ag-test`: prompts, logs, reports. `AG_RUNS_DIR` sets another place. |
| `remote/` | The tunnel key, the known hosts and the password of remote access. Only after `agc remote setup`. |
| `overrides/<skill>.md` | Your personal rules for a skill, see below. |
| `bin/agc` | A link to the CLI in the repo. |

A database from a pre-release build is upgraded on first open.

Personal rules for a skill go to `~/.agents-control/overrides/<skill>.md`. They are not in the repo. `release-note` works this way now: the common skill writes a post in a simple format, and the override sets your channel, style, component names and links. The override wins over the common skill. What the override does not cover comes from the common skill.

## config.json

`~/.agents-control/config.json` is one JSON object. Every key is optional. The service skips folders that do not exist and values of a wrong type silently.

After an edit restart the service: `~/.agents-control/bin/agc service restart`. Two keys need no restart: `lang` (switch it with `agc lang` or **Settings → General → Language**) and `rules.style` (switch it with the installer).

On the first install the installer writes this file:

```json
{
  "port": 7788,
  "launch": { "cwd": "~", "dirs": [], "pickRoots": ["~"], "agent": "claude" },
  "lang": "en",
  "rules": { "style": false }
}
```

An existing `config.json` is never overwritten: the installer only adds `lang` when it is missing, and changes `lang` or `rules.style` when you pass the flag.

Top-level keys:

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `port` | number | `7788` | The port of the service on `127.0.0.1`. After a change run the installer again: it prints the new address. |
| `lang` | `"ru"` or `"en"` | `"en"` | The language, see [Language](../README.md#language). `AGC_LANG` wins. |
| `launch` | object | see [launch](#launch) | The new session form and the subtask form. |
| `launchDirs` | list of strings | `[]` | Old name of `launch.dirs`. It is still read. |
| `summarizer` | `false`, `true` or object | on | Automatic titles and summaries, see [summarizer](#summarizer). |
| `editor` | string | first installed editor | The application for "open in the editor", see [editor](#editor). |
| `home` | object | see [home](#home) | The projects board. |
| `kb` | object | off | The "Update KB" button, see [kb](#kb). |
| `tickets` | object | `{}` | Links for ticket numbers in titles, see [tickets](#tickets). |
| `youtrack` | object | off | The YouTrack board, see [youtrack](#youtrack). |
| `pipeline` | object | see [pipeline](#pipeline) | Commands of the column auto-check. |
| `rules` | object | `{ "style": false }` | Optional style rules, see [rules](#rules). |
| `remote` | object | off | Remote access, see [remote](#remote). |
| `push` | object | off | Push notifications, see [push](#push). |
| `voice` | object | see [voice](#voice) | Voice input. |
| `openai` | object | off | [Read replies aloud](#openai) with the OpenAI API. |

### launch

```json
"launch": {
  "cwd": "~/work",
  "dirs": ["~/git/backend", "~/git/web"],
  "pickRoots": ["~/git", "~/work"],
  "agent": "claude",
  "claude": { "model": "sonnet", "effort": "high", "models": ["sonnet", { "id": "opus", "label": "Opus" }] },
  "codex": { "model": "gpt-5-codex", "effort": "high" },
  "kilo": { "enabled": true, "model": "my-provider/my-model" }
}
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `launch.cwd` | string | `~` | The default folder of a new session. |
| `launch.masterCwd` | string or `false` | `launch.cwd` | When starting a task here, choose its project automatically. Use `false` to disable routing. |
| `launch.dirs` | list of strings | `[]` | Folders that are always shown as chips in the form. |
| `launch.pickRoots` | list of strings | `["~"]` | The folders from which the Finder folder picker opens. |
| `launch.agent` | `"claude"`, `"codex"` or `"kilo"` | `"claude"` | The agent that the form preselects. |
| `launch.claude.model` | string | not set | The model of a new Claude Code session. Not set means "CLI default": the agent starts with no `--model` and no `--effort`, so your own Claude Code settings decide. The installer writes no model. |
| `launch.claude.effort` | `low`, `medium`, `high`, `xhigh`, `max` | `high` | The effort. It applies only next to a model picked by hand. |
| `launch.claude.models` | list | built-in list | Your own list of models in the form. It replaces the built-in list. An item is a string with the id, or `{ "id", "label" }`. Use it if your account lacks some model. |
| `launch.codex.model` | string | not set | The same for Codex. Not set: `codex` starts with no model and no effort, and `~/.codex/config.toml` decides. |
| `launch.codex.effort` | `low`, `medium`, `high`, `xhigh` | from `~/.codex/config.toml`, else `high` | The effort next to a model picked by hand. |
| `launch.codex.models` | list | the Codex models cache | Your own list of Codex models. |
| `launch.kilo.enabled` | boolean | `false` | Turns on [Kilo CLI](https://kilo.ai) as a third agent. It appears in the new session form, in the subtask form and in `agc launch --agent kilo`. The chat of its cards is read from `~/.local/share/kilo/kilo.db`. |
| `launch.kilo.model` | string | `model` of `~/.config/kilo/kilo.jsonc` | The model. Kilo always needs a model and has no effort. |
| `launch.kilo.models` | list | providers of `~/.config/kilo/kilo.jsonc` | Your own list, items like `<provider>/<model>`. |

The form shows the chip "CLI default" first when the model is not set. `agc launch` without `--model` does the same.

For a top-level task with a prompt in the master folder, the server makes one extra model request before opening agterm or creating a worktree. It sends the task text and candidate names and paths from the configured launch folders, visible board columns and recent repositories. For a column path ending in `/*`, it also checks direct child folders with a `.git` directory. It considers up to 80 candidates. The model can only pick an existing folder by number. An ambiguous match, a timeout or `"summarizer": false` keeps the session in the master folder. Launches in other folders, child tasks, YouTrack issues and Kilo sessions keep their working directory and skip this request.

### summarizer

The summarizer writes the title, the summary and the stage of each card, and the short briefs of subtasks. It runs your own `claude -p` (for Codex cards `codex exec`) with your account, so it uses the limit of your plan. The card text goes to the model through that command.

For internal Claude calls the controller reads only `env.HTTP_PROXY`, `env.HTTPS_PROXY`, `env.NO_PROXY` and their lowercase equivalents from `~/.claude/settings.json` or `$CLAUDE_CONFIG_DIR/settings.json`. The service environment takes precedence. Hooks and tools remain disabled.

Opening an idle Codex card or viewing it in Inbox can also run `codex exec` to suggest a quick reply. The model receives the task title, the latest user prompt and the agent's last answer. This uses your plan quota. The service caches the suggestion for that turn. Set `"summarizer": false` to disable both summaries and Codex quick replies.

| Value | Meaning |
| --- | --- |
| `"summarizer": false` | Off. Under the title the card shows the current step, the last answer or the request. |
| `"summarizer": true`, or no key | On with the defaults. |
| `"summarizer": { ... }` | On with your values, see the table. |

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `summarizer.claudeModel` | string | `"haiku"` | The model of `claude -p` for Claude Code cards, subtask briefs and session names. |
| `summarizer.codexModel` | string | `"gpt-6-luna"` | The model for Codex card titles, summaries and quick replies. |
| `summarizer.renameSession` | boolean | `true` | After a card rename the service types `/rename <slug>` into the Claude session. `false` stops this. |

The first automatic summary sets the title once. After that only the agent (`agc card --title`) or you change it.

### editor

`editor` is the name of a macOS application, for example `"Visual Studio Code"`, `"Cursor"` or `"WebStorm"`. The card button "open the folder in the editor" (`v`), the `o` key in the diff and Cmd+Click on a file in the chat use it.

Without the key the service takes the first installed application of this list, in `/Applications` and `~/Applications`: IntelliJ IDEA Ultimate, IntelliJ IDEA, IntelliJ IDEA CE, WebStorm, PyCharm, PyCharm CE, GoLand, PhpStorm, RubyMine, CLion, Rider, RustRover, Fleet, Visual Studio Code, Cursor, Zed, Sublime Text.

If none is found, the button is called "Folder" and opens Finder, and files open with their default application.

A jump to a line works in IntelliJ IDEA, VS Code, Cursor, Windsurf, VSCodium, Zed, other JetBrains IDEs and Sublime Text.

### home

```json
"home": {
  "start": true,
  "title": "My projects",
  "columns": [
    { "name": "Backend", "cwd": "~/git/backend", "paths": ["~/git/backend-tools"] },
    { "name": "Other", "cwd": null, "fallback": true }
  ],
  "kbColumns": ["Research"]
}
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `home.start` | boolean | `true` | Projects opens at `/` by default. Set to `false` to open the stage board. Direct links to `/board` and `/projects` work in both modes. |
| `home.title` | string | "Projects" | The name of the tab. |
| `home.columns` | list | `[]` | The starting columns. They are added once, to an empty board. After that edit columns in the interface. An item is a name, or an object. |
| `home.columns[].name` | string | required | The column name. |
| `home.columns[].cwd` | string | none | The folder of the column. The "+" button of the column starts a session here, and cards of this repo go to the column. |
| `home.columns[].paths` | list of strings | `[]` | Extra folders of the column, up to 20. A folder like `~/git/*` takes all repos inside. |
| `home.columns[].fallback` | boolean | `false` | The column that takes every card that fits no other column. Only one column has it. |
| `home.kbColumns` | list of strings | `[]` | Column names where closing the tab asks for confirmation first if "Update KB" was not pressed. It works only with `kb.prompt`. |

### kb

`"kb": { "prompt": "<text>" }`. The text is what the "Update KB" button sends to the agent: your own instruction how to save what the session learned into your knowledge base. Up to 8000 characters.

The feature exists only with this key: the button, the `b` shortcut, the marker on the card, the counters and the close confirmation for `home.kbColumns`. Without it `POST /api/cards/:id/kb` answers 409.

### tickets

Link templates for ticket numbers in card titles. This works with any tracker.

```json
"tickets": {
  "ABC": "https://jira.example.com/browse/{id}",
  "#": "https://github.com/org/repo/issues/{n}"
}
```

The key is the prefix of the number in capital letters (`ABC` for `ABC-12`), or `#` for numbers like `#123`. The value is an `http` or `https` address with `{id}` (the whole number) or `{n}` (the digits only). A title that starts with such a number shows it as a link.

### youtrack

YouTrack is optional. The "YouTrack board" tab, the `g y` shortcut and its help group are hidden unless `youtrack.query` and `youtrack.agile` are both set. How the board works: [YouTrack board](board.md#youtrack-board).

```json
"youtrack": {
  "query": "for: me #Unresolved",
  "agile": "123-45",
  "cwd": "~/projects/my-project"
}
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `youtrack.query` | string | none | The search query for your issues. |
| `youtrack.agile` | string | none | The id of the agile board. Its columns become the columns of the tab. |
| `youtrack.cwd` | string | none | The folder where "+ New session for the issue" starts the agent. |
| `youtrack.envFile` | string | `~/.agents-control/youtrack.env` | The file with the token and the address. |

The token file has two lines:

```
YOUTRACK_TOKEN=...
YOUTRACK_URL=https://youtrack.example.com
```

Both lines are required. There is no default host. The token needs the rights to read issues and to change State. The service reads the file on every call and does not store the token.

### pipeline

```json
"pipeline": { "review": "/ag-review --claude --raw", "test": "/ag-test --claude" }
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `pipeline.review` | string that starts with `/` | `/ag-review` | The command of the "review" step of the [column auto-check](board.md#column-auto-check). |
| `pipeline.test` | string that starts with `/` | `/ag-test` | The command of the "testing" step. |

### rules

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `rules.style` | boolean | `false` | The optional style rules are installed, see [Optional style rules](../README.md#optional-style-rules). Do not edit it by hand: `node install/install.mjs --links-only --with-style-rules` or `--no-style-rules` changes the key and the links together. |

With `rules.style: true` the service also adds to the prompts of subtasks the demand for before / after screenshots of UI changes and for plain technical English, `/ag-review` adds the rule "no new code comments", and `/ag-test` asks for the report in plain technical English.

### remote

`agc remote setup` writes this block, see [Phone](phone.md). You can change `name`, `color`, `user` and `entryPort` by hand.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `remote.url` | string | none | The public `https` address of the board. Push notifications link to it. |
| `remote.name` | string, up to 24 characters | none | The machine name: in the PWA name and in pushes. |
| `remote.color` | `#rrggbb` | none | The color of the PWA icon and header. |
| `remote.user` | string | `agc` | The login of the remote entry. |
| `remote.entryPort` | number | `port + 1` | The local port of the entry for the tunnel. |
| `remote.ssh`, `remote.domain`, `remote.port`, `remote.httpsPort` | | | Written by `agc remote setup` for its own later runs: the server, the domain, the tunnel port and the HTTPS port. |

### push

Off without the block. The example and what a push sends: [Push notifications](phone.md#push-notifications).

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `push.ntfy.server` | string | required | The address of the ntfy server. |
| `push.ntfy.topic` | string | required | The topic: letters, digits, `_` and `-`, up to 64 characters. |
| `push.ntfy.token` | string | none | The access token of the ntfy server. |
| `push.reasons` | list | all | Which reasons send a push: `question`, `plan`, `permission`, `blocked`, `vote`, `answered`. |
| `push.delaySec` | number | `20` | The pause before a push, up to 3600. |
| `push.idleSec` | number | `120` | A push goes only when the Mac was idle longer than this, up to 86400. `0` always sends. |

### voice

```json
"voice": { "model": "~/models/ggml-large-v3-turbo.bin", "language": "auto", "prompt": "agents-control, branch, review" }
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `voice.enabled` | boolean | `true` | `false` hides the microphone button. |
| `voice.model` | string | found by itself | The path of a whisper model file, or of a TinyASR model `*.tzf`. |
| `voice.modelDirs` | list of strings | `[]` | Folders where the service looks for `ggml-*.bin` when `voice.model` is not set. After them it looks in the model folder of the OpenSuperWhisper application. |
| `voice.whisper` | string | found by itself | The path of `whisper-cli`. |
| `voice.tinyasr` | string | found by itself | The path of `osw-tinyasr`, which runs a `*.tzf` model. By default the service takes it from the OpenSuperWhisper application. |
| `voice.ffmpeg` | string | found by itself | The path of `ffmpeg`. |
| `voice.language` | string | `"auto"` | The language of the speech: `auto` or a code like `en`, `ru`. |
| `voice.prompt` | string | none | Words that help the recognition: names, terms. |

What you need to install: [Voice input](phone.md#voice-input).

### openai

To enable the speaker button in cards and the inbox, add this field to `~/.agents-control/config.json` on the Mac, replace the placeholder with your OpenAI API key and run `~/.agents-control/bin/agc service restart`.

```json
"openai": { "token": "YOUR_OPENAI_API_KEY" }
```

Without a nonempty token the button is hidden. The phone uses the same authenticated connection as the board. The key stays on the Mac. Anyone with access to the board can use this paid API feature.

Tapping the speaker sends the selected message (including choices for questions) to OpenAI in parts, skipping fenced code blocks and URLs. The player preloads the next part and discards old audio when the cache fills up. Replaying a long message may incur additional charges. The Mac uses [Realtime](https://developers.openai.com/api/docs/guides/realtime-conversations) with `gpt-realtime-2.1-mini` and the AI voice Marin. The wording can vary. Audio plays on the device that requested it. Install ffmpeg on the Mac to reduce mobile data usage with MP3. WAV works without it.

## Environment variables

The launchd service gets only `AGC_HOME` and `PATH` from the installer. The other variables are for `agc`, for the skills and for a development instance.

| Variable | Meaning |
| --- | --- |
| `AGC_HOME` | The data folder instead of `~/.agents-control`. The service, `agc`, the installer and the hook read it. |
| `AGC_PORT` | The port. It wins over `port` of `config.json`. |
| `AGC_LANG` | `ru` or `en`. It wins over `lang` of `config.json`. |
| `AGC_AGTERMCTL` | The path of `agtermctl`, if it is not in a standard place. |
| `AGC_CLAUDE_BIN`, `AGC_CODEX_BIN` | The `claude` and `codex` commands that the summarizer runs. |
| `CODEX_HOME` | The Codex folder instead of `~/.codex`: the installer writes its rule block there, the service reads the Codex settings there. |
| `AGC_WEB_PORT` | Development only: lets the Vite dev server write to the API, see [CONTRIBUTING.md](../CONTRIBUTING.md). |
| `AG_RUNS_DIR` | The folder for runs of `/ag-review` and `/ag-test` instead of `~/.agents-control/runs`. |
| `CODEX_BIN` | The `codex` command for `/ag-review` and `/ag-test`. |
| `AG_TEST_EXTRA_TOOLS` | Extra allowed tools for the tester of `/ag-test`, comma-separated. For example the Figma tools, which are off by default. |
| `AG_TEST_WORKER_MODEL`, `AG_TEST_WORKER_EFFORT` | The model and the effort of the `/ag-test` workers. Defaults: `sonnet`, `low`. |

The service and the skills set these for the agents that they start. A person does not need them: `AGC_PARENT_SESSION`, `AGC_ROLE`, `AGC_TASK` (a child session of a card), `AGC_ISSUE` (a session for a YouTrack issue), `AGC_INTERNAL` (a service call that the board ignores).
