const { redact } = require('./redaction.cjs');
function serverSummary(name, snapshot, intervalMs, now = Date.now()) {
  const snap = snapshot || {};
  const ageLimit = Math.max(15000, intervalMs * 8, Number(snap.monitoring?.effectiveIntervalMs || 0) * 4);
  const fresh = (at) => Number.isFinite(at) && at <= now + 1000 && now - at < ageLimit;
  const online = snap.status === 'online' && fresh(snap.collectedAt);
  const current = (lane) => online && snap.monitoring?.laneHealth?.[lane]?.healthy !== false &&
    fresh(snap.laneTimestamps?.[lane] ?? (!snap.lastLane || snap.lastLane === lane ? snap.collectedAt : null));
  const system = current('system'), gpu = current('gpu');
  const valid = (value) => Number.isFinite(value) && value >= 0;
  const mem = system && snap.memTotal > 0 && valid(snap.memTotal) && valid(snap.memUsed) && snap.memUsed <= snap.memTotal;
  return {
    name: redact(name), status: fresh(snap.collectedAt) ? snap.status : 'offline', collectedAt: snap.collectedAt || null,
    cpu: system && valid(snap.cpuUsage) && snap.cpuUsage <= 100 ? snap.cpuUsage : null,
    memUsed: mem ? snap.memUsed : null, memTotal: mem ? snap.memTotal : null,
    gpus: (snap.gpus || []).slice(0, 64).map((g) => {
      const available = (key) => gpu && fresh(g.observedAt ?? snap.laneTimestamps?.gpu ?? snap.collectedAt) &&
        !g.unavailableMetrics?.includes(key) && valid(g[key]) ? g[key] : null;
      return { index: g.index, name: g.name, util: available('util'), memUsed: available('memUsed'), memTotal: available('memTotal') || null, temp: available('temp') };
    }),
  };
}
function publicEvent(event) {
  return { at: event.at, title: redact(event.title), body: event.type === 'log-hit' ? '' : redact(event.body || '') };
}
module.exports = { serverSummary, publicEvent };
