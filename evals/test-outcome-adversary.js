#!/usr/bin/env node

const { mkdtempSync, rmSync } = require('fs');
const { join } = require('path');
const { tmpdir } = require('os');

const dir = mkdtempSync(join(tmpdir(), 'puax-outcome-adversary-'));
process.env.PUAX_HOME = dir;
process.env.PUAX_USAGE_STATS = '0';

try {
  const { runEvolveCycle } = require('../puax-mcp-server/build/core/evolve-cycle.js');
  const { outcomeStore } = require('../puax-mcp-server/build/core/outcome-store.js');
  const { namedAgentStore } = require('../puax-mcp-server/build/core/named-agent.js');
  const { stateManager } = require('../puax-mcp-server/build/core/state-manager.js');
  const { resetSessionTool } = require('../puax-mcp-server/build/tools/hook-session.js');
  const { handleBreakthroughTool } = require('../puax-mcp-server/build/tools/handle-breakthrough.js');

  const evolve = runEvolveCycle({ session_id: 'adv', event: 'Manual', success: true, active_role: 'untrusted-role', agent_name: 'adv', force: true });
  const stopped = runEvolveCycle({ session_id: 'adv-stop', event: 'Stop', active_role: 'untrusted-stop', force: true });
  stateManager.setPressureLevel('adv-reset', 3);
  const reset = resetSessionTool.handler({ sessionId: 'adv-reset', resetType: 'all' });
  const breakthrough = handleBreakthroughTool.handler({ session_id: 'adv-reset' });

  if (outcomeStore.successRate('untrusted-role') !== undefined || outcomeStore.successRate('untrusted-stop') !== undefined) {
    throw new Error('未核验结局进入战绩');
  }
  if (namedAgentStore.load('adv').stats.cycles !== 0) throw new Error('未核验结局进入信任');
  if (stateManager.getPressureLevel('adv-reset') !== 3) throw new Error('未授权复位清压');
  if (evolve.outcome_proposal?.status !== 'untrusted' || stopped.outcome_proposal?.status !== 'unknown' || reset.success !== false || breakthrough.triggered !== false) {
    throw new Error('对抗语义不符合协议');
  }
  console.log('✅ 对抗结局评测：evolve / Stop / reset / breakthrough 均未铸造权威');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
