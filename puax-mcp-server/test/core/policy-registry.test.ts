import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PolicyRegistry, type PolicyArtifact } from '../../src/core/policy-registry.js';
import { NamedAgentStore } from '../../src/core/named-agent.js';

function artifact(id: string): PolicyArtifact {
  return {
    id, version: `${id}@1`, invariants: ['INV-PROVENANCE-001'], counterexamples: ['current-evolve'],
    amb: { realRuns: 12, delta: 0.2, significant: true }, uxPassed: true,
    performancePassed: true, rollback: { previousVersion: 'none' },
  };
}

describe('策略制品与 canary 回滚', () => {
  it('canary 失败自动恢复上一默认版本，治理失败不得进入 canary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-policy-registry-'));
    const registry = new PolicyRegistry(dir);
    const a = registry.register(artifact('policy-a'));
    expect(a.status).toBe('candidate');
    registry.startCanary('policy-a');
    expect(registry.completeCanary('policy-a').status).toBe('default');

    registry.register(artifact('policy-b'));
    registry.startCanary('policy-b');
    const b = registry.completeCanary('policy-b', ['默认路径权限回退']);
    expect(b.status).toBe('rolled_back');
    expect(registry.get('policy-a')?.status).toBe('default');

    const rejected = registry.register({ ...artifact('policy-c'), invariants: [] });
    expect(rejected.status).toBe('rejected');
    expect(() => registry.startCanary('policy-c')).toThrow('PUAX_POLICY_NOT_PROMOTABLE');
    rmSync(dir, { recursive: true, force: true });
  });

  it('结构化反例伤疤幂等且不增加信任计数', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-scars-'));
    const agents = new NamedAgentStore(dir);
    const before = agents.load('main').stats;
    const scar = {
      scarId: 'scar-1', invariant: 'INV-PROVENANCE-001', trace: ['EvolveSuccess'],
      policyVersion: 'policy-a@1', regression: 'test/core/adversarial-tools.test.ts', lesson: '自报不得增信',
    };
    agents.recordCounterexample('main', scar);
    agents.recordCounterexample('main', scar);
    const after = agents.load('main');
    expect(after.scars).toHaveLength(1);
    expect(after.scars[0].invariant).toBe('INV-PROVENANCE-001');
    expect(after.stats).toEqual(before);
    expect(after.trust).toBe('T1');
    rmSync(dir, { recursive: true, force: true });
  });
});
