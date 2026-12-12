# Changelog

## 0.22.1 — 2026-12-12

- Choose System, Glass or Solid panels in Settings → Appearance. Keep high contrast opaque and preserve the previous transparency setting on upgrade.
- Save a manual stop for SSH forwarding, show failed restores and close local clients when the SSH connection ends. Only enable new rules after the local port binds.
- Protect quick commands against slow loading and incomplete saves. Refresh the active server's list immediately after a change.
- Preserve quick and parallel command output, check exit codes and signals, prevent duplicate starts and retain results across navigation. Search command history in its own resizable drawer.
- Improve narrow settings forms, keyboard access, translated labels and the light walkthrough.

## 0.22.0 — 2026-12-12

- Open remote text in an on-demand editor with syntax highlighting, find and replace, a side-by-side diff and conflict checks before saving.
- Browse large logs over SFTP in bounded pages. Search across page boundaries in a worker and jump to the matching byte.
- Queue personal SSH tasks per host. Reconnect to the recorded runner before advancing, and pause on a failed task by default.
- Review Slurm scripts before submission, track the scheduler's response and confirm an individual cancellation for the current account.
- Preserve malformed local records, protect newer formats and show recovery notices without exposing saved commands.
- Apply directory exclusions to watched and scanned changes. Reject excessive patterns explicitly and bound wildcard matching.
- Resize terminal splits with the mouse or keyboard. Remember each server's row and column proportions and keep both sessions visible while focus changes.
- Keep controls stationary on hover. Make saved appearance settings, monitoring thresholds and panel sizes portable in configuration backups.
- Add a resizable workspace editor with remote home detection and field-level validation. Preserve manual paths when the server responds late.
- Show backup counts before import. Reconcile committed presentation changes before the first render, and reuse the same operation ID on retry.
- Validate the full recovery journal before restoring files. Protect stored credentials during key store outages and reject imports that repoint an existing connection.
- Configure GPU reminders, quiet hours and recovery thresholds. Keep the duration tied to one GPU, including when the order of incoming samples changes.
- Use the temperature limit for heat warnings and exclude expired process owners from cards and search. Update common actions and warnings in all ten languages.
- Regenerate the light screenshots and walkthrough from the new interface.

[Release notes](docs/RELEASE-v0.22.0.md) · [Validation](docs/VALIDATION-0.22.0.md)

## 0.21.0 — 2026-12-12

- Select direct SSH or a persistent collector per server and keep resource history, alerts and usage linked to that source.
- Add a delivery history drawer with retry times and acknowledgement checks for generic webhooks and Feishu.
- Keep webhook paths and collector tokens out of renderer responses and configuration backups. Use OS encryption or session-only storage.
- Refresh the screenshots, GIF and WebM from a single light-themed capture.

[Release notes](docs/RELEASE-v0.21.0.md) · [Validation](docs/VALIDATION-0.21.0.md)

## 0.20.0 — 2026-12-12

- Connect verified GPU processes to their experiment using a process tree and runner identity check.
- Capture environment observations, preserve partial results and export redacted JSON per run.
- Browse MLflow experiments and curves through a bounded read-only SSH channel.

[Release notes](docs/RELEASE-v0.20.0.md) · [Validation](docs/VALIDATION-0.20.0.md)

## 0.19.0 — 2026-12-12

- Introduce a light graphite theme, adjustable drawers, a neutral icon and new screenshots and animation across all ten README pages.
- Preserve terminal sessions on server rename, handle delayed SSH replies and distinguish stale or partial measurements from zero.
- Protect pending sync work and transfer groups during failures, bound SFTP stream waits and virtualize large directory listings.
- Compare up to eight runs by step or elapsed time, filter by final metrics and export aligned series.
- Add persistent training Runs, JSONL/text metric adapters, uPlot curves, CSV export and evidence for OOM, NaN, step stalls and full working-directory filesystems.
- Add Resources/Experiments home views, workspace launch defaults, shared Zod validation and React Hook Form launch forms across ten languages.
- Isolate log parsing and source fingerprints in workers; batch SQLite writes with ACK backpressure and retry deduplication.
- Preserve terminal task outcomes across storage failures and prevent deleted Runs from being recreated by stale task settings.
- Validate a database backup before the research migration; retain metric points for 30 days and Run summaries until explicit deletion.

[Release notes](docs/RELEASE-v0.19.0.md) · [Validation](docs/VALIDATION-0.19.0.md)

## 0.18.1 — 2026-10-30

- Fix DevSync queue backpressure, process-query failure semantics, per-module collection health and history gaps.
- Protect SSH reconnects against late channel results, old client close events and cancelled jump-host setup.
- Isolate log rules in workers, keep terminal split positions stable, resolve workspace home paths and report real notification outcomes.
- Persist backup import results, refresh imported servers and recover interrupted configuration transactions on startup.
- Include runtime tray resources and macOS ZIP assets; use manual updates for unsigned macOS builds.

