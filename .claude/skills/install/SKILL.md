---
name: install
description: Install agents-control on this machine - language choice, agterm check, dependencies, build, tests, symlinks of skills and rules, Claude Code hooks in settings.json, the launchd service, health check. Run as `/install`; `/install --uninstall` rolls the install back. Use when the user writes "/install", "install agents-control", "set up the service", "reinstall after a node update", "uninstall agents-control", or in Russian «установи agents-control», «поставь сервис», «переустанови после обновления node», «удали agents-control».
---

# /install - install agents-control

Works from the repo root. Idempotent: a second run duplicates nothing. `INSTALL.md` in the repo root has more details, if it exists.

For an update, follow [the repository update instructions](../../../AGENTS.md) instead of the first-install steps. Capture the revision before pulling or recover it from the matching pull in the reflog. Summarize the incoming changes. Only ask about setup if the installed service passes its health check and the update added optional features that still need configuration. Do not repeat the pull or installation if already done.

## Language

The product has two languages, Russian and English: interface, skills, rules, messages. Decide it first:
- the user wrote to you in Russian or asked for Russian: use `--lang ru` in step 6 and talk to the user in Russian;
- the user asked for English: use `--lang en`;
- otherwise pass no `--lang`: the installer takes the language from `AGC_LANG` if it is set, else keeps `lang` from `~/.agents-control/config.json`, else on a first install detects it from the macOS language. It prints the language it uses.

From here on, talk to the user in that language. The user can change it later with the RU/EN button in the header of the web interface or with `~/.agents-control/bin/agc lang ru|en`.

## Style rules

The installer has two sets of rules for `~/.claude/rules`:
- the required set is always installed. It only tells an agent how to work with the board: `agc launch`, child sessions, votes, review replies, card titles;
- the style rules are optional, and they apply to every Claude Code session of the user, not only to this project.

Ask the user before step 6, unless they already said it: "Do you also want the style rules? They make every Claude Code session write in plain technical English (simplified technical Russian for `ru`), attach before and after screenshots for UI changes, put side work into the backlog, ask through AskUserQuestion and `/vote-page`, and they add a rule block to `~/.codex/AGENTS.md`."
- yes: pass `--with-style-rules`;
- no: pass `--no-style-rules`;
- a reinstall where the user does not want to change anything: pass neither flag, the installer keeps `rules.style` from `~/.agents-control/config.json`. A config without this key means no style rules.

The installer prints one line that says which sets are installed. The user can switch later with `node install/install.mjs --links-only --with-style-rules` or `--no-style-rules`.

## Install

1. Check node: `node -v` >= 22.12, `npm -v`. With an older node stop and tell the user to update it, with nvm: `nvm install 22 && nvm alias default 22`. The installer checks the same and stops on an older node, because this node goes into the launchd service. It also warns when `node` of login zsh (`/bin/zsh -lic 'node -v'`) is older or missing: agents and scripts started by the service use that one.
2. Check agterm. It is required: agterm is a macOS terminal, and the agents of agents-control work in its tabs. Look for `agtermctl` the same way the installer does: `/opt/homebrew/bin/agtermctl`, `/usr/local/bin/agtermctl`, `/Applications/agterm.app/Contents/MacOS/agtermctl`, then `/bin/zsh -lic 'command -v agtermctl'`. If it is missing:
   - tell the user what agterm is and that the install cannot continue without it: https://github.com/umputun/agterm. Pre-built releases are for Apple Silicon Macs with macOS 14 or later;
   - offer the install and ask before you run anything: `brew install --cask umputun/apps/agterm` (the cask also installs `agtermctl`). Without Homebrew: the user downloads the `.dmg` from https://github.com/umputun/agterm/releases, drags `agterm.app` into `/Applications` and chooses Help > Install Command Line Tool in agterm;
   - after the install, check `agtermctl` again. Continue only when it is found.
3. Check the agterm plugin of Claude Code. It is optional, `/ag-test` needs it: `~/.claude/plugins/installed_plugins.json` has a key that starts with `agterm@` (the installer checks the same). If it is missing, offer it and ask before you install: `claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm`. The agterm menu Help > Install Agent Skill installs the same skill: use one way, never both. Check again after the install.
4. Dependencies: `npm ci` if there is a `package-lock.json`, otherwise `npm install`. Then `npm run build`.
5. `npm test`. If tests fail, stop and show what failed.
6. `node install/install.mjs [--lang ru|en] [--with-style-rules | --no-style-rules]`. It checks the environment first: macOS, Node >= 22.12, `agtermctl`, `claude` and `git` in the PATH of login zsh are required, without them it stops with an explanation and a link. For `jq`, `codex`, `python3`, the agterm plugin and Claude in Chrome (Chrome, the extension, `/chrome` in claude, enabled by default) it only warns. If something required is missing, tell the user what to install (the links are in the output and in the requirements section of the README) and do not run with `--force` until the user asks. Then it:
   - moves foreign skills and rules with the same names to `~/.agents-control/backup/<time>/`;
   - links the skills into `~/.claude/skills` and the rules of the chosen language into `~/.claude/rules`: the required set from `rules/<lang>/`, and with style rules on also `rules/<lang>/style/`. With style rules off it removes its own style links and its block in `~/.codex/AGENTS.md`;
   - adds hooks to `~/.claude/settings.json` (with a backup);
   - writes the launchd plist and loads the service.

   Flags: `--dry-run` shows what would be done, `--no-launchd` skips launchctl, `--links-only` only switches the language of skills and rules and the style rules, `--force` installs even if something required is missing.
7. `~/.agents-control/bin/agc health` must print JSON with `"ok":true` and exit with code 0 (code 10: the service does not answer). If not, show the tail of `~/.agents-control/logs/server.err.log`.
8. `~/.agents-control/bin/agc open` opens the UI. The installer prints its address: http://127.0.0.1:7788, or the `port` from `config.json`.

Tell the user in short: what was installed, which language is set and how to change it, whether the style rules are on and how to change that, where the backups are (if something was moved), which environment warnings there were, and that new Claude Code sessions pick up the hooks. A new `~/.agents-control/config.json` sets no model: new sessions start with the default model of `claude`, and `launch.claude.model` and `launch.claude.effort` in that file change it. Outside Claude the service is controlled with `~/.agents-control/bin/agc service start|stop|restart|status`. After a node version change or a move of the repo, just run `/install` again.

## /install --uninstall

`node install/install.mjs --uninstall` removes the skill and rule links (only its own), its rule block in `~/.codex/AGENTS.md`, the hooks from settings.json (with a backup), and stops and deletes the launchd plist. The database, `config.json` and the backups stay in `~/.agents-control`. The script prints where the backups of the skills it replaced earlier are, so that the user can restore them by hand.
