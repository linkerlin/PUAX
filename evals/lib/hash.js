const { createHash } = require('crypto');

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  const data = Buffer.isBuffer(value) ? value : typeof value === 'string' ? value : stableStringify(value);
  return createHash('sha256').update(data).digest('hex');
}

module.exports = { stableStringify, sha256 };
