# ServerConsole v0.20.0

Follow GPU activity back to an experiment and record its environment.

- In **GPU → GPU processes**, inspect usage per card, user and PID. A verified
  experiment name opens its run. The inspector checks the task runner's PID
  and Linux start time before matching descendants. These checks run on demand.
- In **Experiments → Reproducibility**, save a dataset identifier alongside the
  Git revision and working tree status, Python, PyTorch, CUDA and driver
  information. Inspect and download the JSON for each observation.
- In **Experiments → MLflow**, select the SSH server and remote loopback port.
  Browse experiments, runs, parameters and metric history in the new drawer.
  Read-only API queries use individual SSH channels.

Each snapshot describes the SSH login and checkout at capture time. Training
may have used a different interpreter or container. The four allowed variables
are CUDA_VISIBLE_DEVICES, OMP_NUM_THREADS, MKL_NUM_THREADS and PYTHONHASHSEED.
Review commands and dataset identifiers before sharing your export. Snapshots
are retained for the life of the run.

MLflow must be accessible over HTTP on the selected server's loopback address.
Authenticated MLflow deployments are unsupported in this version. Process
utilization requires driver support for pmon.

Windows and macOS packages are unsigned. macOS uses manual downloads.
Check the attached SHA256SUMS.txt before installing.

[Validation](https://github.com/Moguifeng-9119/server-console/blob/v0.20.0/docs/VALIDATION-0.20.0.md) · [GPU processes](https://github.com/Moguifeng-9119/server-console/blob/v0.20.0/assets/screenshots/gpu-processes.png) · [Reproducibility](https://github.com/Moguifeng-9119/server-console/blob/v0.20.0/assets/screenshots/reproducibility.png)
