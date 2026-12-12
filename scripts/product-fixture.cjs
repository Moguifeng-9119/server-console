// All machines, training histories and file names here are fictional.
function installProductFixture(language) {
  localStorage.setItem('sc.refreshMs', '10000');
  localStorage.setItem('sc.opaque', 'glass');
  const zh = language.startsWith('zh'), MiB = 1024 ** 2;
  const now = Date.now();
  const configs = ['Atlas', 'Orion', 'Luna', 'Studio'].map((name, i) => ({
    id: 'fake' + (i + 1), name, host: name.toLowerCase() + '.lab', username: 'lab', port: 22, authType: 'key',
  }));
  const levels = [[65, 61, 14, 0, 44, 35, 12, 7], [27, 43, 32, 45, 14, 9, 37, 42], [67, 60, 38, 17], [28, 10, 8, 2]];
  const samples = configs.map((server, i) => {
    const gpus = levels[i].map((util, index) => {
      const pid = 14012 + index, user = ['jia', 'jia', 'min', 'sofia', 'leo', 'leo', 'alex', 'kai'][index];
      const memUsed = util ? 512 * (util * 2 + 5) : 256;
      return { index, name: ['NVIDIA H100 80GB', 'NVIDIA A100 80GB', 'NVIDIA A800 80GB', 'NVIDIA L40S'][i],
        util, memUsed, memTotal: i === 3 ? 49152 : 81920, temp: Math.round(32 + util * .5), power: 55 + 4 * util, fan: null,
        procs: util ? [{ pid, user, name: 'python', memMb: memUsed - 256 }] : [] };
    });
    const processes = gpus.flatMap((gpu) => gpu.procs.map(({ pid, user, memMb }) => ({
      pid, user, cpu: 24 + gpu.util, mem: 2, rssMb: Math.round(memMb * .3), state: 'R', started: '09:18',
      command: 'python ' + ['train.py --rank 0', 'train.py --rank 1', 'evaluate.py', 'sample.py', 'finetune.py --rank 0', 'finetune.py --rank 1', 'embed.py', 'inference.py'][gpu.index],
      gpu: gpu.index, gpuIndices: [gpu.index],
    })));
    return { id: server.id, status: 'online', gpus, gpuProcessesAvailable: true, processes, cpuCores: 96, cpuUsage: 32, loadAvg: [11.6, 13, 12],
      memUsed: 164, memTotal: 512, swapUsed: 0, swapTotal: 16, collectedAt: now };
  });
  window.__productSamples = samples;
  const wave = (i, shift) => Math.max(6, Math.min(86, 33 + 19 * Math.sin(i / 22 + shift) + 6 * Math.sin(i * .41) + (i % 37 < 14 ? 14 : 0) + 4 * Math.cos(i * 1.45 + shift)));
  const history = Object.fromEntries(configs.map(({ id }, shift) => [id, Array.from({ length: 96 }, (_, i) => ({ at: now - (97 - i) * 10000, value: wave(i, shift * 2) }))]));
  const runs = ['Vision encoder · ViT-B', 'ResNet · baseline', 'Augmentation study', 'Linear probe', 'Batch size sweep'].map((name, i) => {
    const status = ['running', 'succeeded', 'running', 'succeeded', 'stopped'][i];
    return { id: 'study-' + i, serverId: configs[i % 4].id, name, command: 'python train.py --config configs/vit.yaml', cwd: '/home/lab/vision',
      gpu: '0,1', parameters: { batch_size: 128, lr: 0.0003 }, totalSteps: 16000, status, startedAt: now - (i + 1) * 3900000,
      createdAt: now - (i + 1) * 3900000, updatedAt: now, exitCode: status === 'succeeded' ? 0 : null, events: [],
      summary: Object.entries({ loss: .328 + i * .02, val_loss: .36, step: 12000, epoch: 6, lr: .0003, throughput: 826 })
        .map(([key, value]) => ({ name: key, value: Number(value.toFixed(5)), at: now, step: 12000 })) };
  });
  const tasks = [
    ['encoder-v6.safetensors', 'download', 4180, 64], ['images-train.tar', 'relay', 16384, 38],
    ['validation.parquet', 'upload', 720, 100], ['run-06.jsonl', 'download', 4, 100],
  ].map(([name, kind, size, percent], i) => ({
    id: 'transfer-' + i, kind, name, size: size * MiB, transferred: Math.round(size * MiB * percent / 100),
    status: percent < 100 ? 'running' : 'done', speed: percent < 100 ? (86 - 20 * i) * MiB : 0, serverName: 'Atlas',
    peerName: kind === 'relay' ? 'Orion' : '', startedAt: now - 90000 - i * 20000, finishedAt: percent === 100 ? now - i * 20000 : 0,
    srcPath: (kind === 'upload' ? 'D:/vision/' : 'Atlas:/home/lab/vision/') + name,
    dstPath: (kind === 'download' ? 'D:/vision/' : (kind === 'upload' ? 'Atlas' : 'Orion') + ':/home/lab/vision/') + name,
  }));
  window.__productTasks = tasks;
  const items = (base, remote) => (remote ? ['checkpoints', 'configs', 'datasets', 'logs', 'src', 'encoder-v6.safetensors', 'evaluate.py', 'metrics.jsonl', 'README.md', 'requirements.txt', 'results.csv', 'train.py', 'vision.yaml']
    : ['configs', 'datasets', 'experiments', 'notebooks', 'src', 'analyze.ipynb', 'augment.py', 'environment.yml', 'labels.csv', 'README.md', 'train.py', 'validation.parquet'])
    .map((name, i) => ({ name, path: base + '/' + name, type: name.includes('.') ? 'file' : 'dir', size: i < 5 ? 0 : name === 'vision.yaml' ? new TextEncoder().encode(yaml).length : name.endsWith('safetensors') ? 4180 * MiB : name.endsWith('parquet') ? 720 * MiB : 5800 * i,
      mtime: now - 200000 * i, rights: i < 5 ? 'rwxr-xr-x' : 'rw-r--r--' }));
  const base = '/home/lab/vision';
  const workflow = [
    ['Train · Vision encoder', 'python train.py --config configs/vision.yaml', 'running'],
    ['Validate · Image retrieval', 'python evaluate.py --split validation --top-k 10', 'saved'],
    ['Export · Embedding index', 'python export.py --target embeddings/vision-v6', 'saved'],
    ['Linear probe · Small batch', 'python train.py --config configs/probe.yaml', 'saved'],
  ].map(([name, command, status], index) => ({
    id: 'job-' + index, serverId: 'fake1', name, command, status, cwd: base, gpu: '0,1',
    remoteId: !index ? 'job-live' : undefined,
  }));
  const yaml = [
    '# Vision encoder · Experiment 06',
    'experiment: vision-v6',
    'seed: 42',
    '',
    'model:',
    '  name: vit_base_patch16',
    '  image_size: 224',
    '  pretrained: true',
    '',
    'data:',
    '  root: ./datasets/vision',
    '  train_split: train',
    '  eval_split: validation',
    '  workers: 8',
    '',
    'trainer:',
    '  epochs: 20',
    '  batch_size: 32',
    '  precision: bf16',
    '  gradient_clip: 1.0',
    '  warmup_steps: 500',
    '',
    'optimizer:',
    '  name: adamw',
    '  learning_rate: 0.0003',
    '  weight_decay: 0.05',
    '',
    'evaluation:',
    '  batch_size: 32',
    '  metrics: [recall, accuracy]',
    '  interval: 1000',
    '',
    'logging:',
    '  directory: ./logs',
    '  interval: 25',
    '',
  ].join('\n');
  const api = window.api;
  const overrides = {
    listServers: () => configs,
    parallelCurrent: () => ({
      runId: 'last-query', command: 'nvidia-smi --query-gpu=index,utilization.gpu,memory.used --format=csv',
      status: 'succeeded', revision: 3, historyError: false, historySkipped: false,
      rows: configs.slice(0, 2).map(({ id, name }, i) => ({
        serverId: id, name, status: 'succeeded', code: 0, signal: null, truncated: false,
        text: ['index, utilization.gpu [%], memory.used [MiB]',
          ...samples[i].gpus.map(gpu => gpu.index + ', ' + gpu.util + ' %, ' + gpu.memUsed + ' MiB')].join('\n'),
      })),
    }),
    cmdHistoryList: () => ({ ok: true, data: [
      'nvidia-smi --query-gpu=index,utilization.gpu,memory.used --format=csv',
      'tail -n 20 ~/vision/logs/train.log',
      'df -h /data',
      'git -C ~/vision log -1 --oneline',
      'python -V && nvidia-smi -L',
      'du -sh ~/vision/checkpoints',
      'uptime',
    ].map((command, index) => ({ id: 'command-' + index, command, at: now - (index + 1) ** 2 * 310000,
      servers: [ ['Atlas', 'Orion'], ['Luna'], ['Atlas', 'Studio'], ['Orion'] ][index % 4], source: 'parallel', ok: index !== 2 })) }),
    transferList: () => tasks,
    historyLoad: () => history,
    localHome: () => 'D:/vision',
    sftpReadText: () => ({ ok: true, data: { text: yaml, size: new TextEncoder().encode(yaml).length, truncated: false, contentHash: 'a'.repeat(64) } }),
    sftpHome: () => ({ ok: true, data: base }),
    localList: () => ({ ok: true, data: { path: 'D:/vision', entries: items('D:/vision', false) } }),
    sftpList: () => ({ ok: true, data: { path: base, entries: items(base, true) } }),
    terminalAttach: () => ({ data: ['lab@atlas:~/vision$ tail -n 12 logs/train.log',
      ...Array.from({ length: 12 }, (_, i) => 'epoch 6    step ' + (11450 + i * 50) + ' / 16000    loss ' + (0.383 - .005 * i).toFixed(3) + '    lr 0.0003    ' + (815 + i) + ' samples/s'),
      'lab@atlas:~/vision$ '].join('\r\n'), sequence: 0 }),
    historyQuery: async (request) => {
      const result = await api.historyQuery(request);
      const shift = request.device === 'all' ? 0 : 2;
      for (const [i, p] of result.points.entries()) {
        const value = wave(i * .6, shift);
        Object.assign(p, { value, min: value - 3, max: value + 4 });
      }
      return result;
    },
    workbenchRequest: (request) => {
      let data = [];
      if (request.operation === 'workspaceList') data = [{
        id: 'vision-lab', serverId: 'fake1', name: 'Vision encoder · Experiment 06', cwd: base, gpu: '0,1',
        taskId: 'job-0', sessionName: 'vision-06', logPath: base + '/runs/06/train.jsonl', localPort: 6006, remotePort: 6006,
      }];
      if (request.operation === 'taskList') data = workflow;
      if (request.operation === 'watchList') data = [{ id: 'memory', serverId: 'fake1', model: 'H100', minFreeGiB: 40, durationSeconds: 120, enabled: true }];
      if (request.operation === 'ruleList') data = [{ id: 'gpu-temperature', name: 'Training', serverId: 'fake1', metric: 'temperature', threshold: 85, recovery: 78, durationSeconds: 60, enabled: true }];
      if (request.operation === 'eventList') data = [{ id: 'memory-free', type: 'gpu-available', serverId: 'fake1', title: 'GPU 3 · NVIDIA H100', body: '63.8 GiB available', at: now - 720000 }];
      if (request.operation === 'notificationGet') data = { enabled: false, types: ['training-anomaly'], adapter: 'auto' };
      if (request.operation === 'backupImport' && request.apply === false) data = { servers: 4, workspaces: 3, applied: false };
      if (request.operation === 'queueSnapshot') data = {
        ids: workflow.slice(0, 3).map((task) => task.id), tasks: workflow, stopOnFailure: true, revision: 1, paused: false,
      };
      if (request.operation === 'notificationList') data = [
        ['fake1', 'Vision encoder · ViT-B', 'Validation loss reached 0.328', 'delivered'],
        ['fake2', 'ResNet · baseline', 'Training complete · Exit code 0', 'delivered'],
        ['fake3', 'GPU 3 · NVIDIA A800', '73.5 GiB available for 15 min', 'retrying'],
        ['fake4', 'Linear probe', 'Evaluation complete · Accuracy 94.1%', 'delivered'],
      ].map(([serverId, title, body, status], i) => {
        const at = now - 60000 - i * 80000, error = status === 'delivered' ? '' : 'Webhook HTTP 503';
        return { id: 'entry-' + i, serverId, channel: i === 1 ? 'remote' : 'workbench', title, body, status, at, error,
          retryable: !!error, nextAt: error ? now + 60000 : null, updated: at, history: [{ at, error, status }] };
      });
      if (request.operation === 'sourceGet') data = { mode: 'headless', gatewayId: 'fake4', remoteId: 'atlas', port: 9187, configured: true, alertsManaged: true, lastAt: now };
      if (request.operation === 'envList') data = [];
      if (request.operation === 'system') data = { platform: 'Linux', at: now, filesystems: [{ mount: '/home/lab', device: '/dev/nvme0n1', percent: 47, available: 1.86 * 1024 ** 4 }],
        inodes: [{ mount: '/home/lab', percent: 7 }], disks: [{ device: 'nvme0n1', readBytesPerSecond: 180 * MiB, writeBytesPerSecond: 35 * MiB, busyPercent: 18 }],
        networks: [{ device: 'eth0', receiveBytesPerSecond: 80 * MiB, transmitBytesPerSecond: 45 * MiB }], capabilities: { containers: ['docker'], procfs: true, ratesReady: true } };
      if (request.operation === 'gpuProcesses') {
        const host = samples.find((item) => item.id === request.serverId);
        data = { at: now, pmon: true, apps: true, rows: host.gpus.flatMap((gpu) => gpu.procs.map((proc) => ({
          ...proc, index: gpu.index, sm: gpu.util, bandwidth: Math.round(gpu.util * .6), ...(gpu.index < 2 ? { runId: runs[0].id, run: runs[0].name } : {}),
        }))) };
      }
      if (request.operation === 'runList') data = runs;
      if (request.operation === 'runGet') data = { ...runs.find((item) => item.id === request.id), manifests: [{ id: '25d10b', at: now - 3600000 }] };
      if (request.operation === 'runManifestGet') data = { dataIdentifier: 'vision-set / 03', git: { available: true, commit: 'a7f568369c1dc23a5f590638299fa7a8667aa930', dirty: false },
        runtime: { available: true, python: '3.12.4', pytorch: '2.7.0', pytorchCuda: '12.8' }, driver: { available: true, versions: ['570.133.20'] } };
      if (request.operation === 'runMetrics') {
        const points = Array.from({ length: 241 }, (_, i) => ({
          at: now - (240 - i) * 16250, step: i * 50, value: request.name === 'step' ? i * 50 :
            i === 240 ? .328 : .28 + 2.2 * Math.exp(-i / 62) + (.07 + .22 * Math.exp(-i / 50)) * (Math.sin(i * 1.1) + Math.cos(i * 2.761) * .55),
        }));
        data = { points, total: points.length, downsampled: false };
      }
      return { ok: true, data };
    },
  };
  window.api = new Proxy(api, { get: (target, key) => Object.hasOwn(overrides, key) ? async (...args) => overrides[key](...args) : target[key] });
  window.addEventListener('load', () => {
    const caption = document.querySelector('[data-fixture-caption]');
    const restyle = () => {
      const footer = document.querySelector('.sidebar-foot');
      if (!footer) { requestAnimationFrame(restyle); return; }
      caption.style.cssText = 'font-size:11px;color:#656565;padding:12px 10px;pointer-events:none';
      caption.textContent = zh ? '演示数据' : 'Simulated data';
      footer.prepend(caption);
    };
    restyle();
  });
}
module.exports = { installProductFixture };
