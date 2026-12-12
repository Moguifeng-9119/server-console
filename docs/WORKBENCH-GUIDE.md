# Workspaces and operational tools

ServerConsole combines SSH monitoring, a retained terminal, and SFTP with tools
for an experiment's lifecycle. Open **Workbench**, then select the intended server.
Read the server label and connection/sample state before operating a task.

## Appearance and drawers

Open [Settings → Appearance](../assets/screenshots/settings-en.png) to choose
**Light**, adjust information density and select **Panel appearance**.
**System** follows the device's transparency preference. **Glass** adds a
frosted background to the navigation and drawers even if the system has
transparency disabled. **Solid** turns it off. High contrast and forced
colors always use solid backgrounds. The note below the selector describes
the active effect. A previous **Reduce transparency** choice maps to **Solid**.
The light theme uses white reading surfaces and grayscale controls.
Warning text and small severity indicators highlight thresholds.

Each drawer remembers its own width. Drag its left edge, or press Tab until
the divider has focus and use the left and right arrow keys. Home and End
select the narrowest and widest sizes. Press Enter or double-click the
divider to restore the default width. The expand button fills the window
without replacing the saved width. Press Escape to close the active drawer.

## Quick commands and forwarding

Open **Settings → Workflow**. Give each quick command a name and a command,
then save. The list at the top of an open server updates immediately.
Selecting a command runs it on that server. Delete an unwanted row explicitly.
Closing the drawer with unsaved command changes asks you to confirm.
A failed command shows its error alongside any available output.
Closing a result dialog leaves the command running until it exits or times out.

## Parallel commands

Select the online servers you intend to use, enter the command and choose
**Run**. Each column shows its own output and exit status. Only exit code 0
without a termination signal counts as success. **Stop** closes the local
SSH channels. A remote process can continue running, so check its state
before starting it again.

You can leave this page while a command runs. The most recent result stays
in memory until you start another command, clear the output or exit the app.
Long output keeps its tail and shows a truncation notice.

Open [Command history](../assets/screenshots/commands.png) to search by
command or server. Selecting an entry fills the input. Check the targets
before pressing **Run**. The history file stores the last 200 commands
locally, without their output. Recognized sensitive parameters skip history,
but detection is incomplete. Keep secrets out of the command line. Truncated
commands cannot be reused. **Clear history** removes entries for all servers
after confirmation. **Clear output** discards the current in-memory result.

## Local forwarding

For forwarding, select the SSH server and enter a local port, a host as seen
from the server and its remote port. Choose **Add**. The listener binds to
`127.0.0.1`. **Listening** confirms the local bind. Start the remote service
separately. If a start fails, correct the cause and choose **Start** on the
saved rule. **Stop** closes active clients and disables automatic startup.
If saving that change fails, the listener closes and the app displays the
error. Retry **Stop** when storage is available.

## Experiment workspaces

Choose **Experiment workspaces** and open the [workspace drawer](../assets/screenshots/workspace.png).
Enter a name. A new workspace starts in the remote home directory if SFTP
can read it. When offline, enter an absolute path. A late response keeps
any path you have already typed. Use **Edit** on a saved card to change it.
Optional fields include GPU selection, task reference, tmux session, log path
and service ports. Saving a workspace records context without running commands
or reserving GPUs.
Use explicit terminal/file actions to enter the saved context. Only open a tmux
session after checking its server and session name. A remote process survives a
desktop restart only when managed remotely, for example with tmux or a task runner.

Terminal search acts on retained terminal output. Split layouts and names belong
to the selected server. Closing a terminal and stopping a remote experiment are
different actions: inspect the task or remote session to determine its state.

## Tasks, logs, alerts and services

Create a task with an absolute directory and explicit command. Inspect its output
and actual exit code. A failed status request is an unknown state, and a failed
stop request must not be displayed as success. Process identity is checked before
sending termination signals; PID alone cannot identify an old process safely.

