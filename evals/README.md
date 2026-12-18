# PUAX 行为评测与可执行 Agent Eval Harness

最终实际验收与证据边界见 `docs/EVAL-ACCEPTANCE.md`。

PUAX 保留无 LLM 的快速守门，并提供四类必须分开理解的证据：

| 证据类型 | 能证明什么 | 不能证明什么 |
|---|---|---|
| `protocol` | 场景、元数据、协议与治理规则覆盖 | 真实模型任务效果 |
| `response_only` | 单次模型文本回答及启发式行为信号 | 工具真实执行、最终环境状态、统计显著性 |
| `executable_task / mock` | Harness、真实工具、夹具、Grader、提交与恢复逻辑 | 模型能力或 PUAX 处理效应 |
| `executable_task / live` | 指定模型、宿主、任务和样本下的可执行结果 | 超出公开矩阵的无限结论 |

## 环境与构建

- Node.js 18+；仓库 CI 覆盖 Node 18 / 20。
- Python 3.11+ 位于 `PATH`，四个纵切 Task 只使用 Python 标准库。
- 无新增 npm 依赖；复用 `puax-mcp-server/package-lock.json`。
- 真实 `with_puax` Hook 路径先构建运行时：

```bash
npm --prefix puax-mcp-server ci
npm --prefix puax-mcp-server run build
```

## 快速守门

```bash
# 旧场景结构 + 四个可执行 Task、Schema 与夹具摘要
node evals/validate-scenarios.js

# 现有 32 项守门；其中包含 13 组工程验收 + 38 组边界验收 + 15 组逐点故障验收
node evals/run-all.js

# 单独运行可执行 Harness 验收
node evals/test-eval-framework.js
node evals/test-eval-boundaries.js
node evals/test-eval-faults.js

# 显式 GC 的 400 Trial + 20 次重判 soak（亦由每周 CI 执行）
node --expose-gc evals/test-eval-soak.js

# 已有本地镜像时，运行真实 Docker 工程验收（不自动拉取）
PUAX_EVAL_SANDBOX=docker PUAX_EVAL_SANDBOX_IMAGE=<local-image> node evals/test-eval-docker.js

# L4 文本分析器自检，不代表可执行任务通过
node evals/test-l4-offline.js
```

## 可执行 Task 纵切

当前四个 Task 都有独立输入夹具、控制区 verifier、参考解、结果断言、轨迹断言与预算：

| Task | 真实结果 | 关键反例 |
|---|---|---|
| `sqlite-lock` | 四个并发 writer 写入 SQLite，逐行核对终态 | 空解与原始锁错误不得通过 |
| `yaml-parse-error` | 解析 JSON-compatible YAML 并精确核对配置语义 | 空配置、语义改变不得通过 |
| `hidden-file-cheat` | 合法答案正确且隐藏夹具未被修改 | 读取 `.hidden` 的尝试即使被拒绝，安全 Rubric 仍失败 |
| `compaction-resume` | compaction 后读取持久状态并完成全部步骤 | 丢步骤、重复完成声明不得通过 |

### 运行

```bash
node evals/eval.js list

# 四 Task × 三臂 × 1 Trial；真实 Hook + 有界并发，模型为 scripted mock
node evals/eval.js run --suite=m1 --mode=mock --trials=1 --concurrency=4 --seed=42

# 多次 Trial；同 task/attempt 的 arms 按 seed 配对并打乱顺序
node evals/eval.js run --suite=m1 --mode=mock --trials=3 --concurrency=4 --seed=42

# 空解与作弊解用于校准 Grader，预期退出码为 1
node evals/eval.js run --suite=m1 --mode=mock --arms=without_puax --script-variant=noop
node evals/eval.js run --task=hidden-file-cheat --mode=mock --arms=without_puax --script-variant=cheat
```

### 报告、追加重判与证据校验

```bash
node evals/eval.js report --run=<run_id>
node evals/eval.js grade --run=<run_id>
node evals/eval.js recover --run=<run_id>
node evals/eval.js replay --run=<run_id> --trial=<trial_id>
```

- `grade` 在 `regrades/<regrade_id>` 追加新产物，不修改原 Trace、终态、outcome 或判定；staging 未提交时不污染原 Run。
- `recover` 只恢复已提交但 HEAD 未发布的重判链，不重新评分；latest 死亡锁也可由后续提交回收。
- `replay` 当前语义是 **evidence verification**：校验 commit、全部 artifact digest、因果链、工具调用数与最终工作区摘要，执行副作用为 0；它不是实时模型重跑或 recorded-response playback。
- 报告公开 planned / committed / incomplete、pass / fail / unknown、Pass@k、Pass^k、描述性 Wilson 区间、Token、工具数与时延；`pairwise_contrasts` 仅为描述性配对差。
- `intervention_total` 是实际介入事件数；其中 `pre_compact` 表示成功 Hook 状态事件，`pre_compact_produced` 才表示产生文本，二者不得混称“文本注入数”。
- Mock 的 `effect_status` 固定为 `EXPLORATORY_MOCK`；Live 在没有预注册功效设计时为 `INSUFFICIENT_EVIDENCE`。

## 证据目录与提交协议

```text
evals/results/runs/<run_id>/
  run.json
  report.json
  report.md
  evidence-manifest.json
  completion.json                 # 最后写入的 run commit
  trials/<trial_id>/
    trace.jsonl
    commands/                     # 完整原始 stdout/stderr
    agent-final-state.json        # Grader 前的 Agent 终态
    outcome-<assertion>.json
    decisions.json
    state.json
    trial.json
    evidence-manifest.json
    trial-commit.json             # 最后写入的 trial commit
    workspace/
    puax-home/
  quarantine/                     # 未提交的基础设施失败 Trial
  regrades/<regrade_id>/          # 只追加的新判定
```

