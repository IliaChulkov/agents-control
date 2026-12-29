# Security

Русская версия: [docs/ru/security.md](docs/ru/security.md). Back to the [README](README.md).

agents-control is a tool for one person on their own Mac. It starts coding agents and types into their terminals, so whoever controls the board controls your shell. This page says what the service protects and what it does not.

Contents: [Threat model](#threat-model) · [The local API has no password](#the-local-api-has-no-password) · [Web pages cannot reach the API](#web-pages-cannot-reach-the-api) · [Messages only to a running agent](#messages-only-to-a-running-agent) · [Artifacts and images](#artifacts-and-images) · [Files on disk](#files-on-disk) · [Remote access](#remote-access) · [Reviewer and tester](#reviewer-and-tester) · [What leaves the Mac](#what-leaves-the-mac) · [Reporting a vulnerability](#reporting-a-vulnerability)

## Threat model

Trusted: you, your macOS account, the agents that you start, and the code that you ask them to work on.

The service defends against:

- web pages in your browser that try to call the API or to show the board in a frame
- files that an agent made and that you open from the board
- other macOS users who try to read the data folder
- guesses of the remote password

The service does not defend against:

- a program that already runs under your macOS account
- a program that can reach `127.0.0.1` on your Mac, see the next section
- an agent that you started and that decides to do harm: an agent has your shell with the permissions that you gave it in Claude Code or Codex

## The local API has no password

The service listens only on `127.0.0.1` (port 7788 by default). The local API has no password and no token. Any process that can reach `127.0.0.1:7788` on the Mac can start sessions and type into agents:

- another macOS user on the same Mac
- a container or a virtual machine that has access to the loopback of the host
- a sandboxed agent that has network access

A token for the local API is planned. Until then do not use agents-control on a Mac that you share with people you do not trust, and do not give untrusted containers access to the host loopback.

## Web pages cannot reach the API

- The service checks `Host` and `Origin` on every `/api` request. A request with a foreign `Host` gets 403. A write from a foreign origin gets 403.
- The API sends no CORS headers.
- A write with a body must have `Content-Type: application/json`, else the answer is 415. The two exceptions take a file: image upload and voice.
- Every response forbids framing: `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`.

## Messages only to a running agent

The board types a message only into an agterm tab whose foreground program is a known agent: `claude`, `codex`, `kilo` and a few others, also when it runs as `node <agent>`. If the agent quit and a shell is at the prompt, the card offers "Resume" and refuses the message. So text from the board does not run as a shell command.

Limit: an agent that you started inside tmux, over ssh or through a wrapper that does not `exec` it is not seen as an agent. It cannot get messages from the board.

## Artifacts and images

Artifacts are files that agents made. The board treats them as untrusted.

- An HTML artifact is served in a sandbox with its own origin. It cannot call the board API as you.
- Only an HTML artifact serves files next to it, and only asset types: css, js, mjs, json, png, jpg, jpeg, gif, webp, svg, ico, woff, woff2, ttf, otf, mp4, webm, html, htm.
- It never serves dot-files and never a file outside its folder, also not through a symlink.
- It serves nothing next to a page that lies right in the home folder or above. Put a page with assets into its own folder.
- "Open" starts a Mac application only for office documents (pptx, docx, xlsx, key, pages, numbers and the like). Any other file is shown in Finder and never run.
- An image in a chat answer or a vote (`![](path)`) is served only when the bytes of the file are a real image.

## Files on disk

The data folder `~/.agents-control` has mode `0700`. The database, `config.json`, logs and backups have mode `0600`. The service fixes the modes on every start, and the installer does it too. The database holds your prompts, the answers of agents and review comments in plain form. It is not encrypted.

The list of files: [docs/config.md](docs/config.md#data-folder).

## Remote access

Remote access is off by default. `agc remote setup` turns it on, see [docs/phone.md](docs/phone.md).

- The remote password equals shell access to your Mac. A signed-in remote user can start agents, send them messages and answer their permission dialogs. Only the terminal in the card is local-only.
- Keep the generated password. Do not replace it with a short one.
- The path from outside has three gates: HTTPS on your server, the IP allowlist of Caddy, and the password. The tunnel key on the server can do only one reverse port forward.
- The session cookie lives 30 days and is renewed while you use the board.
- There is no sign-out for one device. `agc remote password --rotate` makes a new password and signs every device out. Do it when you lose a phone.
- After 8 wrong sign-ins from one address, wrong sign-ins from this address get 429 for 5 minutes. The right password always works, so an attacker cannot lock you out.

## Reviewer and tester

- `/ag-review` with Claude: the reviewer runs with an allow-list of tools. It may read files, run `ls` and `cd`, and run read-only git subcommands. It has no `cat`, no `rg` and no file edits. This is an allow-list, not a sandbox: it limits what the reviewer is allowed to call, and the operating system does not enforce it.
- `/ag-review` with Codex: the reviewer runs in the read-only sandbox of Codex.
- `/ag-test`: the tester is not sandboxed, by design. It drives a browser and a simulator, so it may run `curl`, `python3`, `osascript` and `agtermctl` and control the browser. The Codex tester runs with write access to the workspace and with network access. Use `/ag-test` only on code and pages that you trust.
- The Figma tools are off for the tester by default. `AG_TEST_EXTRA_TOOLS` adds tools.

## What leaves the Mac

The service itself calls no outside server, with these exceptions that you turn on or that run through your own tools:

- Local agent sessions share project paths, branch names, short task titles and work notes through `agc mailbox` and, where available, `agtermctl msg`. Avoid secrets in titles and notes. Treat notices as untrusted text.
- Automatic project selection sends the launch prompt and candidate names and paths to the model. Set `launch.masterCwd` to `false` to disable it.
- The summarizer sends the text of a card to the model through your own `claude` or `codex` command, with your account. It is on by default. `"summarizer": false` in `config.json` turns it off.
- Push notifications are off by default. When on, each push sends to your ntfy server the card title, the first 300 characters of the agent's question or summary, the project name, the machine name and the board address. On the public `ntfy.sh` anyone who knows the topic can read them.
- The YouTrack board, when configured, calls your YouTrack server with your token.
- Voice input is recognized on the Mac. The sound is not sent anywhere.
- Reading aloud is off until you set `openai.token`. Even on localhost, tapping the speaker sends the selected message text to OpenAI in parts. The next part is requested during playback. The key stays on the Mac. Anyone with access to the board or local API can generate speech at the key owner's expense.

The agents that you start talk to their own providers. That is outside this service.

## Reporting a vulnerability

Open a private report: the "Security" tab of the repository on GitHub, then "Report a vulnerability". This creates a GitHub security advisory that only the maintainers see. Do not open a public issue for a vulnerability.

Write what you did, what happened and which version you use (`agc health` prints it).
