const { readFileSync } = require('fs');
const { join } = require('path');

const SCHEMA_DIR = join(__dirname, '..', 'schemas');
const cache = new Map();

const SUPPORTED_KEYWORDS = new Set([
  '$schema', '$id', 'type', 'required', 'properties', 'additionalProperties', 'items',
  'enum', 'const', 'pattern', 'minLength', 'maxLength', 'minItems', 'uniqueItems',
  'minimum', 'maximum',
]);

function assertSupportedSchema(schema) {
  if (typeof schema === 'boolean') return;
  if (!schema || typeof schema !== 'object') throw new Error('Schema must be an object or boolean');
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key)) throw new Error(`Unsupported JSON Schema keyword: ${key}`);
  }
  for (const child of Object.values(schema.properties || {})) assertSupportedSchema(child);
  if (schema.items !== undefined) {
    if (Array.isArray(schema.items)) throw new Error('Tuple items are not supported by this schema subset');
    assertSupportedSchema(schema.items);
  }
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') assertSupportedSchema(schema.additionalProperties);
}

function loadSchema(name) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid schema name: ${name}`);
  if (!cache.has(name)) {
    const schema = JSON.parse(readFileSync(join(SCHEMA_DIR, `${name}.schema.json`), 'utf8'));
    assertSupportedSchema(schema);
    cache.set(name, schema);
  }
  return cache.get(name);
}

function matchesType(value, type) {
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return false;
}

function deepEqual(left, right) {
  if (left === right) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (typeof left === 'object') {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return deepEqual(leftKeys, rightKeys) && leftKeys.every(key => deepEqual(left[key], right[key]));
  }
  return false;
}

function validate(value, schema, path = '$', errors = []) {
  if (schema === true) return errors;
  if (schema === false) {
    errors.push(`${path}: rejected by false schema`);
    return errors;
  }
  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push(`${path}: expected constant ${JSON.stringify(schema.const)}`);
    return errors;
  }
  if (schema.enum && !schema.enum.some(candidate => deepEqual(value, candidate))) {
    errors.push(`${path}: expected one of ${schema.enum.join(', ')}`);
    return errors;
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => matchesType(value, type))) {
      errors.push(`${path}: expected ${types.join(' | ')}, got ${value === null ? 'null' : typeof value}`);
      return errors;
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: shorter than ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`${path}: longer than ${schema.maxLength}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${path}: does not match ${schema.pattern}`);
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: below minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${path}: above maximum ${schema.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: fewer than ${schema.minItems} items`);
    }
    if (schema.uniqueItems) {
      for (let left = 0; left < value.length; left++) for (let right = left + 1; right < value.length; right++) {
        if (deepEqual(value[left], value[right])) errors.push(`${path}: duplicate items at ${left} and ${right}`);
      }
    }
    if (schema.items !== undefined) value.forEach((item, index) => validate(item, schema.items, `${path}[${index}]`, errors));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!(Object.hasOwn(value, key))) errors.push(`${path}: missing ${key}`);
    }
    const properties = schema.properties || {};
    for (const [key, child] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) {
        validate(child, properties[key], `${path}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: unexpected property ${key}`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validate(child, schema.additionalProperties, `${path}.${key}`, errors);
      }
    }
  }
  return errors;
}

function validateAgainstSchema(name, value) {
  const errors = validate(value, loadSchema(name));
  if (errors.length) {
    const error = new Error(`${name} validation failed:\n${errors.map(item => `  - ${item}`).join('\n')}`);
    error.code = 'PUAX_EVAL_SCHEMA_INVALID';
    error.details = errors;
    throw error;
  }
  return value;
}

module.exports = { loadSchema, validateAgainstSchema, validate, assertSupportedSchema, deepEqual };
