# Usage and recovery guide

For experiment workspaces, task/log workflows, Slurm, diagnostics,
configuration migration and optional notifications, see the
[workbench guide](WORKBENCH-GUIDE.md). The
[current validation ledger](VALIDATION-0.22.1.md) distinguishes implemented tools,
real-host acceptance and pending platform coverage.

## Monitoring history

Use **History** on an overview card, or the **History** tab within a server. Choose 30 minutes, 1 hour, 12 hours, 1 day or 1 week, then a GPU/system and metric. Hover the chart for timestamps and values. Missing observations remain gaps. Stale live panels retain cached values with their sample age and disable process actions.

The local `monitoring.sqlite` database keeps 24 hours of second-level GPU data and 30 days of minute summaries. It cleans expired records and reclaims pages at startup and every 15 minutes. Direct SSH sampling stops when you quit the desktop app. A separately configured [headless collector](HEADLESS-MONITOR.md) can continue on an always-on host. The old JSON history imports once. The [seven-day storage measurement](VALIDATION-0.22.1.md#seven-days-of-hardware-history) covers a single GPU and shared host data.


This guide expands the README with first-use steps, transfer decisions, staging recovery, keyboard controls and a source map. The [Chinese guide](USER-GUIDE.zh-CN.md) covers the same workflows.

## Appearance and commands

Open **Settings → Appearance** and choose **Light** and **Glass**. High contrast keeps panels solid. In **Parallel Commands**, open [Command history](../assets/screenshots/commands.png) to search by command or server. Selecting a result fills the command field. Check the targets before running it. **Stop** closes the local SSH channels. A remote process can keep running.

## Start with a connection

Download the artifact for your OS from Releases and check its SHA-256. Open the desktop app, choose Servers, then import an existing SSH config or add and test a connection. Check its address, port, username, key path and host fingerprint. The browser demo uses simulated metrics.

In the overview, filter minimum free GiB **per card**, GPU model and owner. Stale samples do not count as available resources. Open Inspect, Terminal or Files. The file manager shows local files on the left and remote files on the right. Select items before uploading, downloading or opening Server relay. Free memory is an observation, not a reservation.

Remote NVIDIA sampling requires working `nvidia-smi`; system metrics read Linux `/proc`. A successful local Windows GPU query does not establish that the Linux SSH collector can monitor that laptop.

## Transfer decisions

```mermaid
flowchart TD
  A[Select files or a directory] --> B{Source and destination}
  B -->|Local to remote| C[SFTP upload]
  B -->|Remote to local| D[SFTP download]
  B -->|Remote to remote| E{rsync on both ends and source can SSH to target?}
  E -->|Yes| F[Direct rsync with temporary key and trusted host fingerprint]
  E -->|No or direct attempt fails| G[In-memory SFTP relay through this computer]
  C --> H[Task-owned staging]
  D --> H
  G --> H
  H --> I{Task-owned partial exists?}
  I -->|Yes| J[Full SHA-256 prefix comparison with progress]
  I -->|No| K[Transfer from start]
  J -->|Equal| L[Resume]
  J -->|Different| K
  K --> M[Check length and source version]
  L --> M
  M --> N[Optional supported checksum before replacement]
  N --> O[Replace final target after checks succeed]
```

Task details show the method actually used. Direct rsync keeps payload traffic off this computer; relay passes it through this computer. Skip-existing sync mode applies to rsync only.

Directories are discovered while transferring, so totals can grow. Prefix verification still reads the complete saved prefix: resuming a 99 GB partial requires reading those bytes. The new counter shows verification separately from transferred bytes and remains pauseable/cancelable; it does not remove that cost.

## Recovery and disk cleanup

SFTP stages use `<target>.scpart-<task-ID hash>`. An independent ownership journal is durably saved before the first staged write. It records exact paths, recovery inputs and remote endpoint identity. A crash before the debounced task-list save therefore retains enough information to restore the task.

| State or action | Staging behavior |
| --- | --- |
| Pause, error or app crash | Retain a visible recovery task; resume or remove it later |
| Resume | Compare the entire prefix; append only when it matches |
| Success | Check and rename, then release the staging record |
| Cancel or remove | Persist cleanup intent before deleting owned temporary files |
| Offline cleanup | Retain the pending entry and retry after the original server reconnects |
| Host/account/jump configuration changes | Refuse to transfer old ownership to the new endpoint |
| Corrupt journal or disk-write failure | Show an error and preserve the files and records |

GC targets exact owned paths with committed cleanup intent. It never scans an entire server deleting every `.scpart`, and does not expire paused transfers by age. Retained partials occupy disk; cancel or remove obsolete tasks from the transfer center.

Older remote remnants without recorded endpoint identity need manual inspection on the original server. **Forget old record only** removes local metadata and keeps unknown remote files. It must not be interpreted as successful remote cleanup.

Old persisted tasks without execution inputs are paused with a recovery explanation. The previous synthetic recovery error is migrated to this state, while real execution errors remain intact. Create a new transfer in the file manager instead of guessing missing IDs or editing JSON paths.

## Keyboard and text editing

Drag the sidebar, drawer, file or terminal divider to resize it. With the divider focused, use the arrow keys to resize, Home and End for its limits, or Enter to reset it. Double-click also resets it. Each server remembers separate proportions for terminal rows and columns. Each drawer remembers its width.

Press Space on a file checkbox or Enter on the open and action buttons. Dialogs keep Tab and Shift+Tab within the dialog, close with Escape and restore focus. When creating a relay folder, the first Escape closes the inline input and the next closes the dialog.

See [remote editing and log search](WORKBENCH-GUIDE.md#remote-files-and-log-search) for save limits and large files. Unsaved text protects close and navigation. Reloading asks before discarding a draft. Editing and reload controls are disabled during save. Terminal selection and session closing use separate buttons. Ctrl/Cmd+K opens commands when navigation is available.

## Local recovery notices

If the app cannot parse a saved list, the notice names the private backup
containing the original bytes. Use **Open data folder** to locate it. Treat
the file as sensitive. Exit the app before restoring an older copy. An
unreadable file, an unsupported newer schema or a failed backup leaves the
affected store locked. Check permissions and free space before restarting.
Review the state of remote tasks directly before launching replacements.

## Troubleshooting

| Symptom | First checks |
| --- | --- |
| Missing GPU | Run `nvidia-smi` on the remote host; check PATH, container GPU visibility and collection errors |
| First encrypted save takes longer on Windows | A new Windows app profile waits up to 15 seconds for the local encryption key. If it times out, check disk space and retry |
| Stale metrics | Check sample timestamps and connection errors. Overview polls every node at the configured interval; only a detail view slows background nodes |
| Long prefix verification | Check the verified-byte counter. A large partial requires a full read |
| Resume refused | Check changed sources, missing legacy inputs, changed endpoints and pending cleanup |
| Direct transfer unavailable | Check both rsync installations, source-to-target SSH connectivity and trusted fingerprints; inspect fallback details |
| Credentials requested after restart | Check Security for the OS storage backend; unavailable secure storage keeps new credentials for the session only |
| Saved credentials are locked | Unlock your OS key store and restart. The app protects the original server records against changes while locked |
| Startup recovery failed | Open the data folder from the dialog. Preserve all files, including the import journal. Check storage and permissions before restarting. If the journal is damaged, recover from a known good copy |
| Cleanup failure | Check the original endpoint, permissions and journal-write errors; inspect only the exact recorded paths |

## Source map

```text
src/App.tsx                    Navigation, global dialogs and draft guard
src/state.tsx / transfers.tsx  Sampling, alerts, settings and transfer subscription
src/resources.ts / history.ts  Per-card predicates and timestamped history
src/components/               Resource, file, terminal, settings and transfer UI
src/hooks/useDialogFocus.ts    Dialog focus and keyboard handling
src/i18n/locales/              Language resources
electron/main.cjs / preload.cjs / ipc.cjs  Desktop lifecycle and IPC
electron/ssh.cjs / sshconfig.cjs           Connection, collection and config parsing
electron/transfer.cjs           Queue and upload/download/direct-transfer orchestration
electron/resume-verifier.cjs    Streaming prefix checks and progress
electron/stage-journal.cjs      Durable ownership and cleanup intent
electron/transfer-staging.cjs   Recovery, identity checks and garbage collection
electron/task-store.cjs / safe-files.cjs  Execution inputs and target replacement
electron/store.cjs / hostkeys.cjs / forwardings.cjs  Credentials, trust and forwarding
tests/                         Behavioral and final-byte regressions
scripts/                       Browser, packaged app and opt-in live acceptance
docs/                          Guides, architecture and evidence
.github/workflows/             Cross-platform checks and packaging
```

After `npm ci`, run `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke`, `npm run build`, `npm run test:ui` and `npm run test:workflow`. Live acceptance requires explicitly authorized SSH aliases and a new dedicated test directory. See [architecture](ARCHITECTURE.md), [security](../SECURITY.md) and [release validation](VALIDATION-0.12.0.md).


Publishing: the manual `publish-artifacts` workflow accepts successful package/source run IDs for the same application commit, checks that only release documentation/media/workflows changed, retrieves the tested binaries, normalizes asset names, computes SHA-256 and creates a draft. It does not replace an existing release or automatically make the draft public. Add `docs/RELEASE-vVERSION.md` for the validated tag before dispatch.
