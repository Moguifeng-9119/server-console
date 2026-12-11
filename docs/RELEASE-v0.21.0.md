# ServerConsole v0.21.0

Choose where to collect metrics and see what happened to each notification.

- In **Workbench → Monitoring source**, choose direct SSH or a collector on
  another computer. The desktop verifies the SSH endpoint, collector token and
  selected host before switching live data, history and usage. An unavailable
  collector stays visible and never triggers a silent switch back to local data.
- In **Alerts**, inspect delivery attempts, failure reasons and retry times.
  A request interrupted after sending needs your confirmation before retry.
  Task completions for different runs stay distinct during cooldown.
- Configure a generic HTTPS webhook or Feishu in the workbench. Tokens and
  private URLs use the operating system's credential store when available.
  Otherwise they expire at the end of the session.
- Preview the updated interface in the light screenshots, GIF and WebM.

Direct SSH remains the default. For continuous monitoring, start the optional
collector on an always-on host. When it manages hardware alerts, the desktop
pauses duplicate resource rules and idle GPU reminders. Training jobs and their
log monitors remain on the desktop.

Windows and macOS packages are unsigned. macOS uses manual downloads.
Check the attached SHA256SUMS.txt before installing.

[Setup](https://github.com/Moguifeng-9119/server-console/blob/v0.21.0/docs/HEADLESS-MONITOR.md) · [Delivery history](https://github.com/Moguifeng-9119/server-console/blob/v0.21.0/assets/screenshots/deliveries.png) · [Validation](https://github.com/Moguifeng-9119/server-console/blob/v0.21.0/docs/VALIDATION-0.21.0.md)
