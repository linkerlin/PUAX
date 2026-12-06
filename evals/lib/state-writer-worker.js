const { StateManager } = require('../../puax-mcp-server/build/core/state-manager.js');

const [dir, worker, countText] = process.argv.slice(2);
const manager = new StateManager(dir);
for (let i = 0; i < Number(countText); i++) {
  manager.recordFailure('shared-session', `${worker}-${i}`, 'Bash');
}
