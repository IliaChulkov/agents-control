[← README](../README.md)

# Phone: remote access, PWA, push, voice

Contents: [How it works](#how-it-works) · [Server requirements](#server-requirements) · [Setup](#setup) · [Sign-in and password](#sign-in-and-password) · [Commands](#commands) · [PWA](#pwa) · [Push notifications](#push-notifications) · [Keep the Mac awake](#keep-the-mac-awake) · [Voice input](#voice-input)

Remote access is off until you set it up. Read [SECURITY.md](../SECURITY.md#remote-access) first: the remote password gives the same power as a shell on your Mac.

The examples write `agc` for `~/.agents-control/bin/agc`.

## How it works

The service stays on the Mac. The phone reaches it through your own server: Caddy accepts HTTPS and lets in only the IP addresses from a list, then the request goes through an ssh tunnel to the Mac. Each machine has its own domain, its own password and its own PWA.

```mermaid
flowchart LR
  phone[Phone, PWA] -->|HTTPS, IP from allowlist| caddy[Caddy on the server]
  caddy -->|ssh -R tunnel| entry[entry 127.0.0.1:7789, password or cookie]
  entry --> app[agents-control 127.0.0.1:7788]
```

## Server requirements

- A server with a public IP address that runs Debian or Ubuntu with `apt-get` and systemd.
- ssh login as `root`.
- A domain name with an A record that points to the server.
- A free port 80 on the server: Caddy needs it to issue the Let's Encrypt certificate.

`agc remote setup` checks the server first. If something is missing, it says what and stops before it changes anything.

Do not put the proxy on the server through which the phone goes to a VPN: the VPN client sends the traffic to the IP of its server past the tunnel, and the phone does not reach the proxy. Take another server, and add the IP of the VPN server to the allowlist.

## Setup

One command on the Mac. The `/agents-remote` skill does the same and leads you through the steps:

```bash
~/.agents-control/bin/agc remote setup --ssh root@<server> --domain agents-mbp.example.com --name mbp --color '#2a6f4e' --allow <ip>,<ip>
```

What it does:

- On the server it installs Caddy if it is missing and adds the site `<domain>`. The HTTPS port is 443, or 8443 if another program holds 443 (or `--https-port`).
- It writes the IP allowlist. The list is common for all machines on the server, the file `/etc/caddy/agc-allow.conf`. Caddy answers 403 to every other address. Without the allowlist and the password only the PWA manifest and icons are open: they hold just the name and the color of the machine, and Chrome may fetch them from Google's side during the install.
- It creates the user `agc-tunnel` without a shell on the server. The key of the Mac can do only one reverse forward of its port: the server rejects `ssh -L`, `-D` and a shell. The server picks the tunnel port itself, starting from 17788 (or `--port`).
- On the Mac it starts the launchd job `com.agents-control.tunnel` (`ssh -R`) and writes the `remote` block to `config.json`, see [remote](config.md#remote). The key, the known hosts and the password are in `~/.agents-control/remote/`.
- The service opens a second entry `127.0.0.1:7789` (`port + 1`, or `remote.entryPort`) only for the tunnel.
- If an IP is malformed or Caddy rejects the config, the command rolls the files on the server back.

Set up a second Mac with the same command and its own `--domain` and `--name`. The server can be the same: it picks the tunnel port itself.

Run `agc remote setup` again after an update of agents-control: it takes the flags from `config.json` and refreshes the site on the server.

## Sign-in and password

- The entry for the tunnel always needs a login and a password (basic auth), even if the request came from the server itself. The local `127.0.0.1:7788` works as before, without a password.
- The login is `agc` (`--user` or `remote.user` sets another). `agc remote password` copies the password to the clipboard. Keep the generated password: do not replace it with a short one.
- After the sign-in the browser gets a cookie for 30 days. The service renews it while you use the board, so a device stays signed in for 30 days after its last visit.
- There is no list of devices and no sign-out for one device. `agc remote password --rotate` makes a new password and signs every device out.
- After 8 wrong sign-ins from one address, wrong sign-ins from this address get the answer 429 for 5 minutes. The right password always works.
- A signed-in remote user can do what you can do on the board: start agents, send them messages, answer their permission dialogs. Only the terminal in the card is local-only.

## Commands

- `agc remote status` shows the tunnel, the entry, the answer from outside and whether the event stream passes through the proxy.
- `agc remote allow <ip>..` and `agc remote deny <ip>..` add and remove addresses in the allowlist.
- `agc remote password [--rotate]`: see above.
- `agc remote remove` removes the site, the key, the tunnel and the password. If the server is unreachable, the command touches nothing. `--force` removes only the local part.

When the Mac sleeps or the service is stopped, Caddy shows the page "Mac <name> does not respond" and retries by itself. It checks the Mac every 10 s and treats it as asleep after two failed checks in a row, so a sleeping Mac is visible in about 25 seconds. An open application shows "offline" after 50 s without a link and reconnects.

## PWA

Open the address in Chrome on the phone, sign in and choose "Install app". The application is called `agents <name>`. The color of the icon and of the header comes from `--color`, so you do not mix up two machines. On the phone the start screen is the inbox, with a panel of sections at the bottom.

## Push notifications

Push is off by default. It goes through an [ntfy](https://ntfy.sh) server when a card starts to wait for you and you are not at the Mac. Add the `push` block to `config.json` and restart the service:

```json
{
  "push": {
    "ntfy": { "server": "https://ntfy.example.com", "topic": "agc-mbp-3f9c2a71", "token": "..." },
    "reasons": ["question", "plan", "permission", "blocked", "vote", "answered"],
    "delaySec": 20,
    "idleSec": 120
  }
}
```

- `ntfy.server` and `ntfy.topic` are required, `ntfy.token` is for a server with access control.
- `reasons`: the reasons to send a push for. All by default.
- `delaySec`: the pause before a push. If you answer in this time, there is no push.
- `idleSec`: a push goes only if the mouse and the keyboard of the Mac were not touched for longer than this time. If you were at the Mac, the service checks again later while the card waits. `0` always sends.
- A tap on a push opens the card at the address from `remote.url`. `agc push test` sends a test push.

What a push sends to the ntfy server: the card title, the first 300 characters of the agent's question or summary, the project name, the machine name and the board address. On the public `ntfy.sh` anyone who knows the topic can read these messages. Use a long random topic name, or your own ntfy server with a token.

## Keep the Mac awake

The moon button in the header turns on `caffeinate -d -i` for 1, 3 or 8 hours, or until you turn it off. The Mac does not sleep and the screen does not go dark. The button shows the time left. The timer survives a service restart. This does not wake a sleeping Mac: set the timer while it is online. A MacBook with a closed lid sleeps anyway.

With ntfy enabled, you get a reminder 10 minutes before the timer ends. Tap it to open Projects and extend the timer. There is no reminder when you keep the Mac awake indefinitely.

## Read messages aloud

With [OpenAI speech](config.md#openai) configured on the Mac, tap the speaker in a card or in the inbox to listen on your phone. The key owner pays for generation. Retry a failed part directly in the player.

For an older Caddy installation with `flush_interval -1`, add `reverse_proxy /api/speech 127.0.0.1:PORT` inside `handle @allowed` before the catch-all proxy. Use the same upstream port, validate and reload Caddy. This lets stopping playback cancel a pending generation request. New remote setups include this rule.

## Voice input

The microphone button is next to the answer field in the inbox, in the card and in the new session form. On the desktop there is also `⌥M`. The browser sends the recording to the Mac running the controller. It transcribes speech locally with Whisper or TinyASR and returns the text to the input field.

For Whisper, install both components below.

- `brew install whisper-cpp ffmpeg`
- a whisper model file `ggml-*.bin`. Set `voice.model`, or list folders in `voice.modelDirs`. The service also looks in the model folder of the OpenSuperWhisper application.

For Russian with English technical terms, see [TinyASR RU IT setup](../README.md#tinyasr-ru-it). You need `ffmpeg`, `osw-tinyasr` and a folder containing `*.tzf`, `silero_vad.onnx`, `tinylid.bin` and `tinypar.tpar`. Set `voice.model` to the decompressed `*.tzf` file. If you already have `osw-tinyasr` in `/Applications/OpenSuperWhisper.app/Contents/Helpers/`, leave `voice.tinyasr` unset to use it.

If something is missing, the button is not shown. The settings are in the `voice` block, see [voice](config.md#voice).
