import { readFileSync } from 'fs';
import { join } from 'path';
import { puaxEvolveTool } from '../../src/tools/evolve-cycle.js';
import { outcomeStore } from '../../src/core/outcome-store.js';
import { namedAgentStore } from '../../src/core/named-agent.js';

describe('TLC 反例 → 真实工具入口', () => {
  it('CurrentProvenance EvolveSuccess 在修复后不得增信', () => {
    const trace = JSON.parse(readFileSync(join(__dirname, '../../../formal/conformance/CurrentProvenance.counterexample.json'), 'utf-8'));
    expect(trace.action).toBe('EvolveSuccess');
    const result = puaxEvolveTool.handler(trace.input);
    expect(result.cycle.outcome_proposal?.status).toBe(trace.expected.outcome);
    expect(outcomeStore.successRate(trace.input.active_role)).toBeUndefined();
    expect(namedAgentStore.load(trace.input.agent_name).stats.cycles).toBe(0);
  });
});
