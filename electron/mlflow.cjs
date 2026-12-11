const { loopbackJSON } = require('./ssh-http.cjs');
const { redact, redactText } = require('./redaction.cjs');
const id = (value) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new Error('Invalid MLflow ID');
  return value;
};
const text = (value, max = 300) => typeof value === 'string' ? redactText(value.slice(0, max)) : '';
const timestamp = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000 ? value : null;
const number = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;

function entries(data, key, cap) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.error_code || !(key in data) && Object.keys(data).some((k) => k !== 'next_page_token')) throw new Error('Unexpected MLflow response');
  const items = data[key] ?? [];
  if (!Array.isArray(items) || items.length > cap) throw new Error('Unexpected MLflow page size');
  return items;
}
const summary = (items, numeric) => redact(Object.fromEntries((Array.isArray(items) ? items : []).slice(0, 100)
  .filter((p) => p && typeof p.key === 'string' && p.key && p.key.length <= 250)
  .map(({ key, value }) => [key, numeric ? number(value) : text(value, 1024)])));

async function mlflow(connection, { port, view, experimentId, runId, metric, pageToken }) {
  if (pageToken !== undefined && (typeof pageToken !== 'string' || pageToken.length > 4096)) throw new Error('Invalid MLflow page token');
  const page = pageToken ? { page_token: pageToken } : {};
  const call = (endpoint, payload = undefined) => loopbackJSON(connection, {
    port, method: payload ? 'POST' : 'GET', path: '/api/2.0/mlflow/' + endpoint, payload,
  });
  let data, items;
  switch (view) {
    case 'experiments':
      data = await call('experiments/search', { max_results: 50, ...page });
      items = entries(data, 'experiments', 50).map((exp) => ({ id: id(exp.experiment_id), name: text(exp.name) }));
      break;
    case 'runs':
      data = await call('runs/search', { experiment_ids: [id(experimentId)], max_results: 25, ...page });
      items = entries(data, 'runs', 25).map(({ info, data: values }) => {
        if (info?.experiment_id !== experimentId) throw new Error('MLflow returned a different experiment');
        return { id: id(info.run_id ?? info.run_uuid), name: text(info.run_name), status: text(info.status, 24),
          startedAt: timestamp(info.start_time), finishedAt: timestamp(info.end_time),
          parameters: summary(values?.params, false), metrics: summary(values?.metrics, true) };
      });
      break;
    case 'history': {
      if (typeof metric !== 'string' || !metric.trim() || metric.length > 250 || /[\r\n\0]/.test(metric)) throw new Error('Invalid MLflow metric');
      const query = new URLSearchParams({ run_id: id(runId), metric_key: metric, max_results: '2000', ...page });
      data = await call('metrics/get-history?' + query);
      items = entries(data, 'metrics', 2000).map((point) => {
        if (point?.key !== metric || timestamp(point.timestamp) === null) throw new Error('Invalid MLflow metric record');
        return { at: point.timestamp, value: number(point.value), step: number(point.step) };
      }).sort((a, b) => a.at - b.at);
      break;
    }
    default: throw new Error('Unknown MLflow operation');
  }
  const next = data.next_page_token;
  if (next && (typeof next !== 'string' || next.length > 4096 || next === pageToken)) throw new Error('Invalid MLflow pagination');
  return { items, next: next || '' };
}
module.exports = { mlflow };