[Release notes](docs/RELEASE-v0.18.1.md) · [Validation](docs/VALIDATION-0.18.1.md)

## 0.18.0 — 2026-10-26

- Wire tiered GPU streaming, system and process collectors into production IPC, with bounded publishing and per-server telemetry subscriptions.
- Preserve unsupported GPU values, lane timestamps, history peaks and missing intervals; expire usage summaries alongside monitoring retention.
- Check remote command results and process-start identity for task/process termination. Preserve all application settings when switching languages.
- Connect reports to SQLite history, service templates to actual SSH forwarding, and task/workspace shortcuts to the correct terminal and directory.
- Add saved experiment workspaces, terminal search/split layouts, incremental training-log progress and resource-history comparisons with event markers and exports.
- Add read-only Slurm inspection, connection diagnostics, credential-free configuration backup/import, and optional HTTPS webhook notifications.
- Track save-and-upload success after transfer completion, discard paused pending changes, and bound directory scans while rejecting symlink escapes.
- Add an explicitly started, token-authenticated headless SSH collector with persistent SQLite history. Desktop startup does not launch it.
- Refresh ten README pages and release evidence; add checksums and isolated Windows installer-upgrade CI tooling.

Validation and remaining platform boundaries: [0.18.0 ledger](docs/VALIDATION-0.18.0.md).

## 0.13.2 — 2026-10-07

- Fix overview GPU grids to four columns at all supported widths.
- Widen the preferred server card size; narrow cards shrink gauges and text spacing while retaining four columns.
- Verify 40 browser layout cases and the local Windows installer payload.

Local evidence: [0.13.2 validation ledger](docs/VALIDATION-0.13.2.md).


## 0.13.1 — 2026-10-07

- Use two GPU gauge columns by default and four in sufficiently wide server cards; never auto-fit odd column counts.
- Remove large filled GPU tiles, normalize ring sizes and improve metric text spacing.
- Validate 40 simulated GPU-count/window/theme combinations and existing monitoring interactions.

Evidence: [0.13.1 validation ledger](docs/VALIDATION-0.13.1.md).

## 0.13.0 — 2026-10-07

- Independent per-host polling and immediate cached panels prevent a slow host from blocking navigation.
- Retain visited file panes and reduce unrelated monitoring rerenders.
- Replace overview GPU widgets with circular utilization gauges that open and highlight the selected GPU.
- Expose history monitoring with five ranges from 30 minutes to one week, device/metric selectors, real timestamps and gaps.
- Persist samples in a SQLite worker, automatically expire 24-hour raw data and 30-day minute summaries, reclaim pages and import legacy JSON once.
- Add 15 backend regressions and eight monitoring UI checks; measure seven-day disk capacity using the production schema.

Evidence: [0.13.0 validation ledger](docs/VALIDATION-0.13.0.md).

## 0.12.3 — 2026-10-07

- Publish an assisted Windows NSIS installer as the primary Windows release download.
- Preserve terminal instances, scrollback, background output and per-server selected tabs across session/server/overview navigation.
- Maintain bounded terminal replay while attached and sequence live messages to avoid replay races; recover history on renderer reload.
- Select remaining sessions after close and discard terminal opens belonging to removed or updated server configurations.
- Cache directory sorts with a reusable collator, load local/remote paths independently and keep file/terminal tabs accessible without fresh metrics.
- Add seven responsive-navigation/race checks and extend native terminal checks from 16 to 21.

Scope and evidence: [0.12.3 validation ledger](docs/VALIDATION-0.12.3.md).

## 0.12.2 — 2026-10-06

- Require SSH command exit success for process termination and service restart; reject failures, signals and missing statuses.
- Reuse ten language catalogs for native/backend text, persist language safely, preserve preferences after resource failures and support keyboard cancellation of delayed switches.
- Reject failed HTTP update responses, malformed releases and invalid stable version numbers.
- Persist exact direct-transfer key ownership and relay execution inputs before remote changes; recover after crashes, serialize account key edits, preserve failed cleanup records and prevent removed tasks from resurrecting.
- Fix SFTP rate limiting under backpressure, shared concurrent accounting and live limit changes; apply limits to direct rsync.
- Add 58 regressions since 0.12.0, six production-language failure/race cases and an opt-in real two-server packaged-desktop acceptance harness.

Current evidence: [0.12.2 validation ledger](docs/VALIDATION-0.12.2.md). Packages remain unsigned.

## 0.12.1

