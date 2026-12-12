# ServerConsole v0.22.1

Open **Settings → Appearance**. Choose **Light** for the theme and **Glass**
under **Panel appearance** to get frosted panels without changing Windows
settings. **System** follows the device preference. **Solid** removes blur.
High contrast and forced colors keep panels opaque. Upgrading preserves
your previous choice.

**Settings → Workflow** now shows which ports are connecting, listening or
waiting for a retry. Stopping a tunnel closes its clients and disables it
on subsequent launches. A failed bind leaves the rule available to retry.
Saved quick commands update immediately in the current server header.
Incomplete rows stay visible until you finish or delete them.

Quick commands and parallel runs now check exit codes and signals.
Short commands retain both output streams. Leaving the page preserves
the latest parallel result. Search by command or server in the new
[history drawer](https://github.com/Moguifeng-9119/server-console/blob/v0.22.1/assets/screenshots/commands.png).
Stopping output closes the SSH channel. The remote process may continue.

The dashboard, drawers, editor and walkthrough use the same light palette.
Severity labels and small indicators carry the remaining color.

Windows and macOS builds are unsigned. Windows may display a SmartScreen
warning. Download the macOS update manually. Compare the file's SHA-256
with the attached SHA256SUMS.txt before installing.

[Appearance](https://github.com/Moguifeng-9119/server-console/blob/v0.22.1/assets/screenshots/settings-en.png) · [Guide](https://github.com/Moguifeng-9119/server-console/blob/v0.22.1/docs/WORKBENCH-GUIDE.md) · [Validation](https://github.com/Moguifeng-9119/server-console/blob/v0.22.1/docs/VALIDATION-0.22.1.md)
