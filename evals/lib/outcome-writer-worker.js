const { OutcomeSettlementStore } = require('../../puax-mcp-server/build/core/outcome-settlement.js');
const { TaskContractStore } = require('../../puax-mcp-server/build/core/contract-store.js');

const [dir, countText] = process.argv.slice(2);
const ledger = new OutcomeSettlementStore(dir);
const contracts = new TaskContractStore(dir);
for (let i = 0; i < Number(countText); i++) {
  ledger.settle({
    outcomeId: 'shared-outcome', contractId: 'shared-contract', sessionId: 'shared-session',
    roleId: 'military-warrior', agentName: 'main', success: true,
    evidenceSource: 'runtime_executed', evidenceRef: 'run-shared',
    taskDigest: '并发可信结局', passed: 1, total: 1,
  });
  contracts.define({
    feature_id: 'shared-contract', intent: '并发合同', acceptance: ['@commands'],
    verify_commands: ['npm test'],
  }, 'operator');
}
