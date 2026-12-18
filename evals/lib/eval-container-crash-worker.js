const path = require('path');
const { preflightExecution, runCommand } = require('./command-runner.js');
const { loadTask } = require('./task-loader.js');

async function main() {
  const workspace = process.argv[2];
  const execution = preflightExecution('mock');
  const task = loadTask('yaml-parse-error');
  const result = await runCommand({
    task,
    command: { run: ['python', '-c', 'import time; time.sleep(30)'] },
    workspace,
    execution,
    timeoutSeconds: 5,
    label: 'parent-crash-reaper-test',
  });
  require('fs').writeFileSync(path.join(workspace, 'unexpected-completion.json'), JSON.stringify(result));
}
main().catch(() => process.exit(1));
