# ServerConsole v0.22.0 validation

| Scope | Evidence |
| --- | --- |
| Local checks | 66 files, 514 tests on Windows, ESLint with no warnings, TypeScript and a production build |
| Editor | UTF-8 and CRLF, side-by-side diff, changed targets, short reads, timeouts, page boundaries and interrupted cleanup |
| Queue | Exit codes, failed writes, stale revisions, process restart on either side of remote dispatch, and uncertain launches |
| Slurm | Local command and SSH fixtures checked script preview, scheduler responses, lost replies, job identity, access checks and cancellation. No live cluster was modified |
| Hardware | A Linux host passed nine checks over a trusted SSH connection. The test queue advanced after exit 0, paused after exit 3 and left the final task unsent. Three owned test directories were removed. The second endpoint closed before the handshake |
| Local Windows package | 24 native terminal checks, 36 native layout cases and 21 packaged checks on isolated storage. This local package skipped the optional native rebuild |
| Load | 60 cached switches at 250% scale on a Ryzen 9 8945HX with 31 GiB RAM. Ten loopback SSH hosts, eight simulated GPUs and 200 processes each, 200 ms input and two concurrent SFTP uploads. Switch P95 21 ms, main-loop P99 22.45 ms, 24 MiB hash-verified |
| Recovery | Invalid bytes, unavailable storage, unsupported schemas, damaged queues and interrupted imports. The packaged app preserved the original damaged file without showing command contents |
| Interface | Tested editor and task orchestration in ten languages. Checked 22 light screenshots, all 43 GIF frames and the app icon. Decoded the full WebM walkthrough |
| Distribution | Pending validation on all three platforms |

## Reproduce

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run smoke
npm run build
npm run test:previews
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
