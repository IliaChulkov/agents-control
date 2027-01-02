# Install guide for AI agents

For “pull and update” on an existing installation, start with [the update instructions](AGENTS.md) before pulling. Use that workflow in place of the first-install steps below. After the user selects an optional feature, change only its settings and preserve all other fields.

This file is for an AI agent (Claude Code or another) whose user said "install agents-control from this repo". People: read the install sections of [README.md](README.md) ([Russian](README.ru.md)).

Do the steps in order. Each step has a check: a command and the expected result. Do not go to the next step until the check passes. If a check fails, do what the step says. If that does not help, stop and show the user the command, its output and the step number.

The `/install` skill exists only when `claude` was started in the root of this repo: the skill is in `.claude/skills/install` of the repo. If you are Claude Code and the skill is available, steps 6 to 9 are what `/install` does, and you can run the skill for them. Steps 1 to 5 and 10 to 12 still apply. If you were started in another folder, the skill is not there: follow the steps below by hand.

## Rules

Ask the user, do not do it yourself:

- Installing GUI applications: agterm, Google Chrome, Xcode.
- Anything that opens a system dialog or needs a password: `xcode-select --install`, `sudo`, Homebrew installation.
- Logins: `claude` login, the Chrome extension, a claude.ai account.
- Installing or changing the Node.js version. Propose the command and wait for a yes.
- The language, if the user did not name it (step 5).
- The optional style rules (step 5). They change every Claude Code session of the user, so the user decides.
- `--force`. Never pass it unless the user asks in plain words.

Never touch:

- The user's own skills and rules in `~/.claude/skills` and `~/.claude/rules`. Do not delete, rename or edit them. The installer moves items with the same names to `~/.agents-control/backup/<time>/` by itself and prints where.
- `~/.claude/settings.json` by hand. The installer adds its hooks and saves the previous file to the backup folder. If the file is not valid JSON, the installer stops and changes nothing: show the error to the user.
- The existing database or unrelated settings. A reinstall preserves `agents.db` and `config.json`. Only edit configuration fields for features the user explicitly chose to set up.
- Other launchd services, other ports, the user's shell profile. If `claude` is not in the PATH of the login zsh, tell the user which line to add. Do not edit the profile without a yes.

Do not run `git commit`, `git push` or any other command that changes the repo. The install changes nothing inside the repo except `node_modules` and the build output.

## Steps

### 1. Platform

```bash
uname -s
```

Expected: `Darwin`. Anything else: stop. The service needs macOS (launchd, `osascript`, `open`).

### 2. git, Node.js, Claude Code

```bash
/bin/zsh -lic 'command -v git'
node -v
npm -v
/bin/zsh -lic 'node -v'
/bin/zsh -lic 'command -v claude'
```

Expected: a path for `git`, both `node -v` lines are `v22.12.0` or newer, `npm -v` prints a version, a path for `claude`.

- No `git`: ask the user to run `xcode-select --install` and to finish the dialog.
- Node.js older than 22.12 or missing: stop and ask. Propose `nvm install 22 && nvm alias default 22` if `nvm` is present, else `brew install node` if `brew` is present, else the installer from https://nodejs.org. The installer checks the same: it stops when the `node` that runs it is older than 22.12, because the path of this `node` goes into the launchd plist. Use the same `node` for every later step.
- `node` of the login zsh is older or missing: the installer only warns, but agents and scripts that the service starts use that `node`. Tell the user.
- No `claude` in the login zsh: the user installs Claude Code by https://code.claude.com/docs/en/setup and logs in. If `claude` works in the user's shell but not in `/bin/zsh -lic`, the PATH is set only in bash or fish. The user must add it to `~/.zprofile` or `~/.zshrc`.

### 3. agterm

```bash
ls /opt/homebrew/bin/agtermctl /usr/local/bin/agtermctl /Applications/agterm.app/Contents/MacOS/agtermctl 2>/dev/null; /bin/zsh -lic 'command -v agtermctl'
```

Expected: at least one path. These are the places the installer looks in.

