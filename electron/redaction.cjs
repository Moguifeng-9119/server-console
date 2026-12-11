// Keep secrets out of summaries, notifications and exports. Original user commands
// are stored only in the local task definition so they can still execute verbatim.
const sensitiveKey = /password|passwd|passphrase|private.?key|keycontent|token$|(?:^|[^a-z])token[_-]|accessToken|refreshToken|authToken|authorization|cookie|secret|credential|webhook|environment|api.?key|access.?key|^env$/i;
const secretValue = /((?:^|[\s,;?&{[(])(?:--?)?["']?(?:[\w.-]{1,96}[-_.])?(?:password|passwd|passphrase|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie|webhook|accessToken|refreshToken|authToken|clientSecret)["']?(?:[ \t]{0,32}[=:][ \t]{0,32}|[ \t]{1,32}))(?:"(?:[^"\\\r\n]|\\.)*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s;,}&]+)/gim;

function redactText(value) {
  return value.slice(0, 65536)
    .replace(/-----BEGIN [^-\r\n]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]{0,40}PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/\b(?:Bearer|Basic)[ \t]+[^\s'";,}]+/gi, '[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, '[REDACTED]')
    .replace(/([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(secretValue, '$1[REDACTED]');
}
function redact(value, key = '', depth = 0) {
  if (depth > 12 || sensitiveKey.test(key)) return undefined;
  if (Array.isArray(value)) return value.slice(0, 2000).map((item) => redact(item, '', depth + 1));
  if (value && typeof value === 'object') {
    const entries = [];
    for (const [name, item] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(name)) continue;
      const result = redact(item, name, depth + 1);
      if (result !== undefined) entries.push([name, result]);
    }
    return Object.fromEntries(entries);
  }
  if (typeof value === 'string') return redactText(value);
  return typeof value === 'number' && !Number.isFinite(value) ? null : value;
}
module.exports = { redact, redactText };
