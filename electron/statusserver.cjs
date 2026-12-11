const http = require('node:http');
const os = require('node:os');
const nodeCrypto = require('node:crypto');

// 手机状态页：纯只读。一个 GET /status.json（GPU/显存/温度摘要 + 活跃传输 + 告警事件）
// 和一个内联单文件 HTML（浅色移动端布局，5s 轮询）。无凭据、无命令、无写入。
class StatusServer {
  constructor({ getSummary, token, log = (_tag, _detail) => {} }) {
    this.getSummary = getSummary;
    this.token = String(token || '');
    this.log = log;
    this.server = null;
    this.port = 0;
  }
  safeEqual(a, b) {
    const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
    if (ba.length !== bb.length || !ba.length) return false;
    return nodeCrypto.timingSafeEqual(ba, bb);
  }
  start(port = 0) {
    if (this.server) return Promise.resolve({ port: this.port });
    if (!this.token) this.token = nodeCrypto.randomBytes(16).toString('hex');
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://local');
          if (url.pathname !== '/' && url.pathname !== '/status.json') { res.writeHead(404); res.end(); return; }
          if (!this.safeEqual(url.searchParams.get('token'), this.token)) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Forbidden'); return; }
          if (url.pathname === '/status.json') {
            const body = JSON.stringify(this.getSummary());
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
            res.end(body);
            return;
          }
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
          res.end(StatusServer.page(url.searchParams.get('token') || ''));
        } catch (error) {
          this.log('statuspage-handler', String((error && error.message) || error));
          res.writeHead(500); res.end();
        }
      });
      server.on('error', (error) => { this.server = null; reject(error); });
      server.listen(port, '0.0.0.0', () => {
        this.server = server;
        const addr = server.address();
        this.port = typeof addr === 'object' && addr ? addr.port : Number(addr) || 0;
        resolve({ port: this.port });
      });
    });
  }
  stop() {
    const server = this.server;
    this.server = null; this.port = 0;
    if (!server) return;
    try { server.close(); } catch { /* already closed */ }
  }
  running() { return !!this.server; }
  lanAddresses(port = this.port) {
    const ips = [];
    for (const list of Object.values(os.networkInterfaces())) for (const ni of list || []) if (ni.family === 'IPv4' && !ni.internal) ips.push(ni.address);
    return { urls: [...new Set(ips)].filter((ip) => !ip.startsWith('169.254.')).map((ip) => `http://${ip}:${port}/?token=${this.token}`), localhost: `http://127.0.0.1:${port}/?token=${this.token}` };
  }

  // 单文件内联页面：无构建步骤，浅色移动端优先，5 秒轮询
  static page(token) {
    const tokenJson = JSON.stringify(token).replace(/</g, '\\u003c');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>ServerConsole Status</title>
<style>
:root { color-scheme: light; }
* { box-sizing: border-box; margin: 0; }
body { background: #f5f5f5; color: #171717; font: 14px/1.5 -apple-system, 'Segoe UI', Roboto, sans-serif; padding: max(16px, env(safe-area-inset-top)) 16px max(30px, env(safe-area-inset-bottom)); max-width: 760px; margin: auto; font-variant-numeric: tabular-nums; }
header { position: sticky; z-index: 1; top: 0; margin: 0 -16px 14px; padding: 12px 16px; background: rgb(245 245 245 / 78%); backdrop-filter: blur(18px); }
h1 { font-size: 23px; letter-spacing: -.025em; } .sub, .cpu, .meta, .empty, .evt time { color: #595959; font-size: 12px; }
.card { background: #fff; border: 1px solid #e5e5e5; border-radius: 18px; padding: 16px; margin-bottom: 12px; box-shadow: 0 2px 5px rgb(0 0 0 / 3%); }
.offline { color: #656565; }
.srv-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #a54812; flex: none; }
.dot.online { background: #212121; }
.srv-head b { flex: 1; min-width: 80px; overflow-wrap: anywhere; font-size: 16px; }
.gpu { margin: 14px 0 2px; }
.gpu .name { font-size: 13px; display: flex; justify-content: space-between; gap: 8px; }
.gpu .name span:first-child { overflow-wrap: anywhere; }
.gpu .name span:last-child { white-space: nowrap; }
.bar { height: 7px; background: #ededed; border-radius: 4px; overflow: hidden; margin: 5px 0; }
.bar i { display: block; height: 100%; background: #222; border-radius: 4px; }
.bar.mem i { background: #767676; }
.bar.hot i { background: #b42328; }
h2 { font-size: 15px; margin-bottom: 8px; }
.xfer, .evt { font-size: 13px; padding: 8px 0; border-top: 1px solid #ededed; display: flex; gap: 8px; align-items: center; }
.xfer .name, .evt .txt { flex: 1; min-width: 0; overflow-wrap: anywhere; }
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) { header { background: #f5f5f5; backdrop-filter: none; } }
</style></head><body>
<header><h1>ServerConsole</h1><div class="sub" id="sub" role="status">connecting…</div></header><div id="root"><div class="empty">…</div></div>
<script>
const TOKEN = ${tokenJson};
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (a, b) => (b > 0 ? Math.round(a / b * 100) : 0);
const gb = (n) => n == null ? '—' : (n / 1024).toFixed(1) + ' GiB';
function render(d) {
  document.getElementById('sub').textContent = 'updated ' + new Date(d.generatedAt).toLocaleTimeString();
  const root = document.getElementById('root');
  const parts = [];
  for (const s of d.servers || []) {
    parts.push('<div class="card' + (s.status !== 'online' ? ' offline' : '') + '"><div class="srv-head"><i class="dot ' + esc(s.status) + '"></i><b>' + esc(s.name) + '</b><span class="cpu">' + (s.cpu == null ? '' : 'CPU ' + s.cpu.toFixed(0) + '%') + (s.memTotal && s.memUsed != null ? ' · RAM ' + pct(s.memUsed, s.memTotal) + '%' : '') + '</span></div>');
    if (s.status !== 'online') parts.push('<div class="empty">offline</div>');
    for (const g of s.gpus || []) {
      const known = g.util != null, up = known ? Math.max(0, Math.min(100, g.util)) : 0, mp = pct(g.memUsed, g.memTotal);
      parts.push('<div class="gpu"><div class="name"><span>GPU ' + esc(g.index) + ' · ' + esc(g.name) + '</span><span>' + (g.temp != null ? g.temp + '°C · ' : '') + (known ? up + '%' : '—') + '</span></div>' +
        '<div class="bar' + (up > 90 ? ' hot' : '') + '"><i style="width:' + up + '%"></i></div>' +
        '<div class="bar mem"><i style="width:' + mp + '%"></i></div>' +
        '<div class="meta">' + gb(g.memUsed) + ' / ' + gb(g.memTotal) + '</div></div>');
    }
    parts.push('</div>');
  }
  const active = (d.transfers || []).filter((t) => t.active);
  parts.push('<div class="card"><h2>Transfers</h2>' + (active.length ? active.map((t) => '<div class="xfer"><span class="name">' + esc(t.name) + '</span><span class="meta">' + Math.round(t.percent || 0) + '%</span></div>').join('') : '<div class="empty">none</div>') + '</div>');
  parts.push('<div class="card"><h2>Recent events</h2>' + ((d.events || []).length ? (d.events || []).map((e) => '<div class="evt"><span class="txt">' + esc(e.title) + (e.body ? ' — ' + esc(e.body) : '') + '</span><time>' + new Date(e.at).toLocaleTimeString() + '</time></div>').join('') : '<div class="empty">none</div>') + '</div>');
  root.innerHTML = parts.join('');
}
async function tick() {
  try {
    const r = await fetch('/status.json?token=' + encodeURIComponent(TOKEN), { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    render(await r.json());
  } catch {
    document.getElementById('sub').textContent = 'Connection lost · showing cached data';
  } finally {
    setTimeout(tick, 5000);
  }
}
tick();
</script></body></html>`;
  }
}

module.exports = { StatusServer };
