const { parentPort, workerData } = require('node:worker_threads');
const path = require('node:path');
const { HistoryDatabase } = require('./history-db.cjs');
const db = new HistoryDatabase(path.join(workerData.directory, 'monitoring.sqlite'));
try { db.migrate(path.join(workerData.directory, 'history.json')); }
catch (error) { parentPort.postMessage({ maintenanceError: 'Legacy history import failed: ' + String(error) }); }
db.cleanup();
const cleanup = setInterval(() => {
  try { db.cleanup(); } catch (error) { parentPort.postMessage({ maintenanceError: String(error) }); }
}, 15 * 60000);
parentPort.on('message', ({ id, method, payload }) => {
  try {
    let data;
    switch (method) {
      case 'snapshot': data = db.snapshot(payload); break;
      case 'buckets': data = db.appendBuckets(payload); break;
      case 'usageSnapshot': data = db.ingestUsage(payload, payload.collectedAt); break;
      case 'usageGap': db.usageLastAt?.delete(payload.server); db.usageOccupancy?.delete(payload.server); data = true; break;
      case 'gap': data = db.gap(payload.server, payload.at); break;
      case 'query': data = db.query(payload); break;
      case 'usage': data = db.usageByUserDays(payload.server, payload.rangeDays); break;
      case 'usageReport': data = db.usageReport(payload.servers, payload.rangeDays); break;
      case 'notificationEnqueue': data = db.notifications.enqueue(payload); break;
      case 'notificationClaim': data = db.notifications.claim(payload); break;
      case 'notificationFinish': data = db.notifications.finish(payload); break;
      case 'notificationRetry': data = db.notifications.retry(payload); break;
      case 'notificationList': data = db.notifications.list(payload); break;
      case 'runCreate': data = db.research.create(payload); break;
      case 'runGet': data = db.research.get(payload.id); break;
      case 'runList': data = db.research.list(payload); break;
      case 'runAbortUnsent': data = db.research.abortUnsent(payload); break;
      case 'runUpdate': data = db.research.update(payload); break;
      case 'runAppend': data = db.research.append(payload); break;
      case 'runDiagnose': data = db.research.diagnose(payload); break;
      case 'runManifestSave': data = db.research.manifestSave(payload); break;
      case 'runManifestGet': data = db.research.manifestGet(payload); break;
      case 'runMetrics': data = db.research.metrics(payload); break;
      case 'runDelete': data = db.research.remove(payload.id); break;
      case 'load': data = db.legacyLoad(); break;
      case 'save': data = db.legacySave(payload); break;
      case 'cleanup': data = db.cleanup(); break;
      case 'close': clearInterval(cleanup); db.close(); data = true; break;
      default: throw new Error('Unknown history operation');
    }
    parentPort.postMessage({ id, data });
    if (method === 'close') parentPort.close();
  } catch (error) { parentPort.postMessage({ id, error: String(error), code: error.code }); }
});
