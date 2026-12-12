# ServerConsole

**Find a GPU with enough free memory, see who is using it, and open your experiment from one desktop.**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[Download](https://github.com/Moguifeng-9119/server-console/releases/latest) · [Issues](https://github.com/Moguifeng-9119/server-console/issues) · [Changelog](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![GPU resources across servers](assets/screenshots/workbench-light.png)

<details>
<summary>Watch the workflow</summary>

![Watch the workflow](assets/demo/workflow.gif)

[Watch in WebM](assets/demo/workflow.webm)

</details>

## What changes in 0.22.1

- Choose **Light** and **Glass** in [Settings → Appearance](assets/screenshots/settings-en.png) without changing Windows transparency settings. Stopped tunnels stay off after restart. Saving quick commands updates the current server immediately.

- Parallel commands show output and exit status per server. Return to see the latest result or search [command history](assets/screenshots/commands.png) by server or command.

- Review YAML, JSON and Python changes in the [remote editor](assets/screenshots/editor.png), search large logs in chunks and order tasks in a [personal queue](assets/screenshots/queue.png). Preview Slurm scripts, submit jobs, follow their status and confirm cancellation of your own individual jobs.

- Switch between direct SSH and an [always-on collector](docs/HEADLESS-MONITOR.md) in [Monitoring source](assets/screenshots/collector.png). Check webhook and Feishu [delivery attempts](assets/screenshots/deliveries.png) in Alerts.

- Inspect GPU processes by user, memory and utilization. Open a verified run, capture its environment, export JSON or browse MLflow through a read-only SSH connection.

- Compare up to eight runs by step or elapsed time. Resize the translucent Settings, Alerts and Transfers drawers with a mouse or keyboard.

- Persistent training Runs connect commands, parameters, exit codes, JSONL/text metrics, curves and diagnostic evidence. Choose Resources or Experiments on the home page; training points expire after 30 days.

- Layered GPU/system/process collection is connected to the production scheduler. Unknown metrics stay unknown; timestamps and gaps are preserved. The overview keeps four GPU gauges per row.

- Saved experiment workspaces connect server, directory, GPU, tmux, logs and service references. Terminal search, split layouts and file shortcuts keep context visible.

- Task exit codes and stop results reflect remote execution. Process-start identity guards prevent targeting a reused PID. Offline rules and phone summaries receive connection-state changes.

- History covers 30 minutes, 1 hour, 12 hours, 1 day and 1 week, with multi-GPU comparison, disk/network metrics, exports and task/alert event markers. Raw data expires after 24 hours, summaries after 30 days.

- Use task cards, incremental training logs, GPU availability reminders, configurable alerts, containers and service tunnel templates.

- Preview file synchronization and exclusions before applying changes. Save-and-upload distinguishes queued, uploading, success and failure; successful time is recorded only after transfer completion.

- Diagnostics and credential-free configuration backups help recovery and migration. HTTPS webhooks are optional and disabled by default. A separately started headless collector can retain history while the desktop is closed.

[0.22.1 release notes](docs/RELEASE-v0.22.1.md) · [Validation](docs/VALIDATION-0.22.1.md) · [Workspaces / tools guide](docs/WORKBENCH-GUIDE.md)

## Get started

Choose an attached package from Releases. Windows packages are unsigned and may trigger SmartScreen. Verify SHA-256 using the checksum file attached to that release. Packaging targets for macOS/Linux are verified only when the corresponding workflow and assets succeed.

Add or import an SSH connection, verify its fingerprint, then open Overview or Workbench. NVIDIA monitoring needs working nvidia-smi; Linux system monitoring reads /proc. Free VRAM is an observation, not a reservation.

[Detailed usage and recovery](docs/USER-GUIDE.md) · [Security](SECURITY.md) · [Headless collector](docs/HEADLESS-MONITOR.md)

## Development

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

The browser is a labelled simulated demo. Real SSH, terminals and SFTP require the Electron desktop process.

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [Architecture](docs/ARCHITECTURE.md)

```sh
npm run lint
npm run typecheck
npm test
npm run smoke
npm run build
npm run test:ui
npm run test:workflow
npm run test:editor
npm run test:orchestration
npm run test:previews
```

## Validation and scope

The validation ledger covers real SSH checks, packaged desktop tests and a ten-host simulation. It lists the exact scope and hardware.

[Current validation ledger](docs/VALIDATION-0.22.1.md) · [Packaging workflow](.github/workflows/package.yml) · [Benchmark methodology](docs/BENCHMARKS.md)

## Languages and guides

The app and README are available in ten languages. Machine-assisted translations still need native-speaker review. Remote output keeps its original language. Screenshots and the demo use simulated data in the light theme.

[Experiments](assets/screenshots/experiments.png) · [Experiment workspaces](assets/screenshots/workspace.png) · [Reminders & rules](assets/screenshots/reminders.png) · [Backup & migration](assets/screenshots/backup.png) · [History](assets/screenshots/history.png) · [Settings](assets/screenshots/settings-en.png) · [All screenshots](assets/screenshots/)

[Localization](docs/LOCALIZATION.md) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)
