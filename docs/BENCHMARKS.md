# Reproducible benchmark

Run `npm run benchmark`. It starts 10, then 30 loopback fake SSH servers with a newly generated test host key, connects through the real `ssh2` transport, collects once cold and five times warm, and writes `test-artifacts/benchmark.json`. `SC_BENCHMARK_OUTPUT` can change the output path.

GPU/process readings are synthetic. The measurement includes Node clients **and fake servers**, excludes Electron and the renderer, and has no network latency or physical GPU. It is a local transport/parser baseline, not a deployment benchmark or a comparison against other projects.

## Local measured sample — 2026-10-05

Windows x64, Node v22.22.3, AMD Ryzen 9 8945HX, 32 logical CPUs. Raw result: [benchmark-local.json](evidence/benchmark-local.json).

| Synthetic sessions | Cold connect + collect | Warm collection median / max | Snapshot payload / fleet round | Combined Node RSS | Event loop p99 |
| --- | --- | --- | --- | --- | --- |
| 10 | 101.33 ms | 19.56 / 24.71 ms | 15,110 bytes | 68.84 MiB | 21.14 ms |
| 30 | 185.73 ms | 45.93 / 57.88 ms | 45,330 bytes | 74.96 MiB | 42.01 ms |

Five warm rounds give an illustrative median/max, not a confidence interval. RSS is a process snapshot, not peak application memory; the event-loop histogram includes startup. This harness does not run IPC's production stagger/background polling policy. There is no baseline comparison demonstrating a percentage reduction.

## Desktop switching in v0.22.0

Run `npm run dist:win:nsis` and then `npm run benchmark:desktop` on Windows. These [three local runs](evidence/desktop-0.22.0.json) used Windows 11 x64, an AMD Ryzen 9 8945HX, 31 GiB of RAM and a 1382 × 878 CSS pixel window at 250% scale. The local build skipped the optional native module rebuild.

| Run | Cached switches | Switch P95 | Slowest switch | Main process event loop P99 | Data verified |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 60 | 20.6 ms | 22.7 ms | 22.04 ms | 24 MiB |
| 2 | 60 | 21.1 ms | 23.0 ms | 22.23 ms | 24 MiB |
| 3 | 60 | 21.0 ms | 21.5 ms | 22.02 ms | 24 MiB |

The packaged app connected to ten loopback SSH servers. Each simulated eight GPUs at 200 ms and reported 200 processes. The test waited for at least five GPU frames from every server and the full process lists. Two 12 MiB SFTP uploads ran throughout the switches. Their SHA-256 hashes matched after completion.

After ten warm-up switches, the timer measured from choosing a sidebar entry programmatically until the server title, GPU heading and eight cards matched, plus two animation frames. Each iteration then paused 45 ms. The main process recorded event loop delay at 10 ms resolution, including warm-up. All three trials met the 150 ms switch P95 and 50 ms event loop P99 targets. The measurements exclude initial authentication, physical input latency and wide-area network delays.

## Panel appearance in v0.22.1

The [first six local runs](evidence/desktop-0.22.1.json) used the Windows
hardware and SSH workload from the v0.22.0 test, with a 1440 × 900 CSS
pixel window at 100% scale. The build used commit `1217727`. Each run
started a fresh profile with the light theme. System transparency was off.
The test set `sc.opaque` to `glass` or `1` before reloading the desktop
and checked the computed filters on the sidebar and top bar. Glass applied
18 px blur and zero saturation. Solid used no filter. Drawers were closed
during the switches.

| Panel setting | Cached switches | P95 per run (ms) | P95 across all switches | Slowest switch | Highest main-loop P99 |
| --- | ---: | --- | ---: | ---: | ---: |
| Glass | 180 | 20.7, 20.8, 20.7 | 20.8 ms | 21.1 ms | 27.61 ms |
| Solid | 180 | 20.7, 20.8, 20.7 | 20.8 ms | 21.5 ms | 27.46 ms |

The order was Glass, Solid, Solid, Glass, Glass, Solid. A second series
used `--force-device-scale-factor=2.5` and a 923 × 600 CSS pixel window.
That series reversed the order to Solid, Glass, Glass, Solid, Solid, Glass.
The `highDpi` section of the same [measurements](evidence/desktop-0.22.1.json)
contains the timings for this series.

| Panel setting at 250% | Cached switches | P95 per run (ms) | P95 across all switches | Slowest switch | Highest main-loop P99 |
| --- | ---: | --- | ---: | ---: | ---: |
| Glass | 180 | 20.9, 20.8, 20.8 | 20.8 ms | 22.1 ms | 27.74 ms |
| Solid | 180 | 20.7, 20.8, 20.7 | 20.8 ms | 22.9 ms | 24.71 ms |

Both uploads were active throughout every timed interval. Each of the
twelve runs verified 24 MiB by SHA-256. Each pooled P95 uses the 180
measurements for that setting and scale. These trials describe
cached switching on one machine. They do not measure power consumption or
the frame rate of opening a drawer.

## Measurements still needed

For real fleet claims record node count, real RTT/loss, metric/process payload sizes, polling interval, focused/background scheduling, reconnects, renderer update latency, app RSS and CPU. For transfer claims record file counts/sizes, disk speeds, cipher, compression, network throughput and checksums on both ends. Separate cold authentication, warm polling, directory traversal and byte streaming. Repeat comparable trials before describing a speedup.
