# ServerConsole v0.21.0 validation

| Scope | Evidence |
| --- | --- |
| Local checks | 62 files and 469 tests on Windows, ESLint, TypeScript and a production build |
| Renderer | Source selection and notification history passed in all ten languages, including narrow drawers. Desktop checks cover navigation and independent failure of collectors |
| Integration | A local SSH server forwarded real HTTP requests through ssh2 to the Node collector. Tests covered stale responses, source switching, inaccessible credentials, damaged configuration and duplicate events |
| Notifications | SQLite worker restart, automatic backoff, lost acknowledgements, cancellation at shutdown, explicit retry and endpoint changes. Generic webhooks and Feishu used local fixtures |
| Hardware | One Linux host returned four GPU devices, 24 process entries and ten filesystems via read-only SSH. A second SSH endpoint closed before handshake |
| Local Windows package | 24 terminal, 36 native layout and 17 packaged checks. The build skipped the optional native rebuild |
| Load | 60 cached switches at 250% scale on a Ryzen 9 8945HX with 31 GiB RAM. Ten loopback SSH hosts, eight simulated GPUs each, 200 ms input and two overlapping SFTP uploads. P95 63.6 ms, main-loop P99 24.07 ms, 24 MiB hash-verified |
| Distribution | [Source CI](https://github.com/Moguifeng-9119/server-console/actions/runs/48902034161) and [desktop packages](https://github.com/Moguifeng-9119/server-console/actions/runs/48902035851) passed for `a527bf1` on Linux, macOS and Windows, including the NSIS upgrade from v0.20.0. Windows CI passed on a second attempt after the Japanese renderer timed out waiting for simulated IPC during initialization. |

No external webhook was contacted. The service example was not installed
on a host. Continuous collection requires an always-on machine and trusted
SSH aliases. See [collector setup](HEADLESS-MONITOR.md).

## Reproduce

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run smoke
npm run build
npm run test:collector
npm run test:research
npm run test:desktop
npm run test:workflow
npm run test:layout
```

Use `npm run dist:win:nsis` on Windows followed by `node scripts/native-ci.cjs`
and `npm run benchmark:desktop`. The native checks use isolated app storage.
