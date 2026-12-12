# ServerConsole v0.22.1 validation

The patch targets panel appearance, local forwarding and saved commands.
See the [v0.22.0 record](VALIDATION-0.22.0.md) for the preceding live Linux
host, hardware sampling and storage measurements.

| Scope | Evidence |
| --- | --- |
| Windows source | 66 files, 558 tests, production build, TypeScript, ESLint and the two-server loopback SSH/SFTP smoke test. |
| Appearance | Tested System, Glass and Solid with simulated system transparency settings, keyboard selection, high contrast and forced colors in Chromium. Checked the sidebar, toolbar and settings drawer individually. |
| Windows appearance | Four launches using an isolated local profile on Windows with transparency off. Verified 28 px drawer blur and 18 px navigation blur in Glass, zero blur in System or Solid, forced-color fallback, 680 → 760 px drag and width persistence, keyboard reset, theme restoration and focus return. |
| Layout and previews | 60 browser layouts across ten languages, three window sizes and two sidebar widths. Checked narrow forms with populated rows and long host names. Decoded the 27-second WebM, checked 25 screenshots and all 49 GIF frames. The lowest light-pixel share was 95.75% and the highest colored-pixel share was 0.61% or less under the thresholds in the [preview test](../scripts/check-previews.cjs). |
| Local NSIS build | 25 terminal and SSH checks, 36 native window layouts and 23 packaged checks using isolated data. The local build skipped the optional native module rebuild. |
| Workflow | Delayed lists, edited and removed commands, invalid port text, a failed restore, stopping retries and long host names in a narrow drawer. |
| Forwarding | Loopback binds, an occupied port, shared SSH clients, cancellation during setup, late channels, manual restarts, write failure, damaged records and newer schemas. |
