const { redact } = require('./redaction.cjs');
const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
const ALLOWED_ENV = ['CUDA_VISIBLE_DEVICES', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'PYTHONHASHSEED'];
async function collectManifest({ run, exec, dataIdentifier = '' }) {
  if (typeof dataIdentifier !== 'string' || dataIdentifier.length > 512) throw new Error('Data identifier must be at most 512 characters');
  const manifest = { format: 'serverconsole-reproducibility', version: 1, runId: run.id, serverId: run.serverId, capturedAt: Date.now(), observation: 'explicit-snapshot', cwd: run.cwd, command: run.command, gpu: run.gpu, parameters: run.parameters, dataIdentifier: redact(dataIdentifier) };
  const check = async (operation) => { try { return { available: true, ...await operation() }; } catch (error) { return { available: false, error: redact(String(error.message || error)).slice(0, 1000) }; } };
  const [git, runtime, driver] = await Promise.all([
    check(async () => {
      const output = await exec('cd -- ' + (run.cwd === '~' ? '"$HOME"' : quote(run.cwd)) + " && GIT_OPTIONAL_LOCKS=0 git rev-parse --verify HEAD && printf '__SC_STATUS__\\n' && GIT_OPTIONAL_LOCKS=0 git -c core.fsmonitor=false status --porcelain=v1 --untracked-files=normal", 8000);
      const [commit, ...status] = output.split('__SC_STATUS__\n');
      if (!/^[a-f0-9]{40,64}$/i.test(commit.trim()) || !status.length) throw new Error('Git metadata unavailable');
      return { commit: commit.trim(), dirty: Boolean(status.join('__SC_STATUS__\n').trim()) };
    }),
    check(async () => {
      const script = ['import sys,json,os,platform', 'result={"python":sys.version.split()[0],"kernel":platform.release(),"environment":{k:os.environ[k][:4096] for k in ' + JSON.stringify(ALLOWED_ENV) + ' if k in os.environ}}', 'try:', ' import torch', ' result.update({"pytorch":str(torch.__version__),"pytorchCuda":torch.version.cuda})', 'except Exception as error:', ' result.update({"pytorch":None,"pytorchCuda":None,"pytorchError":type(error).__name__})', 'print("__SC_ENV__"+json.dumps(result))'].join('\n');
      const output = await exec('python3 -I -B -c ' + quote(script), 20000), line = output.split(/\r?\n/).find((value) => value.startsWith('__SC_ENV__'));
      if (!line) throw new Error('Python environment metadata unavailable');
      const value = JSON.parse(line.slice('__SC_ENV__'.length));
      if (!value?.python || !value.kernel) throw new Error('Invalid Python environment metadata');
      return { python: String(value.python).slice(0, 200), kernel: String(value.kernel).slice(0, 200), pytorch: value.pytorch ? String(value.pytorch).slice(0, 200) : null, pytorchCuda: value.pytorchCuda ? String(value.pytorchCuda).slice(0, 200) : null, pytorchError: value.pytorchError ? String(value.pytorchError).slice(0, 200) : null, variables: Object.fromEntries(ALLOWED_ENV.flatMap((key) => typeof value.environment?.[key] === 'string' ? [[key, value.environment[key].slice(0, 4096)]] : [])) };
    }),
    check(async () => {
      const versions = [...new Set((await exec('nvidia-smi --query-gpu=driver_version --format=csv,noheader', 8000)).trim().split(/\r?\n/).filter((value) => /^\d+(?:\.\d+)+$/.test(value)))].slice(0, 64);
      if (!versions.length) throw new Error('Driver metadata unavailable');
      return { versions };
    }),
  ]);
  return redact({ ...manifest, git, runtime, driver });
}
module.exports = { collectManifest, ALLOWED_ENV };