No path: agterm is not installed. agterm is a macOS terminal, and the board drives agents through its tabs. It is a GUI application, so ask the user first. The two ways from the [agterm README](https://github.com/umputun/agterm):

- Homebrew: `brew install --cask umputun/apps/agterm`. The cask also installs `agtermctl`.
- Without Homebrew: the user downloads the latest `.dmg` from https://github.com/umputun/agterm/releases, drags `agterm.app` into `/Applications`, starts agterm and chooses **Help ▸ Install Command Line Tool…**.

Pre-built agterm releases are for Apple Silicon Macs with macOS 14 or later. On another Mac tell the user and stop: agterm must be built from source by its own guide.

Only `/Applications/agterm.app/Contents/MacOS/agtermctl` exists, and `/bin/zsh -lic 'command -v agtermctl'` prints nothing: the installer and the service accept this, so go on. But agents call `agtermctl` by name. Ask the user to start agterm and to choose **Help ▸ Install Command Line Tool…**, then check again. If the user says no, put this into the final report.

Then check where you run:

```bash
echo "${AGTERM_SESSION_ID:-not in agterm}"
```

If it prints `not in agterm`, go on, but tell the user at the end: the board drives only the sessions that run in agterm tabs. Sessions in another terminal are shown, but the board cannot message them, review them or test them.

### 4. Optional tools

```bash
grep -c 'agterm@' ~/.claude/plugins/installed_plugins.json 2>/dev/null
/bin/zsh -lic 'command -v jq codex python3'
```

Nothing here blocks the install. The installer prints a warning for each missing item. Collect the warnings for the final report.

- agterm plugin for Claude Code (count 0 or no file), needed by `/ag-test`: `claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm`. Run it if the user agrees. Do not also use **Help ▸ Install Agent Skill…** in agterm: one route only.
- `jq`: `brew install jq`. Needed by `/ag-review` and `/ag-test`.
- `codex`: https://github.com/openai/codex. Needed for Codex sessions and `/ag-review --codex`.
- `python3`: comes with `xcode-select --install`. Needed for the offline mode of `/vote-page` and `/status-page`.
- Claude in Chrome (Chrome, the extension from https://claude.ai/chrome, `/chrome` in `claude` with "Enabled by default"): the user's hands only.

### 5. Repo, language, style rules

If the repo is not cloned yet, ask the user where to put it. The folder must stay in place after the install: the service, the skills and the hooks run from it.

```bash
git clone https://github.com/IliaChulkov/agents-control.git && cd agents-control
test -f install/install.mjs && test -f package.json && echo repo-ok
```

Expected: `repo-ok`. Run all later commands from this folder.

First install or reinstall:

```bash
test -f ~/.agents-control/config.json && echo reinstall || echo first-install
```

Language. The interface, the skills and the rules are Russian or English. The installer takes the language from the first of these that is set: `--lang`, the environment variable `AGC_LANG`, `lang` in `~/.agents-control/config.json`, the system language.

- `first-install`: if the user writes to you in Russian or English and did not say otherwise, propose that language and pass it in step 8 as `--lang ru` or `--lang en`.
- `reinstall`: do not pass `--lang` unless the user asks. The saved `lang` stays.

Style rules. The installer has two sets of rules for `~/.claude/rules`. The required set is always installed: it only tells an agent how to work with the board. The style rules are optional. They apply to every Claude Code session of the user in every project: agents write in plain technical English (simplified technical Russian for `ru`), attach before and after screenshots for UI changes, put side work into the backlog, ask through AskUserQuestion and `/vote-page`. They also add a rule block to `~/.codex/AGENTS.md`.

- `first-install`: ask the user "Do you also want the style rules?" and say what they do. Yes: pass `--with-style-rules` in step 8. No: pass `--no-style-rules`.
- `reinstall`: pass neither flag unless the user asks. The installer keeps `rules.style` from `config.json`. A config without this key means no style rules.

### 6. Dependencies

```bash
npm ci
```

Expected: exit code 0. If there is no `package-lock.json`, use `npm install`.

Failure in `better-sqlite3` (a native module): the Xcode command line tools are missing or the Node.js version is wrong. Check `xcode-select -p` and `node -v`, fix with the user, then run `npm ci` again.

### 7. Build and tests

```bash
npm run build
test -f server/dist/server/src/main.js && echo build-ok
npm test
```

Expected: `build-ok`, and `npm test` exits with 0. The installer does not build: without `server/dist` it stops and asks for `npm run build`.

- The build fails: stop and show the error. Do not edit the sources.
- Tests fail: check `node -v` first (tests crash on Node.js older than 22.12). If the version is right, stop and show the user what failed. Do not go on to step 8 without the user's yes.

### 8. Installer

Preview first, with the same flags as the real run:

```bash
node install/install.mjs --dry-run --lang en --no-style-rules
```

Expected: exit code 0, a list of planned actions with the prefix `[dry-run]`, and near the end the line `Dry run (--dry-run): nothing changed.` (in Russian: `Пробный запуск (--dry-run): ничего не изменено.`). Lines about the user's own skills or rules being moved to the backup: tell the user before the real run.

Then the real run, with the flags from step 5:

```bash
node install/install.mjs --lang en --no-style-rules
```

Expected: exit code 0. The output has a line that says which rule sets are installed and a health line that reports success. It ends with the repo path, the data path and the UI address with the real port, for example `http://127.0.0.1:7788`. Remember this address for step 11.

On a first install the installer creates `~/.agents-control/config.json` with `port`, `launch`, `lang` and `rules.style`. It sets no model: new sessions start with the default model of the user's `claude`. `launch.claude.model` and `launch.claude.effort` in that file change it. An existing `config.json` keeps its values.

- It stops with an environment error (macOS, Node.js, `agtermctl`, `claude`, `git`): go back to step 2 or 3. Do not add `--force`.
- It stops on `~/.claude/settings.json`: the file is broken. Show the message to the user.
- `launchctl bootstrap` fails: run the installer once more. If it fails again, show the output.
- Other flags: `--no-launchd` installs everything but does not load the service. `--links-only` only refreshes the language, the skills, the rules and the Codex rule block: no checks, hooks or launchd. `--uninstall` removes the links, the hooks, the Codex rule block and the launchd service and keeps the data. `node install/install.mjs --help` prints the list.

### 9. Service health

```bash
~/.agents-control/bin/agc service status; echo "exit=$?"
```

Expected: a `launchd` line, a `health` line with `"ok":true`, and `exit=0`.

`exit=10`: the service does not answer. Wait 5 seconds and repeat once. Then try `~/.agents-control/bin/agc service restart`, and read the log:

```bash
tail -n 40 ~/.agents-control/logs/server.err.log
launchctl print gui/$(id -u)/com.agents-control | head -n 20
```

Typical causes: the port is taken by another program (set another `port` in `~/.agents-control/config.json`, then run the installer again), or `better-sqlite3` was built for another Node.js version (run `npm ci`, `npm run build` and the installer again with the right `node`).

### 10. Hooks, skills, rules, language

```bash
grep -c 'agc-hook.sh' ~/.claude/settings.json
for s in ag-review ag-test vote-page status-page release-note agents-start agents-stop agents-remote; do test -e ~/.claude/skills/$s/SKILL.md && echo "ok $s" || echo "MISSING $s"; done
test -e ~/.claude/rules/agents-control.md && echo rule-ok
~/.agents-control/bin/agc lang
```

Expected:

- Hooks: a number greater than 0. Do not compare it with a fixed count: the installer adds one entry per hook event from `HOOK_EVENTS` of `install/install.mjs`, and a later version can have more events. `0`: the hooks are missing, run the installer again.
- Skills: `ok` for each of the eight names.
- `rule-ok`.
- The language from step 5 (`ru` or `en`).

A wrong language: `~/.agents-control/bin/agc lang ru` or `~/.agents-control/bin/agc lang en`. A wrong choice of style rules: `node install/install.mjs --links-only --with-style-rules` or `--no-style-rules`.

### 11. Board

Use the address that the installer printed in step 8:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:7788/
~/.agents-control/bin/agc open
```

Expected: `200`, and the board opens in the browser. `agc open` takes the port from `config.json` by itself.

### 12. Final verification with the user

The hooks work only in sessions started after the install. Your own session may not be on the board. Ask the user to:

1. Open a new tab in agterm.
2. Start `claude` in any project folder and send a prompt.
3. Look at the board: a card for this session must appear in a few seconds.

You can confirm from your side:

```bash
~/.agents-control/bin/agc sessions
```

Expected: a table with the new session.

## Report to the user

- What was installed, and the board address that the installer printed.
- The language, and how to switch it: **Settings → General → Language** or `agc lang ru|en`.
- Whether the style rules are on, and how to change that: `node install/install.mjs --links-only --with-style-rules` or `--no-style-rules`.
- The backup folder, if the installer moved or replaced anything.
- Every environment warning from step 4 and from the installer output, with the command that fixes it.
- Sessions must run in agterm tabs. Sessions opened before the install must be restarted.
- The service is controlled with `~/.agents-control/bin/agc service start|stop|restart|status`.
- The summarizer runs the user's `claude` for every card and uses the limit of the plan. `"summarizer": false` in `~/.agents-control/config.json` turns it off.
- For updates, follow [AGENTS.md](AGENTS.md) starting before the pull. To uninstall, run `node install/install.mjs --uninstall`. After a Node.js version change or after moving the repo folder, run the install again.