The personal queue runs one task at a time on each server. Add saved tasks in
the order they should start, then start the queue. A running task can be its
first item. Scheduled tasks use a separate timer and cannot join the queue.
Pausing the queue leaves the current process running. A nonzero exit pauses
the queue by default. An explicit stop also pauses it. The desktop checks the
runner and its exit record before it launches the next task. If the desktop
is closed, the next task waits for reconnection. When a launch is uncertain,
check the runner before starting another copy. The queue has no GPU lock.

Log monitors read appended data incrementally with bounded buffers. Rotation or
truncation resets the offset. Use a narrowly scoped file and matching expressions
to extract training step/epoch/loss. Bounded reading can skip an excessive backlog;
the UI should expose skipped data rather than imply complete log capture.

Open [Reminders & rules](../assets/screenshots/reminders.png) and choose a GPU
model, minimum free memory and duration. One card must meet all three conditions
continuously. A reminder pauses after firing. It does not reserve the GPU.

Set a trigger and recovery threshold for temperature or utilization. For example,
trigger above 85 °C and recover at 80 °C to avoid repeated alerts near the limit.
The occupied-but-idle rule checks low utilization and high memory use on the
same GPU. The offline rule uses connection status. Set both quiet hours or leave
both blank. If the remote collector handles alerts, configure its rules there.
Delivery errors and cooldowns do not change the underlying monitoring condition.

**Diagnostics & backup → Notifications** handles task, resource and training
events. The separate threshold webhook in **Settings → Monitoring** retains
its own destination. Enter an HTTPS endpoint and save before testing.
The [Feishu text adapter](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)
checks the response code as well as HTTP status. Configure a compatible
custom bot. Signing secrets and custom headers are not supported.

Open **Alerts → Deliveries** to see failures, uncertain outcomes and retries.
A successful delivery means the endpoint acknowledged the request. A generic
webhook uses HTTP 2xx. It cannot verify that a person read the message.
Transient failures can retry four times after 15, 45, 135 and 405 seconds.
A connection lost after a possible send leaves delivery unconfirmed.
Review the destination before explicitly retrying. Receiver support for the
Idempotency-Key header helps prevent duplicates. Disabled notifications and
messages for previous destinations are never replayed to a new URL.
The app keeps local delivery history for 30 days and up to 20 attempts per
message. Use the OS credential store to retain URLs between sessions.

Jupyter, TensorBoard and web-service templates use explicit launches and localhost
SSH forwards. A forwarded port does not start the server process automatically.
Bind remote services to loopback and keep their own authentication enabled.

## History and reports

Open **History** from a server or overview card. Choose 30 minutes, one hour,
12 hours, one day or seven days. Select devices/metrics, compare GPUs, inspect
timestamps, zoom, and export the displayed data. Disk rates are per device and
must not be summed across both a whole disk and its partitions. Missing data
remains a gap; interpolated display motion is not an additional observation.

Reports use persisted history and its coverage. They are not billing records.
User GPU time excludes disconnected intervals and does not prove exclusive use.
Second-level GPU measurements expire after 24 hours. Minute summaries and usage data expire
after 30 days. The separately started [headless collector](HEADLESS-MONITOR.md)
can store its own history on an always-on machine while the desktop is closed.

## File synchronization

Select source, destination, direction and exclusions, then generate a preview.
Review additions, updates and any proposed deletions before applying. Delete
extraneous files only when explicitly requested and after the copy phase succeeds.
The preview is revalidated before use; it does not lock either directory.

Save-and-upload tracks detected changes, queueing, uploading, success and errors.
Its successful timestamp changes only after the associated transfers complete.
Pausing cancels pending local changes; it does not claim already-running uploads
were canceled. Symlinks and excluded trees are skipped, and scan limits require
choosing a smaller directory or stronger exclusions.

## Remote files and log search

