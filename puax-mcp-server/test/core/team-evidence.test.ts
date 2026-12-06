import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AgentTeamManager } from '../../src/role-levels/agent-team.js';
import { roleLevelManager } from '../../src/role-levels/index.js';
import { CompletionCredentialStore } from '../../src/core/completion-credential.js';

describe('团队完成证据与依赖', () => {
  it('依赖未满足或凭证无效不得完成，解散后拒绝迟到写入', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-team-proof-'));
    const credentials = new CompletionCredentialStore(dir);
    const manager = new AgentTeamManager(roleLevelManager, credentials);
    const team = manager.createTeamFromTemplate('sprint-team', '测试团队');
    const first = manager.assignTask(team.id, {
      type: 'development', description: '先修实现', assignedTo: 'executor',
      priority: 'high', dependencies: [],
    });
    const second = manager.assignTask(team.id, {
      type: 'review', description: '再做审查', assignedTo: 'reviewer',
      priority: 'high', dependencies: [first.id],
    });
    expect(() => manager.updateTaskStatus(team.id, first.id, 'completed')).toThrow('PUAX_TEAM_PROOF_REQUIRED');
    const credential = credentials.issue({
      outcome_id: 'team-outcome', contract_id: 'team-contract', contract_revision: 1,
      code_revision: 'code-1', evidence_source: 'runtime_executed', evidence_ref: 'run-1',
      acceptance: ['@commands'], commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'hash' }],
    });
    const proof = { credential_id: credential.credential_id, contract_revision: 1, code_revision: 'code-1' };
    expect(() => manager.updateTaskStatus(team.id, second.id, 'completed', proof)).toThrow('PUAX_TEAM_DEPENDENCIES');
    expect(manager.updateTaskStatus(team.id, first.id, 'completed', proof).status).toBe('completed');
    expect(manager.updateTaskStatus(team.id, second.id, 'completed', proof).status).toBe('completed');
    credentials.revoke(credential.credential_id, '测试撤销');
    expect(() => manager.updateTaskStatus(team.id, second.id, 'completed', proof)).toThrow('PUAX_TEAM_PROOF_INVALID');
    manager.disbandTeam(team.id);
    expect(() => manager.updateTaskStatus(team.id, first.id, 'blocked')).toThrow('disbanded');
    rmSync(dir, { recursive: true, force: true });
  });
});
