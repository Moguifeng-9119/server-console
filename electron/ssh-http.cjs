const http = require('node:http');

// Only main-process adapters choose paths and headers. One HTTP request per SSH
// channel, with no listening port, redirects, ambient proxy or pooled sockets.
function loopbackJSON(connection, { port, path, method = 'GET', payload = undefined, token = '', timeout = 12000, limit = 2 * 1024 * 1024 }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid service port');
  if (!/^\/(?!\/)[^\s#\\]*$/.test(path) || !['GET', 'POST'].includes(method)) throw new Error('Invalid service request');
  const body = payload === undefined ? '' : JSON.stringify(payload);
  if (Buffer.byteLength(body) > 65536) throw new Error('Service request is too large');
  return new Promise((resolve, reject) => {
    let done = false, channel, request, client;
    const finish = (error, result = undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      request?.destroy();
      channel?.destroy();
      if (error) reject(error);
      else if (client !== connection.client) reject(new Error('SSH connection changed'));
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('Remote service timed out')), timeout);
    const send = (error, stream) => {
      if (error) return finish(error);
      stream.on('error', finish);
      if (done) return stream.destroy();
      channel = stream;
      if (connection.client !== client) return finish(new Error('SSH connection changed'));
      try {
        request = http.request({
          hostname: '127.0.0.1', port, path, method, createConnection: () => channel,
          headers: { Accept: 'application/json', Connection: 'close',
            ...(token && { Authorization: 'Bearer ' + token }),
            ...(body && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) },
        }, (response) => {
          response.on('error', finish);
          response.on('aborted', () => finish(new Error('Remote response interrupted')));
          if (response.statusCode !== 200) return finish(new Error('Remote service HTTP ' + response.statusCode));
          const parts = [];
          let size = 0;
          response.on('data', (chunk) => {
            if (done) return;
            size += chunk.length;
            if (size > limit) return finish(new Error('Service response is too large'));
            parts.push(chunk);
          });
          response.once('end', () => {
            if (done) return;
            if (!response.complete) return finish(new Error('Incomplete service response'));
            try { finish(null, JSON.parse(Buffer.concat(parts).toString('utf8'))); }
            catch { finish(new Error('Remote service returned invalid JSON')); }
          });
        });
        request.on('error', finish);
        request.end(body);
      } catch (cause) { finish(cause); }
    };
    Promise.resolve().then(() => connection.connect()).then(() => {
      if (done) return;
      client = connection.client;
      client.forwardOut('127.0.0.1', 0, '127.0.0.1', port, send);
    }).catch(finish);
  });
}
module.exports = { loopbackJSON };
