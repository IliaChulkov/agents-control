# agents-control

English | [Русский](README.ru.md)

A board for people who run many coding agents at once. You see which agent waits for you, and you answer all of them from one inbox. You review an agent's diff like a pull request: comments on lines, rounds, approve. An agent can hand out subtasks to other agents, and you see them in its card.

Technically it is a local macOS service on `127.0.0.1:7788`. All data stays on your Mac.

![The projects board with cards of agent sessions](docs/img/board.png)

- [Visual tour](docs/tour.html): one task from start to commit, in pictures. Open it locally after the clone: `open docs/tour.html`. If GitHub Pages is enabled for the repository, it is also at https://IliaChulkov.github.io/agents-control/docs/tour.html.
- You are an AI agent and the user asked you to install this repo: follow [INSTALL.md](INSTALL.md).

## Requirements

**Sessions must run in tabs of the agterm terminal. The board drives agents through it.** [agterm](https://github.com/umputun/agterm) is a native macOS terminal with a control command, `agtermctl`: the service uses it to start sessions, to type messages and to read dialogs.

Required. Without these the installer stops:

- macOS. The service lives in launchd.
- agterm with `agtermctl`. The pre-built agterm release needs an Apple Silicon Mac with macOS 14 or later.
- [Claude Code](https://code.claude.com/docs/en/setup). It needs a paid Claude plan. The `claude` command must be in the PATH of the login shell (`/bin/zsh -lic`).
- Node.js >= 22.12 with npm.
- git.

Optional. The installer only warns:

- The agterm plugin for Claude Code and Claude in Chrome (Google Chrome, the extension from https://claude.ai/chrome, `/chrome` in `claude` with "Enabled by default"), for `/ag-test`.
- `jq`, for `/ag-review` and `/ag-test`: `brew install jq`.
- [codex](https://github.com/openai/codex), for Codex sessions and `/ag-review --codex`. Without it the reviewer is Claude.
  Reading compressed Codex sessions (`.jsonl.zst`) requires Node.js with built-in Zstandard support (22.15+ on the 22.x line or 24+). The service streams archives without extracting files to disk. It accepts up to 256 MiB of decompressed history per archive and 40 MiB per line. Codex handles resuming the session.
- `python3`, for the offline mode of `/vote-page` and `/status-page`. Xcode with a simulator, for `/ag-test --ios`.
- [TinyASR RU IT](#tinyasr-ru-it) for local Russian dictation with English technical terms.

## Quick start

```bash
brew install --cask umputun/apps/agterm
git clone https://github.com/IliaChulkov/agents-control.git
cd agents-control
claude
/install
```

Then open http://127.0.0.1:7788. Type the last line, `/install`, inside the Claude Code session.

## Install in detail

The steps start from a clean Mac. Skip what you already have.

1. Install git and the compiler for native npm modules: `xcode-select --install`.
2. Install Node.js 22.12 or newer. With [nvm](https://github.com/nvm-sh/nvm): `nvm install 22 && nvm alias default 22`. Or `brew install node`, or the installer from https://nodejs.org. Check: `node -v`.
3. Install Claude Code by its [setup guide](https://code.claude.com/docs/en/setup). Run `claude` once and log in.
4. Install agterm: `brew install --cask umputun/apps/agterm`. The cask also installs `agtermctl`. Without Homebrew: download the `.dmg` from the [agterm releases page](https://github.com/umputun/agterm/releases), drag `agterm.app` into `/Applications`, start agterm and choose **Help ▸ Install Command Line Tool…**.
5. For `/ag-test` add the agterm plugin to Claude Code: `claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm`. Do not also use **Help ▸ Install Agent Skill…** in agterm: one route only.
6. Check that the login shell finds everything. The command must print four paths: `/bin/zsh -lic 'command -v agtermctl claude git node'`
7. Start agterm. In an agterm tab clone the repo and start Claude Code in its root:

   ```bash
   git clone https://github.com/IliaChulkov/agents-control.git
   cd agents-control
   claude
   ```

8. Type `/install`. The skill picks the language, asks you about the optional style rules, checks the environment, installs dependencies, builds the project, runs the tests and runs the installer. Claude asks your permission for the commands it runs: read them and allow them. `/install` works only when `claude` runs in the repo root.
9. Open http://127.0.0.1:7788.

The manual way does the same without the tests and the questions:

```bash
npm ci && npm run build && node install/install.mjs
```

What to know about the installer (`install/install.mjs`):

- It does not build the project. Run `npm ci && npm run build` first, or it stops.
- It checks the Node.js that runs it: older than 22.12 is an error. It warns when `node` of the login shell is older or missing.
- It stores the path of this `node` in the launchd plist. The service runs with it.
- Flags: `--lang ru|en` sets the language, `--with-style-rules` and `--no-style-rules` turn the optional style rules on and off, `--dry-run` shows what would be done and changes nothing, `--no-launchd` skips launchctl, `--links-only` only refreshes the skills and the rules, `--force` installs even if a required tool is missing. `node install/install.mjs --help` prints the list.
- Do not move the repo folder afterwards. The service, the skills and the hooks run from it. If you move it, run the installer again.

## What the install changes on your Mac

- `~/.claude/settings.json` gets the Claude Code hooks and a `statusLine` command that reports the session ID and context window size. The installer backs up the file and passes the original input to any existing status line command. Uninstall restores that command.
- `~/.claude/skills`: links to the skills `ag-review`, `ag-test`, `vote-page`, `status-page`, `release-note`, `agents-start`, `agents-stop`, `agents-remote`. If `~/.agents/skills` (Codex) has no `ag-review`, `ag-test` or `release-note`, these three are also installed there. For Russian, the installer copies `SKILL.ru.md` to a regular `SKILL.md` file for those three Codex skills, including folders shared with Claude. Codex skips symlinks to the file itself. After updating the repository, run `node install/install.mjs --links-only` to refresh the copies.
- `~/.claude/rules`: one required rule, `agents-control.md`. It only tells an agent how to work with the board.
- `~/Library/LaunchAgents/com.agents-control.plist`: the launchd agent. The service starts at login and restarts after a crash.
- `~/.agents-control`: the database, `config.json`, logs, backups and the `agc` command. See [docs/config.md](docs/config.md#data-folder).

Your own skills and rules with the same names are not lost: the installer moves them to `~/.agents-control/backup/<time>/` and prints where.

### Optional style rules

The style rules are three more files for `~/.claude/rules` and a rule block in `~/.codex/AGENTS.md`. They make agents write to you in plain technical English, attach before and after screenshots for UI changes, put side work into the backlog, and ask through AskUserQuestion and `/vote-page`.

They affect every Claude Code session in every project, not only this one. So they are off by default. Turn them on or off at any time:

```bash
node install/install.mjs --links-only --with-style-rules
node install/install.mjs --links-only --no-style-rules
```

## First steps

1. Open a new agterm tab, start `claude` in any project and send a prompt. A card appears on the board in a few seconds.
2. Click the card to see the chat, the subtasks and the git state.
3. Open "Inbox" to answer every agent that waits for you, one after another.
4. Press "Diff" on a card to review the changes and send comments. `?` shows the shortcuts of the current page.

## TinyASR RU IT

[TinyASR RU IT](https://huggingface.co/alesha-pro/TinyASR-RU-IT) recognizes Russian speech mixed with English technical terms. You can dictate from your phone too. The Mac running the controller transcribes the audio locally without an API key. This setup switches voice input from Whisper to TinyASR.

Open the repository root on the Mac running the controller. Install only the missing dependencies. The build requires Rust and Cargo with [Rust 2024](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/) support (1.85 or newer). Transcription requires `ffmpeg`.

```bash
brew install ffmpeg rust
bash scripts/tinyasr-ru-it.sh
```

The [script](scripts/tinyasr-ru-it.sh) downloads the model and [three supporting files](https://huggingface.co/TelegramMessenger/TinyASR/tree/main/models), decompresses them and verifies their SHA-256 checksums. It builds `osw-tinyasr` from the [OpenSuperWhisper source](https://github.com/Starmel/OpenSuperWhisper/tree/bfb277bbb4f2f08145322b7a3a1025157b35396c/TinyASR). You can skip installing the app. The files take about 45 MB in `~/.agents-control/models/tinyasr-ru-it/`.

Running the script again replaces model files with incorrect checksums, rebuilds an outdated or damaged engine and checks that the model loads. Reserve the `tinyasr-ru-it` directory for this build.

Merge these `voice` fields into `~/.agents-control/config.json`. Keep your other settings. If you use Whisper, save the previous values so you can switch back. If you set `AGC_HOME`, replace `~/.agents-control` throughout these instructions with its absolute path, including the paths to the configuration file and the `agc` command. Use the actual path in JSON because the controller does not expand environment variables there.

```json
{
  "voice": {
    "enabled": true,
    "model": "~/.agents-control/models/tinyasr-ru-it/en-ru-uk.tzf",
    "tinyasr": "~/.agents-control/models/tinyasr-ru-it/osw-tinyasr",
    "language": "ru"
  }
}
```

If `command -v ffmpeg` returns a path outside `/opt/homebrew/bin` and `/usr/local/bin`, set `voice.ffmpeg` to that absolute path.

Run `~/.agents-control/bin/agc service restart`, then `~/.agents-control/bin/agc health`. Check for `"voice":true`. Reload any open controller page, open a card, tap the microphone and dictate a sentence. When you stop recording, the text should appear in the reply field. [More voice settings](docs/config.md#voice).

## Service control

- `~/.agents-control/bin/agc service start|stop|restart|status` controls the service without Claude. `status` exits with 0 when the service answers and with 10 when it does not.
- In a Claude Code session: the `/agents-start` and `/agents-stop` skills.
- Logs: `~/.agents-control/logs/server.out.log` and `server.err.log`.
- To type `agc` instead of the full path, add `export PATH="$HOME/.agents-control/bin:$PATH"` to `~/.zshrc`.

## Update and uninstall

In the repository folder, ask Claude Code or Codex to “pull and update agents-control”. The [update instructions](AGENTS.md) tell the agent to compare revisions before and after the pull, summarize what changed and offer to configure new optional features. Choose any of them or skip all of them. The update completes independently of your choice.

Update: `git pull`, then `/install` again. By hand: `npm ci && npm run build && node install/install.mjs`. The installer is idempotent. Your settings and the database stay.

Uninstall: `/install --uninstall` or `node install/install.mjs --uninstall`. It removes its links, its hooks, its Codex rule block and the launchd agent. If you set up remote access, run `agc remote remove` first.

Full removal: after the uninstall run `rm -rf ~/.agents-control` and delete the repo folder. Before that take back your own skills and rules from `~/.agents-control/backup/`, if the installer moved any. Left behind: agterm, Claude Code and Node.js themselves, git worktrees that the service created, and the PATH line in `~/.zshrc` if you added it.

## Language

The service speaks Russian or English. The setting is `lang` in `~/.agents-control/config.json`. The installer takes the first of: `--lang`, the variable `AGC_LANG`, `lang` in `config.json`, the system language. Three ways to switch:

- **Settings → General → Language** on the board
- `agc lang ru` or `agc lang en`
- `node install/install.mjs --lang ru` or `--lang en`

The setting changes the board, the output of `agc`, the text that the service sends to agents and to push notifications, and the language of the installed skills and rules.

## Cost and privacy

- The summarizer writes the title and the summary of every card. It runs your own `claude` CLI, so it uses the limit of your plan and sends the card text to the model.
- Turn it off with `"summarizer": false` in `config.json`, or change the model: `"summarizer": { "claudeModel": "<model>" }` (the default is `haiku`). See [summarizer](docs/config.md#summarizer).
- [Reading aloud](docs/config.md#openai) is off by default. Tapping the speaker sends the selected message text to OpenAI. The API key owner pays for requests by everyone with board access.
- Push notifications, remote access and the YouTrack board use external services when enabled.

## Security

- The service listens only on `127.0.0.1`. The local API has no password: any program that can reach `127.0.0.1:7788` on your Mac can start sessions and type into agents.
- Web pages cannot: the service checks `Host` and `Origin` on every API request and forbids framing.
- Remote access is off by default. Its password equals shell access to your Mac.
- The `/ag-test` tester is not sandboxed. Use it only on code and pages that you trust.

The full list and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Troubleshooting

- The board does not open, or `agc` exits with code 10: the service is not running. Run `~/.agents-control/bin/agc service status`, then `agc service start`. If it does not come up, read `~/.agents-control/logs/server.err.log`.
- Port 7788 is busy: set another `port` in `~/.agents-control/config.json` and run the installer again. It prints the new address.
- You changed the Node.js version (nvm, Homebrew upgrade): install again, `npm ci && npm run build && node install/install.mjs`. `better-sqlite3` is a native module built for one Node.js version, and the launchd plist holds the path of the old `node`.
- A session does not appear on the board: it was opened before the install (restart it), or it runs with `claude -p` (such runs are not shown).
- A card is on the board but the buttons do not reach the agent: the session does not run in an agterm tab.
- The installer says `claude` or `node` is not found, but it works in your terminal: your PATH is set in bash or fish only. The service starts agents through the zsh login shell. Add the PATH to `~/.zprofile` or `~/.zshrc`.
- The button says "Folder" and opens Finder: no editor was found. Set `editor` in `config.json`, see [editor](docs/config.md#editor).

## Documentation

- [Board, cards and review](docs/board.md): the boards, the inbox, the diff, review rounds, auto-check, worktrees, subtasks, artifacts, backlog, journal, votes.
- [Data and settings](docs/config.md): the data folder, every key of `config.json`, environment variables.
- [Phone](docs/phone.md): remote access, PWA, push notifications, voice input.
- [Shortcuts](docs/shortcuts.md) and [the agc command](docs/cli.md).
- [API contract](docs/api.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