Open a UTF-8 file up to 512 KiB from **Files**. Choose Edit for highlighting,
find and replace. Open the diff to compare your draft with the original text.
The editor loads on demand. Reopening the server or reloading the file can
discard a draft, so follow the confirmation prompt. If the remote bytes have
changed, copy your draft somewhere safe and reload before merging. A save
writes a temporary file in the same directory, checks the target again and
requires a safe replacement operation. The cleanup journal records the exact
owned temporary path and server identity.

Larger text files use a read-only paged viewer. Search a literal of up to 512
UTF-8 bytes and continue in 16 MiB passes. The result list keeps the first
250 positions and counts further matches. The snapshot ends at the file size
observed when it was opened. Refresh to see appended data or after rotation.

## Diagnostics and Slurm

Diagnostics check SSH, readable procfs and available NVIDIA/rsync/tmux/Slurm tools,
plus SFTP capability. This operation does not install packages or write remote
test files. Diagnostic export omits credentials and redacts recognized secrets.
Review free-text content before sharing an export.

List jobs, inspect details with `scontrol` or read the scheduler's stdout file.
To run a job, fill in the directory, command, time and resource requests. Review
the script before confirming. Each preview is valid for a single submission.
The scheduler returns a job number when it accepts the script. Check the
receipt for the observed queue state. Accounting may take time to catch up.
An interrupted submission stays unconfirmed until the application can match
its receipt with a job. Check the cluster before submitting a replacement.

To cancel, choose an individual numeric job ID. Check its owner, name and
submission time. After confirmation the application checks the identity again
and requests cancellation for the connected account only. A request remains
pending until the scheduler reports the result. Array and heterogeneous job
identifiers cannot be entered for cancellation. Site policies still apply.

## Configuration backup and migration

Export configuration, then store the JSON privately. Exports contain connection
addresses and key-file references, workspaces and selected rules/templates/layout
preferences; they omit passwords, passphrases, private-key contents, environment
secrets and webhook URLs. Review command templates for application-specific
secrets that pattern-based redaction cannot recognize.

Choose **Diagnostics & backup** and open a file in **Backup & migration**.
Check the [preview](../assets/screenshots/backup.png) before confirming. Matching
IDs update display settings. An existing connection keeps its authentication
method. A conflicting host, port, account or jump host blocks the import.
Records for removed servers remain on the original computer and the export
reports how many were skipped. Other items stay in place. Imported rules and reminders start
disabled. Schedules stay off. If the reply is interrupted, retrying the same
preview checks the existing operation ID. Restart to apply the imported language,
appearance, panel sizes, terminal layout and monitoring thresholds. The app
checks for committed changes before displaying the first page.

The app keeps a local pre-import recovery export. Rebind key paths and
enter credentials on the new computer. The recovery export is also credential-free,
so it cannot replace a separate secure backup of your own SSH keys.

For staging recovery, file-transfer guarantees and keyboard controls, see the
[complete usage guide](USER-GUIDE.md) and [security policy](../SECURITY.md).
# Training runs (0.19)

Choose **Experiments** on the home page or in Workbench. Open **New training run**,
enter an absolute working directory and a launch command, then explicitly start.
Parameters are recorded metadata; put executable arguments in the command.
Opening Experiments from a workspace supplies its directory and GPU selection.

Each launch gets a separate Run and an owned stdout/stderr log. The detail page
contains training curves, logs, parameters, observed exit status and diagnostic
evidence. Terminal and Files open that Run's working directory. JSONL accepts
flat numeric fields or a `metrics` object; text supports `step=1 loss=0.5 lr=0.001`.
Use total steps only when known; ETA stays unavailable without measured progress.

Use **Attach log** to import another absolute log path from its beginning. Choose
a file belonging to this experiment; automatic capture always uses the unique
owned output log. Training points expire after 30 days; Run summaries remain.
Deleting a completed Run removes its metrics and evidence. Active or unknown
Runs require status reconciliation before deletion. Diagnostics show evidence
and do not stop or restart tasks.
