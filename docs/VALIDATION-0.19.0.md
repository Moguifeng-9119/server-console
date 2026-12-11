# ServerConsole v0.19.0 validation ledger

Date: 2026-12-12 (Asia/Shanghai)

| Check | Result / scope |
| --- | --- |
| Unit/integration tests | 58 files / 441 tests passed on Windows |
| ESLint, TypeScript, production build | Passed |
| Research renderer | 19 checks passed including comparison, lazy loading, curves, correct metric CSV, stable chart instances, launch validation, independent runs, evidence, deletion, workspace defaults, delayed user edits and ten languages at 900px |
| Existing renderer regressions | 22 interface, 23 workflow, 19 workbench, 19 integration, 5 desktop, 8 monitoring, 9 navigation, 6 language and 60 layout checks passed |
| SSH/SFTP smoke | Two authenticated loopback fixtures passed collection, file/directory transfer, relay and failure paths |
| Native Windows package | Local NSIS build with optional native rebuild disabled, 24 terminal, 36 window/language/scale and 15 packaged IPC checks passed against the final source-matching executable |
| Real SSH task-to-run chain | One trusted server passed. The owned task exited 7, persisted loss values 0.5 / 0.3 / null and synthetic NaN/OOM evidence, then removed its exact directory. A second host closed the connection before SSH negotiation |
| Cross-platform source/package workflows | [Source CI](https://github.com/Moguifeng-9119/server-console/actions/runs/48891949687) and [desktop packages](https://github.com/Moguifeng-9119/server-console/actions/runs/48891952419) passed on Linux, Windows and macOS for `7c82204`. Windows installer upgrade and macOS universal architecture checks passed |
| Signing | Windows unsigned; macOS unsigned/unnotarized with manual updating |

## Native desktop load

Windows x64, Ryzen 9 8945HX (32 logical processors), 31 GiB memory, 1382 × 878
window at 250% scale. Ten loopback SSH hosts each streamed eight simulated
GPUs at 200 ms and supplied 200 process records. Two concurrent SFTP uploads
of 12 MiB each were verified by SHA-256. After warming all ten views, each of
60 timed switches required a matching server, model and eight gauges, followed
by two animation frames. P95 was 47 ms, maximum 50.2 ms and main-process event
loop P99 24.13 ms. This measures cached rendering and local SSH transport.

## Failure and recovery coverage

- A 4,500-line log commits its first 8,000 metric points, fails its second
  batch, retains the old cursor, and retries to the exact expected point count.
- A failed cursor commit does not duplicate already stored metrics or evidence.
- Task exit facts survive a failed event commit and a failed Run update; later
  observations reconcile and emit one completion event.
- Automatic log binding retries transient failures. Database tombstones prevent
  stale tasks from recreating a deleted Run after restart.
- Invalid pre-migration backups stop schema migration while preserving the
  original tables. Good backups pass integrity, schema and row-count checks.
- Downsampling retains missing counts and extrema. Step seeking uses a covering
  index without a temporary sort.
- Remote log timestamps remain on curves; client observation time controls
  stall detection. An hour of clock skew does not create an immediate stall.
- Disk diagnostics use a confirmed physical directory. Missing resolution and
  normalized '..' paths cannot select a guessed full filesystem.
- Delayed workspace defaults preserve both an edited directory and a GPU
  selection that the user intentionally cleared.

Browser journeys use labelled simulated training data. The real SSH acceptance
uses synthetic log records and a short owned shell task, not a model training
benchmark. Counts and receipts do not establish native GPU FPS or a fleet-wide
latency guarantee. Local ignored receipts are under test-artifacts; endpoints,
credentials and private keys are not published.

## Reproduce

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run smoke
npm run build
node scripts/gen-readmes.cjs
npm run test:ui
npm run test:desktop
npm run test:workflow
npm run test:research
node scripts/ui-finalize-regressions.cjs
npm run test:layout
node scripts/workbench-v18-ui.cjs
npm run test:monitor
npm run test:navigation
npm run test:language-ui
npm run dist:win:nsis
node scripts/native-ci.cjs
npm run benchmark:desktop
```

`native-ci` uses the unpacked application and isolated user data. Installer
upgrade checks run only on an isolated Windows CI runner because NSIS changes
registered installation state.
