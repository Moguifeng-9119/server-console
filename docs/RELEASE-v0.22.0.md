# ServerConsole v0.22.0

Edit files, inspect long logs and run a sequence of training jobs from one workspace.

- The light theme uses white, black and light gray across the dashboard,
  terminal, charts and editor. Color marks severity. Ten drawers remember
  their widths. Drag the left edge or use the arrow keys with the divider
  focused. **Settings → Appearance** includes **Reduce transparency**.
- Open **Files** to edit UTF-8 YAML, JSON, Python and shell scripts. Compare
  changes side by side before saving. The app checks for concurrent changes
  and tracks its own temporary files for cleanup after an interruption.
- Search large logs a page at a time and jump to a match across page boundaries.
  Large files stay read-only. The editor loads when you need it.
- In **Tasks**, create a personal queue for each server. It pauses on failure by
  default and checks the previous runner after reconnecting. Keep the desktop
  open to launch subsequent tasks.
- In **Slurm**, preview a script before submission. Track queued, running and
  completed jobs separately. Confirm the job's identity before asking Slurm
  to cancel an individual job owned by your account.
- Drag a terminal divider or focus it and use the arrow keys. Each server
  remembers separate sizes for rows and columns. Press Enter to reset a split.
- Create and edit experiment workspaces in a resizable drawer. New workspaces
  use the remote home directory when available. Offline paths can be entered by hand.
- Preview backup contents by category. Interrupted imports recover settings
  before the first page loads. Retrying a preview checks the same import record.
- Set GPU reminders, trigger and recovery thresholds, and quiet hours. Offline
  alerts use connection status. Restored rules stay off until you enable them.
- Keep encrypted credentials intact when the OS key store becomes unavailable.
  A recovery dialog opens the local data folder if startup cannot finish safely.
- On a new Windows profile the first encrypted save may take a few seconds.
  The app waits for the profile key before confirming that it saved a secret.

Card buttons stay in place when the pointer crosses an edge. Temperature
warnings use the configured temperature limit. Expired process data no
longer shows up as a current owner in search or on a GPU card.

The app also preserves damaged local records for recovery. An unreadable or
newer data file stays protected against writes. File sync now applies nested
directory exclusions consistently to watched changes and full scans.

The light walkthrough includes the editor and queue. Windows and macOS
packages are unsigned. macOS uses manual downloads. Verify the installer
against the attached SHA256SUMS.txt.

[Light interface](https://github.com/Moguifeng-9119/server-console/blob/v0.22.0/assets/screenshots/settings-en.png) · [Guide](https://github.com/Moguifeng-9119/server-console/blob/v0.22.0/docs/WORKBENCH-GUIDE.md) · [Editor](https://github.com/Moguifeng-9119/server-console/blob/v0.22.0/assets/screenshots/editor.png) · [Validation](https://github.com/Moguifeng-9119/server-console/blob/v0.22.0/docs/VALIDATION-0.22.0.md)
