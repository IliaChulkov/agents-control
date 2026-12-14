---
name: agents-remote
description: Open the agents-control of this machine from a phone - a proxy through your own server (Caddy, HTTPS, IP allowlist), an ssh tunnel from the Mac, password login, install as a PWA, push notifications through ntfy. Run as `/agents-remote`. Use when the user writes "/agents-remote", "set up access from my phone", "open the board from outside", "connect a second Mac to the proxy", "add an IP to the allowlist", "give me the board password", "why does it not open on my phone".
---

# /agents-remote - access to agents-control from a phone

The service stays on the Mac. The phone goes to your own server: Caddy accepts HTTPS and lets in only the IPs from the list, then the request goes through an ssh tunnel to the Mac. Each machine has its own domain, its own password and its own PWA. Details are in the repo README, the section about the phone.

CLI: `~/.agents-control/bin/agc remote ..`. The service must be installed (`/install`) and running (`agc health`).

## Setup

1. The proxy server must not be the server the phone uses for its VPN: a VPN client sends traffic to the IP of its own server outside the tunnel, so the phone would arrive there directly through the mobile carrier. Take another server, and add the IP of the VPN server to the allowlist.
2. Ask the user for what is missing: a server, a domain for this machine, a short machine name (`mbp`, `mini`), the icon color, the IPs for the allowlist. The user chooses the domain and the server, do not invent them. The server must be Debian or Ubuntu with `apt-get` and systemd, with ssh login as root: the setup installs Caddy from its apt repository and manages it with `systemctl`. `agc remote setup` checks this first and stops with a message before it changes anything on another system.
3. Run:

   ```bash
   ~/.agents-control/bin/agc remote setup --ssh root@<server> --domain <domain> --name <name> --color '#rrggbb' --allow <ip>,<ip>
   ```

   The command is idempotent. It installs Caddy on the server if it is missing, adds the site, creates the `agc-tunnel` user, starts the launchd tunnel on the Mac, writes the `remote` block into `~/.agents-control/config.json` and restarts the service. The server picks the tunnel port and the HTTPS port (443, or 8443 if 443 is taken) by itself.
4. Tell the user to create an A record of the domain that points to the server IP. Caddy issues the certificate by itself when the record appears.
5. Check: `~/.agents-control/bin/agc remote status`. The tunnel is `running`, the entry is `HTTP 200`. From outside, the Mac gets `HTTP 403` if its IP is not in the allowlist: this is normal.
6. Do not print the password into the chat. `~/.agents-control/bin/agc remote password` copies it to the clipboard, the login is `agc`.
7. Push notifications go through [ntfy](https://ntfy.sh). Ask the user for the ntfy server and the topic, do not invent them. Add a block to `~/.agents-control/config.json`: `"push": { "ntfy": { "server": "https://ntfy.sh", "topic": "<topic>", "token": "<access token, optional>" } }`. The topic is 1-64 characters: letters, digits, `_` and `-`. On a public server anyone who knows the topic can read it, so it must be long and random. Restart the service, check with `~/.agents-control/bin/agc push test`, and tell the user to subscribe to the topic in the ntfy app on the phone.
8. Tell the user to open the address in Chrome on the phone, log in and choose "Install app".

## Maintenance

- IPs in the allowlist: `agc remote allow <ip>..`, `agc remote deny <ip>..`. The list is shared by all machines on the server. Add only the addresses the user named
- change the password and log out all devices: `agc remote password --rotate`
- change the domain or the server: run `agc remote setup` again with a new `--domain` or `--ssh`, the command removes the old site
- remove the access: `agc remote remove`

## If it does not open

- `agc remote status`: the tunnel is not `running` - look at `~/.agents-control/logs/tunnel.err.log`; the entry is not `HTTP 200` - restart the service with `/agents-start` or `agc service restart`
- the tunnel is `running`, but the page says that the Mac does not answer - ssh can hang, and then the port on the server does not listen. Check `ssh root@<server> 'ss -ltn | grep <tunnel port>'`. If the port is missing, kill the process `pgrep -f agc-tunnel@`, launchd starts it again. A tunnel from an old plist without `ConnectTimeout` can hang like this for hours, update the plist with `agc remote setup`
- 403 from the phone - its IP is not in the allowlist. A phone behind a VPN goes out with the IP of the VPN server
- ERR_CONNECTION_ABORTED or a timeout from a phone on a VPN - the proxy is on the same server as the VPN. Move it: `agc remote setup --ssh root@<another server>` and change the A record
- after a change of the A record the old IP can stay in the DNS cache for up to a day (the record TTL can be 86400 seconds)
- Chrome on the phone keeps its own DNS cache: clear it in `chrome://net-internals/#dns` -> "Clear host cache", or toggle airplane mode
- Chrome says that the app cannot be installed, the address bar shows a crossed-out lock, and in incognito all is fine - Chrome remembered "proceed anyway" after a certificate error (usually while DNS pointed to the old IP). Tap the crossed-out lock -> "Turn on warnings", or delete the site data and open the site again
- a certificate error - there is no A record, or port 80 on the server is taken: `ssh root@<server> journalctl -u caddy -n 50`
- the page says that the Mac does not answer - the Mac sleeps or the service is stopped
