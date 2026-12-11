const https = require('node:https');

function webhookUrl(value) {
  let url;
  if (typeof value !== 'string' || !value || value.length > 4096) throw new Error('Invalid webhook URL');
  try { url = new URL(value); } catch { throw new Error('Invalid webhook URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Webhook must use HTTPS without URL credentials');
  return url;
}

function adapterFor(url, adapter = 'auto') {
  if (adapter === 'feishu' || adapter === 'webhook') return adapter;
  if (adapter !== 'auto') throw new Error('Unknown webhook adapter');
  if (['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname)) return 'feishu';
  if (['qyapi.weixin.qq.com', 'oapi.dingtalk.com'].includes(url.hostname)) return 'bot';
  return 'webhook';
}
function formatPayload(url, payload, adapter) {
  const kind = adapterFor(url, adapter);
  const text = payload.text ?? [payload.event?.title, payload.event?.body].filter(Boolean).join('\n');
  if (kind === 'feishu') return { msg_type: 'text', content: { text } };
  if (kind === 'bot') return { msgtype: 'text', text: { content: text } };
  return payload;
}
function deliveryError(message, retryable, uncertain = false) {
  return Object.assign(new Error(message), { retryable, uncertain });
}
function accepted(kind, status, body) {
  if (status < 200 || status >= 300) {
    throw deliveryError('Webhook HTTP ' + status, [408, 425, 429].includes(status) || status >= 500);
  }
  if (kind === 'webhook') return { delivered: true };
  let result;
  try { result = JSON.parse(body); } catch { throw deliveryError('Missing webhook confirmation', false, true); }
  const code = result?.code ?? result?.errcode ?? result?.StatusCode;
  if (code === undefined) throw deliveryError('Missing webhook confirmation', false, true);
  if (code !== 0 && code !== '0') {
    const reason = /^-?\d{1,12}$/.test(String(code)) ? ' (' + code + ')' : '';
    throw deliveryError('Webhook rejected the notification' + reason, ['9499', '230020', '45009', '429'].includes(String(code)));
  }
  return { delivered: true };
}

// Endpoints and response text can contain credentials. Persist only a status or numeric code.
function sendWebhook(url, payload, adapter = 'auto', eventId = '', signal = undefined) {
  const kind = adapterFor(url, adapter), body = Buffer.from(JSON.stringify(formatPayload(url, payload, adapter)));
  const headers = { 'content-type': 'application/json', 'content-length': body.length };
  if (eventId && /^[\w.:-]{1,300}$/.test(eventId)) headers['idempotency-key'] = eventId;
  return new Promise((resolve, reject) => {
    let sent = false, settled = false;
    const finish = (error, result = null) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const failed = () => finish(deliveryError('Webhook delivery failed', !sent, sent));
    const request = https.request(url, { method: 'POST', headers, signal }, (response) => {
      const status = response.statusCode || 0;
      if (kind === 'webhook' || status < 200 || status >= 300) {
        try { finish(null, accepted(kind, status, '')); } catch (error) { finish(error); }
        response.destroy(); return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 65536) {
          finish(deliveryError('Webhook confirmation too large', false, true)); response.destroy();
        } else chunks.push(chunk);
      });
      response.once('aborted', failed); response.once('error', failed);
      response.once('end', () => {
        try { finish(null, accepted(kind, status, Buffer.concat(chunks).toString('utf8'))); } catch (error) { finish(error); }
      });
    });
    const timer = setTimeout(() => {
      finish(deliveryError('Webhook timed out', !sent, sent)); request.destroy();
    }, 8000);
    request.once('finish', () => { sent = true; });
    request.once('error', failed); request.end(body);
  });
}
module.exports = { sendWebhook, webhookUrl, formatPayload, accepted };
