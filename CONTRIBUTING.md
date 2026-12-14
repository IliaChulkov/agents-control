# Contributing

Bugs and ideas: open an issue on GitHub. A vulnerability: do not open an issue, see [SECURITY.md](SECURITY.md#reporting-a-vulnerability).

## Setup

Use Node.js >= 22.12 and run `npm ci` in the repo root.

## A dev instance next to the installed service

The installed service uses `~/.agents-control` and port 7788. Give the dev instance its own data folder and its own port, so the two do not touch each other. Use two terminal tabs:

```bash
# tab 1: the server with reload on change
AGC_HOME=/tmp/agc-dev AGC_PORT=7799 AGC_WEB_PORT=5178 npm run dev:server

# tab 2: the web interface (Vite)
AGC_PORT=7799 AGC_WEB_PORT=5178 npm run dev:web
```

Open http://127.0.0.1:5178.

- `AGC_HOME` is the data folder of the dev instance: its own database and `config.json`.
- `AGC_PORT` is the port of the dev server. Vite proxies `/api` to it.
- `AGC_WEB_PORT=5178` on the server lets the Vite origin write to the API. Without it every write from the dev page gets 403. On the Vite side it sets the port of the dev page.
- To send a Claude Code session to the dev instance, start it with the same variables: `AGC_HOME=/tmp/agc-dev AGC_PORT=7799 claude`. The hook and `agc` read them.

Do not run the installer for a dev instance: it changes `~/.claude` and launchd.

## Checks before a pull request

```bash
npm run build
npm test
node scripts/i18n-check.mjs
```

- Tests exist only in `server/`. `npm test` in the root runs them.
- `node scripts/i18n-check.mjs` prints the keys without an English text and the lines that have Russian text outside `t()`. It must print nothing for your files.

## Rules

- Two languages. The interface, the CLI, the installer, the skills and the rules are Russian and English. In code the Russian text is the source and the dictionary key, and the English text is in the dictionaries. Wrap every text that a person or an agent sees in `t()`, and add the English text. Start with `shared/i18n.ts`.
- Documents exist in two languages and must stay in sync: `README.md` and `README.ru.md`, `docs/*.md` and `docs/ru/*.md`, `SECURITY.md` and `docs/ru/security.md`, `docs/tour.html` and `docs/tour.ru.html`. Skills (`SKILL.md`, `SKILL.ru.md`) and rules (`rules/en`, `rules/ru`) have both versions too.
- If you change the API, update `docs/api.md`. If you change a key of `config.json`, update `docs/config.md`. If you change a shortcut, update `docs/shortcuts.md`.
- No personal data in code, tests and documents: no names of people, home paths, internal hosts, project names or tokens. Use neutral samples such as `my-project`, `ABC-12`, `~/projects/app`, `youtrack.example.com`.

By contributing you agree that your work is released under the [MIT license](LICENSE).
