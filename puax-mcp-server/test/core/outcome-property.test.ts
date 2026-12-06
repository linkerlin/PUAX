import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { OutcomeSettlementStore } from '../../src/core/outcome-settlement.js';
import { OutcomeStore } from '../../src/core/outcome-store.js';
import { NamedAgentStore } from '../../src/core/named-agent.js';
import { ProofStore } from '../../src/core/proof-store.js';

describe('结局随机属性回归', () => {
  it('任意重复与未核验交错下，权威胜场等于唯一可信 outcome 数', () => {
    let seed = 42;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    for (let run = 0; run < 20; run++) {
      const dir = mkdtempSync(join(tmpdir(), 'puax-outcome-property-'));
      const outcomes = new OutcomeStore(dir);
      const ledger = new OutcomeSettlementStore(dir, {
        outcomes, agents: new NamedAgentStore(dir), proofs: new ProofStore(dir),
      });
      const trusted = new Set<string>();
      for (let i = 0; i < 60; i++) {
        const id = `outcome-${Math.floor(random() * 15)}`;
        const source = random() < 0.45 ? 'agent_supplied' : 'runtime_executed';
        const result = ledger.settle({
          outcomeId: id, contractId: 'contract', sessionId: 'session', roleId: 'role', agentName: 'main',
          success: true, evidenceSource: source, evidenceRef: `proof-${id}`,
        });
        if (result.status === 'settled') trusted.add(id);
      }
      expect(outcomes.load().roles.role.wins).toBe(trusted.size);
      expect(ledger.readRecent(100)).toHaveLength(trusted.size);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