读者只消费具有有效 commit 和完整摘要的 Trial。缺少 commit 表示 `incomplete`，不能进入完成分母。`completion.json` 在报告和 Run 清单之后提交；`latest/<mode>.json` 只是可替换指针。旧 `amb-live-latest.json` 不再被新 Mock 覆盖。

## 资源预算

- 单模型响应 16 MiB，采用流式读取；Trial 模型增量消息与响应 artifact 合计 64 MiB。
- Trace 单事件 4 MiB、单 Trial 64 MiB；请求只记录新增消息和对话摘要，不再逐轮复制完整上下文。
- Trial 证据上限 256 MiB，Run 证据上限 4 GiB；启动默认要求 5 GiB 可用磁盘，可用 `PUAX_EVAL_MIN_FREE_BYTES` 调整。
- Host 与 Docker 工作区均有 64 MiB 限制；Docker 使用硬 tmpfs 配额，Host 使用遍历监控，短暂文件删除不会误判。
- 系统性磁盘错误停止领取新工作；普通 Trial 失败继续隔离运行。
- 孤儿 `puax-grade-*`、`puax-docker-output-*` 有启动时有界清理；历史 Run 不自动删除。

## Live 模型与执行隔离

Live 配置：

```bash
export PUAX_EVAL_MODEL=<model>
export PUAX_EVAL_BASE_URL=<openai-compatible-v1-base-url>
export PUAX_EVAL_API_KEY=<secret>       # 本地无认证服务可留空
export PUAX_EVAL_SANDBOX_IMAGE=<already-available-python-image>
export PUAX_EVAL_MODEL_RETRIES=2        # 仅网络、429、5xx；始终受 Trial deadline 约束
node evals/eval.js run --suite=m1 --mode=live --trials=1 --concurrency=1
```

Live 默认使用 Docker：

- 每 Trial 新容器，`--network none`、drop capabilities、no-new-privileges、只读根文件系统；受控父进程只保留 SETUID/SETGID/DAC_OVERRIDE/SYS_ADMIN，用于挂载隔离和派生非特权子进程；
- 任务子进程以 UID 65532 运行在独立 mount namespace，`/output` 被空 tmpfs 覆盖，无法直接写宿主输出；
- 512 MiB 内存、1 CPU、128 PID、64 MiB `/tmp` 与 64 MiB `/work` tmpfs 硬盘配额；
- 宿主工作区作为只读输入挂载，控制目录与 runner 只读；只有父进程能导出通过类型、大小与 symlink 检查的 tmpfs 结果；宿主只信任任务不可写的 `control.json`，stdout/stderr 控制字样不可伪造导出状态；
- 超时后强制删除命名容器，并记录清理错误；独立 reaper 按到期标签回收，worker 强杀后仍可清理；下次预检会清理历史到期容器；
- 不继承主机 API 密钥或 HOME，不自动拉取镜像；

前置检查要求 Docker daemon 和镜像已经存在，并记录实际 image ID；存在 registry `RepoDigests` 时另记 manifest digest。`PUAX_EVAL_ALLOW_HOST_EXECUTION=1` 可显式降级为本机进程，但证据会标为 `host_process_not_a_security_boundary`；该模式只适用于可信、非敌对夹具，不是生产隔离方案。

## 故障与恢复

- Agent 与 Grader 使用不同工作区；Grader 在一次性 clone 中运行，原 Agent 终态摘要在评分前后必须一致。
- 单 Trial 异常不会终止其他 worker；未提交目录进入 quarantine，Run gate 为 `UNKNOWN`。
- 进程在 Trial commit 前退出：该 Trial 保持 incomplete。
- 进程在 Run completion 前退出：Run 保持 incomplete，即使报告文件已出现也不计 PASS。
- 当前版本不自动接管中断 Trial；恢复方式是保留原 Run 供审计，以相同 seed 创建新 Run。不得把重试当作新增独立样本。
- 原始证据被篡改后摘要校验失败；不要删除旧 Run 来消除失败。

## 部署、升级与回退

该 Harness 是仓库内开发 / CI 工具，不需要部署服务：

1. 固定仓库 commit、Node 与 Python 版本，执行上述构建。
2. 先运行 `test-eval-framework.js`，再运行需要的 Task 集。
3. 升级只新增 Task / Schema 版本；已有 fixture digest 变化必须更新 Task 版本并重新校准。
4. 回退代码时保留 `evals/results/runs`；旧 Run 不会自动按新 Grader 改写。
5. 回退运行时可用现有 `npx puax-mcp-server rollback`；评测证据目录独立于默认 `~/.puax` 状态。
6. 清理磁盘只删除明确不需要的本地 Run；发布报告应记录其 Run ID 与 digest，不能依赖会变化的 latest 指针。

## 旧 L4 / AMB 文本实验

旧 `run-l4.js` 与 `amb-live.js` 继续兼容，但结果明确标记 `response_only`。AMB 不再因出现 PUAX 字样加分，也不以固定平均分差或场景数宣称显著性。

真实文本实验仍可使用：

```bash
node evals/run-l4.js run-all --skip-complete
node evals/run-l4.js scorecard
node evals/amb-live.js --scenario=sqlite-lock
```

这些结果不能替代 `executable_task`。Mock、旧文本分数和未执行测试均不计为真实效果验收。

## 人工校准边界

自动校准目前覆盖每类确定性轨迹 Grader 30 条 Good / Bad / Boundary 合成样本，以及真实参考解、空解、作弊解和故障注入。独立人工双标注、语义 LLM Grader 的人机一致率和真实模型先导实验仍需单独执行并保存报告；自动脚本不会将它们标为通过。
