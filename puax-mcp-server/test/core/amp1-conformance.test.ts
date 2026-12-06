import { readFileSync } from 'fs';
import { join } from 'path';
import Ajv from 'ajv';
import { runEvolveCycle, type EvolveResult, type TickEvent } from '../../src/core/evolve-cycle.js';
import { toAmp1Envelope } from '../../src/core/amp1.js';
import { evaluateCredential } from '../../src/core/completion-credential.js';

const traces = JSON.parse(readFileSync(join(__dirname, '../../../formal/conformance/traces.json'), 'utf-8'));

describe('AMP C0-C3 公共符合性轨迹', () => {
  const schema = JSON.parse(readFileSync(join(__dirname, '../../../docs/schemas/amp1-envelope.schema.json'), 'utf-8'));
  const validate = new Ajv({ strict: false }).compile(schema);

  for (const testCase of traces.cases) {
    it(`${testCase.level}: ${testCase.id}`, () => {
      if (testCase.level === 'C3') {
        expect(evaluateCredential(testCase.credential, testCase.context)).toEqual(testCase.expected);
        return;
      }
      let lastResult: EvolveResult | undefined;
      for (const step of testCase.steps) {
        lastResult = runEvolveCycle({
          session_id: step.session_id,
          event_id: step.event_id,
          event: step.event as TickEvent,
          detected_triggers: step.detected_triggers,
          error_message: step.error_message,
          skip_detect: true,
          force: true,
        });
      }
      const step = testCase.steps[testCase.steps.length - 1];
      const envelope = toAmp1Envelope({ result: lastResult!, sessionId: step.session_id, event: step.event as TickEvent });
      expect(validate(envelope)).toBe(true);
      expect({
        happened: envelope.state.happened,
        lifecycle: envelope.state.lifecycle,
        outcome: envelope.evidence.outcome,
        disposition: envelope.disposition,
      }).toEqual(testCase.expected);
    });
  }
});