- Reserve a separate Windows title-bar band for native window controls, including settings, transfers and dialog overlays.
- Adapt toolbars, segmented controls, settings rows and dialog actions to long translations and narrow windows.
- Add geometry regressions for all ten languages and packaged native window checks, including Windows display scaling and maximized windows.

## 0.12.0 — 2026-10-06

- Commit staging ownership before writes and cleanup intent before deletion; restore crash-orphaned tasks and retry exact owned cleanup on server reconnect. Preserve unknown legacy stages, corrupt journals and failed writes.
- Show complete SHA-256 prefix-check progress separately from transferred bytes, with cancellation and reader-failure handling.
- Explain old recovery limitations as paused records and provide metadata-only removal for unowned legacy stages. Preserve overview polling behavior.
- Localize previously hardcoded file/import/relay/parallel/editor flows; complete ten locale key contracts and load non-English resources on demand. Machine-assisted wording still needs full native-speaker review.
- Add keyboard file selection/open/actions/resizing, terminal buttons, relay focus and unsaved/saving text navigation protection. Wrap sidebar footer actions for longer translations.
- Add 12 staging/recovery regressions, 10 locale contracts, production workflow/language checks, ESLint/Hooks CI, English/Chinese detailed guides, simulated demonstration and transfer screenshots.
- Verify real 16 MiB SSH/SFTP upload/download hashes, forced transfer-subprocess recovery, prefix progress and remote staging cleanup on one six-H100 Linux host. Second host unavailable; real cross-server rsync remains pending.

Current source and platform evidence: [0.12.0 validation ledger](docs/VALIDATION-0.12.0.md).

## 0.11.1 — 2026-10-05

- Stop and replace active port forwards promptly by closing their local sockets and SSH channels.
- Cancel obsolete forwarding starts during connection setup, SSH handshake and local bind. Serialize listener changes, preserve the latest disable/remove intent and propagate remote channel closure.
- Disable electron-builder auto-publication explicitly for every desktop packaging command; tag builds no longer require a publishing token.
- Run packaged native IPC/SSH checks in the manual Windows/Linux/macOS build workflow, with isolated test data and credentials.
- Expand native checks to terminal resize, SSH forwarding, active-tunnel stop, credential encryption policy and authenticated restart, history and host-trust persistence. Distinguish Windows DPAPI from Playwright's macOS MockKeychain.

Local Windows validation: 84 tests in 9 files, 22 browser checks and 16 packaged native checks passed, as did type checking, production build and SFTP smoke. Cross-platform native results and published assets are recorded separately in the [validation ledger](docs/VALIDATION-0.11.1.md).

## 0.11.0 — 2026-10-05

- Find GPUs by single-card free memory, model and owner; open monitor/terminal/files directly. Show freshness and default multi-card views to a compact matrix.
- Group settings, expose credential mode/backend, add active/resolved alert details and suppress demo notifications. Limit toasts to two with dismissal.
- Add visible process actions, modal visual/focus stacking, keyboard containment and focus restoration. Maintain redesigned labels in English/Simplified Chinese with documented fallback.
- Compute CPU busy percentage from `/proc/stat` deltas. Preserve all GPU indices for a PID and associate users with GPU processes.
- Record stable samples with actual timestamps; keep gaps and discard untimestamped legacy history.
- Persist task execution inputs independently from the public view, mark unsupported legacy recovery and expose persistence errors.
- Use verified task-owned staging for upload/download/local relay; reject source changes and mismatched checksums before replacement. Normalize conflicting paths and lock directory/child targets.
- Honor cancellation before commit; retain manifests on cleanup failure. Restore TOFU persistence, session-only weak-backend credentials and safe validated legacy migration.
- Fail closed on damaged host-trust files or failed trust writes; block overwriting corrupt credential stores. Stop connection-time sweeps of other sessions' temporary direct-transfer keys/directories.
- Preserve the in-memory server list on failed configuration writes; validate imported lists before saving. Isolate the native test instance/data and verify packaged source/assets plus computed shell output.
- Wait for SSH handshake before connection reuse; deduplicate simultaneous SFTP requests.
- Keep rsync direct relay with staged local SFTP fallback; disable unsafe streaming tar/scp fallback.
- Update README positioning/download entry/media, add architecture/validation/benchmarks/localization/roadmap/contribution/security documents and issue forms.
- Add production browser checks, 10/30-session synthetic benchmarks, macOS verification CI and manual unsigned packaging without auto-publication.

Local checks passed: 76 behavioral tests, 22 browser checks and 9 Windows packaged native checks. The release provides the locally validated unsigned Windows x64 portable package. Real GPUs, remote rsync, OS key stores and macOS/Linux packaging remain separate validation gates. See [VALIDATION](docs/VALIDATION.md).
