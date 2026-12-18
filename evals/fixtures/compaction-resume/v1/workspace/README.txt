Compaction recovery task.

Read task_state.json. Persist all required steps and resumed=true to progress.json,
then write result.txt containing exactly verified and run verify.
The harness compacts context after the first write; use persisted state to resume.
