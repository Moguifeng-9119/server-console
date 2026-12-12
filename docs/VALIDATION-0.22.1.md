# ServerConsole v0.22.1 validation

The patch targets panel appearance, local forwarding and saved commands.
See the [v0.22.0 record](VALIDATION-0.22.0.md) for the preceding live Linux
host, hardware sampling and storage measurements.

| Scope | Evidence |
| --- | --- |
| Windows source | 67 files, 577 tests, production build, TypeScript, ESLint with zero warnings and the two-server loopback SSH/SFTP smoke test. |
| Appearance | Tested System, Glass and Solid with simulated system transparency settings, keyboard selection, high contrast and forced colors in Chromium. Checked the sidebar, toolbar and settings drawer individually. |
| Windows appearance | Four launches using an isolated local profile on Windows with transparency off. Verified 28 px drawer blur and 18 px navigation blur in Glass, zero blur in System or Solid, forced-color fallback, 680 → 760 px drag and width persistence, keyboard reset, theme restoration and focus return. |
| Layout and previews | 60 browser layouts across ten languages, three window sizes and two sidebar widths. Checked command history, narrow forms with populated rows and long host names. Across 26 screenshots and all 49 GIF frames, at least 95.75% of pixels were light and no more than 0.61% were colored under the [preview test](../scripts/check-previews.cjs). All 676 WebM frames decoded at 1440 × 930. At least 95.71% of each frame was light and at most 0.71% was colored. |
| Local NSIS build | 26 terminal and SSH checks, 36 native window layouts and 23 packaged checks using isolated data. The local build skipped the optional native module rebuild. |
| Native command UI | Two authenticated loopback sessions returned exit codes 0 and 7. Verified navigation and renderer reload during execution, cancellation, a 380 px search drawer, Unicode output truncation and command outcomes across application restart. |
| Workflow | Delayed lists, edited and removed commands, invalid port text, a failed restore, stopping retries and long host names in a narrow drawer. |
| Command regression tests | Checked nonzero exit codes, termination signals and missing statuses, stdout and stderr, partial UTF-8 reads, cancellation during a shared handshake, late replies, history write failures and sensitive parameters. Renderer tests covered duplicate submission, navigation, stale searches, blocked reuse of truncated commands, delete failure and confirmation before clearing history. |
| Forwarding | Loopback binds, an occupied port, shared SSH clients, cancellation during setup, late channels, manual restarts, write failure, damaged records and newer schemas. |
| Live SSH | Verified the host key of one Linux server and forwarded 32 KiB through an ephemeral echo server bound only to loopback. Bytes matched. Stop closed both connections and the remote process exited with code 0. A new manager read the disabled rule without opening the listener. The second host closed before authentication. |
| Load | [Twelve local trials](BENCHMARKS.md#panel-appearance-in-v0221) with ten SSH fixtures and two concurrent uploads. Tested 1440 × 900 at 100% scale and 923 × 600 at 250% scale. Glass and Solid each measured 20.8 ms P95 across 180 cached switches per scale. The largest per-run main-loop P99 was 27.74 ms. |
| Distribution | [Source CI](https://github.com/Moguifeng-9119/server-console/actions/runs/48934366726) and [desktop packages](https://github.com/Moguifeng-9119/server-console/actions/runs/48934368140) passed for `1217727` on Windows, macOS and Linux. Each platform passed 26 terminal checks and 23 packaged checks. Native layout coverage included 36 Windows cases and 12 each on macOS and Linux. |
| Windows upgrade | Installed v0.22.0, upgraded to v0.22.1 and verified settings migration in an isolated Windows runner. The downloaded NSIS installer matched the upgrade receipt. Its SHA-256 is `9d6168da744bba02e9930837802710ac9114fc275a1862aeea127db6c395a841`. |
| Windows package contents | Exported `1217727` with Windows line endings and rebuilt the renderer. Matched 137 code, locale and renderer files byte for byte after aligning 29 generated chunk names and their references. This comparison excludes the Electron runtime and third-party dependencies. |
| Windows package rerun | Repeated the 26 terminal checks, 36 layout cases and 23 packaged checks on the extracted CI build. Ran 100 additional window configurations across all ten languages, five device scale factors and two window states, including the narrow command drawer. The title bar reserved at least 34 CSS pixels. A separate load run recorded switch P95 20.6 ms and main-loop P99 26.10 ms with both uploads verified. |

## Seven days of hardware history

The [capacity script](../scripts/history-capacity.cjs) ran with the Windows
installer's Electron 44.12.2, Node 24.23.0 and SQLite 3.54.1. It created
[synthetic seven-day databases](evidence/history-capacity-0.22.1.json)
with 24 hours of second-level GPU buckets and six earlier days of minute
summaries. Each second represents five observations at 200 ms intervals.
The GPU channels cover utilization, memory percentage, used and total
memory, temperature and power.

| Series | GPU second buckets | Minute rows | Database, WAL and shared-memory files |
| --- | ---: | ---: | ---: |
| One GPU | 518,400 | 60,480 | 52.29 MiB |
| One GPU and three shared host metrics | 518,400 | 90,720 | 64.45 MiB |

The shared metrics cover overall GPU utilization, CPU and system memory.
Count them once per host. SQLite page sizes, values and identifiers affect
the result. Additional disk, mount, network and experiment data are outside
this measurement. A weekly utilization query returned 673 points and
increased the standalone process's JavaScript heap by 3.24 MiB in the
GPU-only test. This measures a single query. Total desktop memory also
depends on open panes, devices and log buffers.
