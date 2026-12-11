# Optional headless monitoring

The desktop application remains an agentless SSH client. This separate CLI is an
explicitly started collector for users who need history while the desktop is
closed. Run it on an always-on computer with Node.js 22.13 or newer (built-in
SQLite support), OpenSSH, and an existing trusted SSH configuration. It does not
install anything on monitored servers, schedule itself, or execute saved tasks.

Install the matching release source in `~/server-console` and run `npm ci` once
to build the shared validation adapters. Use a private data directory distinct
from any desktop profile. The collector does not need an Electron display.

## Configure the collector

Example for `~/.config/server-console/monitor.json`

```json
{
  "host": "127.0.0.1",
  "port": 9187,
  "intervalMs": 10000,
  "servers": [
    { "id": "lab-gpu", "alias": "my-trusted-ssh-alias", "name": "Lab GPU" }
  ],
  "rules": [
    { "serverId": "lab-gpu", "id": "hot", "name": "Temperature", "metric": "temperature", "threshold": 83, "recovery": 77, "durationSeconds": 90, "cooldownSeconds": 300 }
  ],
  "watches": [
    { "serverId": "lab-gpu", "id": "free-card", "minFreeGiB": 32, "durationSeconds": 120 }
  ]
}
```

Omit `rules` and `watches` to keep alert evaluation on the desktop. When a
collector owns hardware alerts for a host, its desktop resource rules and
free-GPU reminders pause. Task and training alerts remain local. Stop the
collector before editing its configuration. Give each rule a unique, stable ID.
An unchanged one-shot watch stays fired after restart. Change the ID to rearm it.
Temperature is in °C, memory in GiB and durations in seconds. The seven-day
history view spans the same time period regardless of the number of samples.

Verify each SSH alias interactively first. Collection uses batch authentication
and strict host-key checking. Unknown keys, missing credentials, and authentication
errors produce offline samples rather than interactive prompts. SSH configuration
is trusted local configuration, including any configured ProxyCommand.

Set `SC_MONITOR_TOKEN` to a cryptographically random 32–512 character ASCII
token without spaces. For notifications while the desktop is closed, optionally
set `SC_MONITOR_WEBHOOK` to a dedicated HTTPS endpoint. The adapter defaults to
`auto`. Set `SC_MONITOR_ADAPTER` to `webhook` for JSON or `feishu` for a custom
bot text message. Keep these variables out of the source tree and shell history.

```sh
node scripts/headless-monitor.cjs config.json /absolute/private/data-directory
```

PowerShell example (the token is generated locally and is not printed):

```powershell
$env:SC_MONITOR_TOKEN = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
node scripts/headless-monitor.cjs config.json C:\ServerConsoleData
```

Keep the data directory private. Stop with Ctrl+C/SIGTERM to close history storage.
Start it again with the same data directory to retain history. Raw samples expire
after one day, minute summaries after 30 days. Collection is 5–60 seconds per host;
this collector does not promise the desktop's high-frequency GPU rendering.

## Connect the desktop

1. Add the collector host to ServerConsole using its SSH account. Open the
   workbench for the server you want to monitor.
2. Open **Monitoring source**, select **Collector**, then choose the SSH host.
   Enter port `9187`, the matching ID from the JSON file and the token.
3. Select **Verify and switch**. Verify the name, GPU list and sample time.
   The app verifies the API ID. Only the operator can confirm that the SSH
   alias on the collector points at the same physical machine.
4. Open **Alerts → Deliveries** for recent delivery outcomes. The collector
   handles automatic retries itself. The desktop shows its last 20 outcomes
   per host. **Direct SSH** switches back without terminating terminal sessions.

All telemetry for the selected server uses a single source. Historical queries
read that source's own timeline. Existing local and collector databases stay
separate. Allow SSH forwarding to the collector's IPv4 loopback port. No local
listening port is created. Tokens use OS protected storage where available.
Session-only mode requires a new token after a restart. If the collector is
unavailable, the desktop keeps the chosen source and displays the failure.
The read-only process list contains executable names and excludes arguments.
Commands, file transfers, terminal sessions and on-demand tools still use the
target SSH connection. Monitoring never reserves GPUs or starts experiments.

## Optional systemd user service

The [sample unit](../scripts/server-console-monitor.service) assumes Node 22.13+
at `/usr/bin/node`. Adjust that path and the checkout path for your host.
Create the private configuration directory, save the JSON above and generate a
new token once. Keep the environment file outside the checkout.

```sh
umask 077
mkdir -p ~/.config/server-console ~/.config/systemd/user
test -e ~/.config/server-console/collector.env || \
  node -e 'console.log("SC_MONITOR_TOKEN=" + require("node:crypto").randomBytes(32).toString("hex"))' > ~/.config/server-console/collector.env
chmod 600 ~/.config/server-console/collector.env
cp scripts/server-console-monitor.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now server-console-monitor.service
systemctl --user status server-console-monitor.service
```

A user manager that exits on logout also stops the collector. For unattended
use, arrange user lingering with the host administrator. Store any optional
webhook in the same protected environment file. Use
`systemctl --user disable --now server-console-monitor.service` to stop it.

## Read-only API

Supply `Authorization: Bearer <token>` on every GET request. Query strings
cannot authenticate. Linux SSH collection uses up to four concurrent hosts.

* `/api/servers` returns current snapshots and collection timestamps.
* `/api/v1/observation?serverId=lab-gpu` returns a versioned snapshot, lane
  health, resource counters, ownership of hardware alerts and recent events.
* `/api/events?serverId=lab-gpu` returns up to 200 recent delivery records.
* `/api/usage?serverId=lab-gpu&rangeDays=7` returns observed GPU time per user.
* `/api/history?serverId=lab-gpu&device=all&metric=util&rangeMs=3600000`
  accepts 30 minutes, 1 hour, 12 hours, 1 day and 7 days. The optional `end`
  parameter is a Unix timestamp in milliseconds.

There are no remote command, file transfer, configuration, or task-control HTTP
endpoints. Connections and queries are bounded. The default listener is localhost;
use an SSH tunnel to access it from another computer. If explicitly binding a
network interface, put it behind an authenticated HTTPS reverse proxy and restrict
the listener to that proxy. The CLI itself serves plain HTTP and does not manage
TLS certificates or firewall rules.

This mode stores monitoring history; it does not import desktop credentials,
automatically start experiments, or reserve GPUs. Desktop connection management
and the collector have separate lifecycle and configuration files.
