import { readFileSync } from 'fs';
import { join } from 'path';
import Ajv from 'ajv';
import { runEvolveCycle } from '../../src/core/evolve-cycle.js';
import { AMP1_SPEC, toAmp1Envelope } from '../../src/core/amp1.js';

describe('AMP/1.0-draft 信封', () => {
  it('真实心跳输出符合 schema 且保留事件与证据语义', () => {
    const sessionId = `amp1-${Date.now()}`;
    const result = runEvolveCycle({
      session_id: sessionId,
      event: 'UserPromptSubmit',
      event_id: 'amp1-event-1',
      detected_triggers: ['user_frustration'],
      skip_detect: true,
      force: true,
    });
    const envelope = toAmp1Envelope({ result, sessionId, event: 'UserPromptSubmit' });
    const schema = JSON.parse(readFileSync(join(__dirname, '../../../docs/schemas/amp1-envelope.schema.json'), 'utf-8'));
    const validate = new Ajv({ strict: false }).compile(schema);
    expect(validate(envelope)).toBe(true);
    expect(envelope.spec).toBe(AMP1_SPEC);
    expect(envelope.event.id).toBe('amp1-event-1');
    expect(envelope.evidence.source).toBe('unknown');
    expect(validate({ ...envelope, spec: 'AMP/0.1' })).toBe(false);
  });
});
