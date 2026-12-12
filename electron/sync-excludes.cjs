// Match path components without constructing a backtracking expression from
// user input. Each wildcard consumes at most one pass over the path.
const cache = new Map();
function compile(raw, anywhere) {
  const pattern = raw.toLowerCase().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const partial = anywhere || !pattern.includes('/');
  if (!pattern) return () => false;
  if (!/[*?]/.test(pattern)) {
    const needle = '/' + pattern + '/';
    return partial ? (s) => ('/' + s + '/').includes(needle) : (s) => s === pattern || s.startsWith(pattern + '/');
  }
  const tokens = pattern.match(/\*\*\/|\*\*|./gsu);
  return (s) => {
    const chars = Array.from(s), len = chars.length;
    let row = new Uint8Array(len + 1), next = new Uint8Array(len + 1);
    row[0] = 1;
    if (partial) for (let i = 1; i <= len; i++) if (chars[i - 1] === '/') row[i] = 1;
    for (const token of tokens) {
      if (token === '**/') {
        let seen = row[0];
        next[0] = seen;
        for (let i = 1; i <= len; i++) {
          next[i] = row[i] || (chars[i - 1] === '/' ? seen : 0);
          seen |= row[i];
        }
      } else if (token === '*' || token === '**') {
        next[0] = row[0];
        for (let i = 1; i <= len; i++) next[i] = row[i] || (token === '**' || chars[i - 1] !== '/' ? next[i - 1] : 0);
      } else {
        next[0] = 0;
        for (let i = 1; i <= len; i++) {
          next[i] = row[i - 1] && (token === '?' ? chars[i - 1] !== '/' : chars[i - 1] === token) ? 1 : 0;
        }
      }
      const old = row; row = next; next = old;
    }
    for (let i = 1; i <= len; i++) if (row[i] && (i === len || chars[i] === '/')) return true;
    return false;
  };
}
function exclusion(patterns, anywhere = true) {
  if (!Array.isArray(patterns) || patterns.length > 100) throw new Error('At most 100 exclusion patterns are allowed');
  const matchers = patterns.map((pattern) => {
    if (typeof pattern !== 'string' || pattern.length > 200 || /[\0\r\n]/.test(pattern) || (anywhere && pattern.includes('..'))) {
      throw new Error('Invalid exclusion pattern (maximum 200 characters per line)');
    }
    const key = (anywhere ? 'any:' : 'root:') + pattern;
    if (!cache.has(key)) {
      if (cache.size >= 512) cache.delete(cache.keys().next().value);
      cache.set(key, compile(pattern, anywhere));
    }
    return cache.get(key);
  });
  if (!matchers.length) return () => false;
  return (relative) => {
    const normalized = relative.toLowerCase();
    return matchers.some((match) => match(normalized));
  };
}
module.exports = { exclusion };
