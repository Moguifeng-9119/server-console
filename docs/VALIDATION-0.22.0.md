# ServerConsole v0.22.0 validation

| Scope | Evidence |
| --- | --- |
| Local checks | 66 files, 548 tests on Windows, ESLint with no warnings, TypeScript and a production build |
| Editor | UTF-8 and CRLF, side-by-side diff, changed targets, short reads, timeouts, page boundaries and interrupted cleanup. Three cancelled comparisons while the worker was loading left the next diff intact |
| Queue | Exit codes, failed writes, stale revisions, process restart on either side of remote dispatch, and uncertain launches |
| Slurm | Local command and SSH fixtures checked script preview, scheduler responses, lost replies, job identity, access checks and cancellation. No live cluster was modified |
| Hardware | A Linux host passed nine checks over a trusted SSH connection. The test queue advanced after exit 0, paused after exit 3 and left the final task unsent. Three owned test directories were removed. The second endpoint closed before the handshake |
| Live file I/O | Ten checks on one Linux host from the isolated Windows package. Interrupted an upload by terminating the test process, resumed with a verified prefix and checked 6,705,000 bytes against SHA-256. Also checked overlapping log pages, truncation, a UTF-8 CRLF edit, file mode 0600, stale edit rejection, download and cancellation. Removed the marked test directory |
| Local Windows package | 24 native terminal checks, 36 native layout cases and 23 packaged checks on isolated storage. This local package skipped the optional native rebuild |
| Load | [Three runs of 60 cached switches each](BENCHMARKS.md#desktop-switching-in-v0220) at 250% scale on a Ryzen 9 8945HX with 31 GiB RAM. Ten loopback SSH hosts, eight simulated GPUs and 200 processes each, 200 ms input and two concurrent SFTP uploads. Per-run switch P95 20.6 / 21.1 / 21.0 ms, main-loop P99 22.04 / 22.23 / 22.02 ms. Each run verified 24 MiB by SHA-256 |
| Recovery | Invalid bytes, unavailable storage, unsupported schemas, damaged queues and interrupted imports. The packaged app preserved the original damaged file without showing command contents. Verified first encrypted save, three forced exit points, decrypted credentials after restart and the first launch after a committed import |
| Interface | Ten languages, three window sizes, both normal and minimum drawer widths. Checked terminal split resizing, storage errors, alert limits and stale GPU owners. Verified 25 light screenshots, all 49 GIF frames and the app icon. Decoded the full 27-second WebM walkthrough. The ten-language check also covers long backup filenames and the occupied-but-idle rule |
| Distribution | [Source CI](https://github.com/Moguifeng-9119/server-console/actions/runs/48925717746) and [desktop packages](https://github.com/Moguifeng-9119/server-console/actions/runs/48925718835) passed for `f64aa98` on Linux, macOS and Windows, including the NSIS upgrade from v0.21.0. All three platforms passed 24 terminal checks and 23 packaged checks each. Native layout coverage included 36 Windows cases and 12 each on macOS and Linux. |

The SSH relay smoke test used two loopback servers. Only one external
SSH host accepted a connection. The collector test used a temporary local
service and a trusted SSH connection for read-only observations. MLflow,
Slurm and external notification delivery used local fixtures.

## Sampling and storage

- A local Windows process fed output from an RTX 5070 Ti Laptop GPU to the
  streaming collector. At a requested 200 ms interval, 24 samples had a
  median spacing of 202 ms and a P95 of 216 ms. Fan speed was unavailable.
- A synthetic seven-day SQLite 3.54.1 database used 52.29 MiB for six
  metrics on one GPU. Including three shared server metrics raised the
  total to 64.45 MiB. The measurement includes SQLite side files after
  cleanup. The latest 24 hours used second buckets. The earlier six days
  used minute summaries. This models the retained data for a 200 ms feed.
- A one-week utilization query returned 673 points in 61.76 KiB. JavaScript
  heap use grew by 3.23 MiB during this one query in the batch utility.
  These figures do not measure steady desktop memory usage.

## Reproduce

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run smoke
npm run build
node scripts/gen-readmes.cjs
npm run test:previews
npm run test:ui
npm run test:language-ui
npm run test:navigation
npm run test:monitor
node scripts/workbench-v18-ui.cjs
node scripts/ui-finalize-regressions.cjs
npm run test:editor
npm run test:orchestration
npm run test:collector
npm run test:research
npm run test:desktop
npm run test:workflow
npm run test:layout
```

Use `npm run dist:win:nsis` on Windows followed by `node scripts/native-ci.cjs`
and `npm run benchmark:desktop`. The native checks use isolated app storage.
