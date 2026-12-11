# ServerConsole v0.20.0 validation

| Scope | Evidence |
| --- | --- |
| Local checks | 60 files and 448 tests on Windows, ESLint, TypeScript and a production build |
| Renderer | 22 research checks including explicit captures, JSON download, MLflow curve invalidation on endpoint changes and navigation to a specific run from the GPU inspector |
| Integration | Real ssh2 forwarding to a loopback HTTP fixture using the MLflow REST schema. Tested paging, response limits, timeouts, redirects and filtering of sensitive parameters |
| Hardware | One existing Linux host returned four GPU process records. Both pmon and compute queries succeeded. Python and driver details persisted even though the selected directory lacked Git metadata |
| Remote tasks | The test job exited with code 7 and produced three loss values, including a gap. Log replay preserved the point count. The owned directory was removed. Another host closed the SSH connection before handshake |
| Local Windows package | 24 terminal, 36 native layout and 15 packaged checks passed. Local build skipped optional native rebuild |
| Load | 60 cached switches at 250% scale on a Ryzen 9 8945HX with 31 GiB RAM. Ten loopback SSH hosts, eight simulated GPUs each, 200 ms input and two overlapping SFTP uploads. P95 38.6 ms, main-loop P99 23.4 ms, 24 MiB hash-verified |
| Distribution | [Source CI](https://github.com/Moguifeng-9119/server-console/actions/runs/48894641433) and [desktop packages](https://github.com/Moguifeng-9119/server-console/actions/runs/48894644542) passed for `a795229` on Linux, macOS and Windows, including the NSIS upgrade from v0.19.0. Windows source CI passed on a second attempt after a timeout during the first page navigation. |

The MLflow fixture covers the [REST request contracts](https://mlflow.org/docs/latest/api_reference/rest-api.html).
The live GPU check covers a single driver configuration. Driver support varies by
product and mode, as described in the [NVIDIA utility reference](https://docs.nvidia.com/deploy/nvidia-smi/index.html).

## Reproduce

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run test:research
npm run test:desktop
npm run test:monitor
npm run test:layout
npm run demo
```

Use `npm run dist:win:nsis` on Windows followed by `node scripts/native-ci.cjs`
and `npm run benchmark:desktop`. The native checks use isolated app storage.
