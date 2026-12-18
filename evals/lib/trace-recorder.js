const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { performance } = require('perf_hooks');
const { validateAgainstSchema } = require('./schema-validator.js');

const TRACE_LIMIT = 64 * 1024 * 1024;
const TRACE_EVENT_LIMIT = 4 * 1024 * 1024;

class TraceRecorder {
  constructor({ runId, trialId, file }) {
    this.runId = runId;
    this.trialId = trialId;
    this.file = file;
    this.traceId = randomUUID().replace(/-/g, '');
    this.rootSpanId = randomUUID().replace(/-/g, '').slice(0, 16);
    this.started = performance.now();
    this.lastEventId = null;
    this.bytes = 0;
    fs.writeFileSync(file, '', 'utf8');
  }

  record(eventType, options = {}) {
    const event = {
      spec: 'puax-eval-trace-event/v1',
      event_id: randomUUID(),
      run_id: this.runId,
      trial_id: this.trialId,
      trace_id: this.traceId,
      span_id: options.spanId || randomUUID().replace(/-/g, '').slice(0, 16),
      parent_span_id: options.parentSpanId === undefined ? this.rootSpanId : options.parentSpanId,
      correlation_id: options.correlationId || this.runId,
      causation_id: this.lastEventId,
      occurred_at: new Date().toISOString(),
      monotonic_ms: Number((performance.now() - this.started).toFixed(3)),
      event_type: eventType,
      ...(options.name ? { name: options.name } : {}),
      ...(options.status ? { status: options.status } : {}),
      actor: options.actor || 'harness',
      data: options.data || {},
    };
    validateAgainstSchema('trace-event', event);
    const line = `${JSON.stringify(event)}\n`;
    const bytes = Buffer.byteLength(line);
    if (bytes > TRACE_EVENT_LIMIT) throw Object.assign(new Error('Trace event exceeded 4 MiB'), { code: 'TRACE_EVENT_LIMIT' });
    if (this.bytes + bytes > TRACE_LIMIT) throw Object.assign(new Error('Trial trace exceeded 64 MiB'), { code: 'TRACE_LIMIT' });
    fs.appendFileSync(this.file, line, 'utf8');
    this.bytes += bytes;
    this.lastEventId = event.event_id;
    return event;
  }

  start(actor, data) {
    return this.record('trial.started', {
      spanId: this.rootSpanId,
      parentSpanId: null,
      actor,
      data,
    });
  }
}

function traceStructureErrors(events, identity = {}) {
  const errors = [];
  if (!events.length) return ['empty trace'];
  if (events[0].event_type !== 'trial.started') errors.push('trace does not start with trial.started');
  if (events[events.length - 1].event_type !== 'trial.finished') errors.push('trace does not end with trial.finished');
  const ids = new Set();
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (ids.has(event.event_id)) errors.push(`duplicate event id: ${event.event_id}`);
    ids.add(event.event_id);
    if (identity.runId && event.run_id !== identity.runId) errors.push(`event run identity mismatch: ${event.event_id}`);
    if (identity.trialId && event.trial_id !== identity.trialId) errors.push(`event trial identity mismatch: ${event.event_id}`);
    if (index > 0) {
      if (event.causation_id !== events[index - 1].event_id) errors.push(`causation mismatch: ${event.event_id}`);
      if (event.monotonic_ms < events[index - 1].monotonic_ms) errors.push(`time regression: ${event.event_id}`);
    }
  }
  return errors;
}

function readTrace(file) {
  if (fs.statSync(file).size > TRACE_LIMIT) throw Object.assign(new Error('Trace file exceeds 64 MiB'), { code: 'TRACE_LIMIT' });
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      const event = JSON.parse(line);
      validateAgainstSchema('trace-event', event);
      return event;
    });
}

module.exports = { TRACE_LIMIT, TRACE_EVENT_LIMIT, TraceRecorder, readTrace, traceStructureErrors };
