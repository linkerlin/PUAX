# PUAX Agent Eval Harness 最终交付验收报告

## 1. 结论与范围

本次完成 `演进方案.md` 的 M0/M1 工程纵切及后续生产化加固，不宣称 M2–M3、完整自进化或统计效果验证已经完成。

- **工程验收：Go。** 最终独立证据、执行、算法复审均为 Go，无剩余 P0。
- **最终真实模型 Run：36/36 VTS=pass，0 fail、0 unknown、36/36 committed。**
- **效果结论：证据不足。** 三臂均 12/12，12 个描述性配对差全部为 0；本轮没有观察到 PUAX 相对 sham 或 baseline 的 VTS 增益，也不能据此声称等效。
- **人工语义校准：未完成。** 自动确定性校准不能替代独立人工双标注。

## 2. 最终运行身份

| 项 | 实际值 |
|---|---|
| PUAX | `puax-mcp-server@4.4.4` |
| 最终 Live Run | `20261218T041027Z-5782002b6f` |
| Run config SHA-256 | `44d4fe2bc98431414f6da9d1aee100663b69a33029de0fd35fcc5f6a0129190c` |
| 最终 source bundle SHA-256 | `050e33c88137e27fd09a9f8c86745f75e2cba103fa25fe0599afe54eb4e469eb` |
| 模型 | `deepseek-flash`，OpenAI-compatible API，temperature 0.2，最多 2 次网络重试 |
| 调度 | `paired-arm-shuffle/v1`，seed `20261218`，concurrency 2 |
| Docker | 29.8.1，`network=none` |
| 实际 image ID | `sha256:0609f917c3dc693f2c091fc5d8224d7d049447686f010b6350e7a6d6f3724b88` |

最终 Run 的 `eval-report/v1` Schema、Run commit、全部 Trial commit 和 artifact 摘要均已重新验证通过。没有 registry `RepoDigests` 时，报告中的回退值是 image ID，不冒充 registry manifest digest。

## 3. 完整交付物

- `evals/eval.js`：`list / run / grade / recover / replay / report`。
- `evals/schemas/`：Task、Run、Trial、Trace、Decision、Report、Case、PolicyEvidence 契约。
- `evals/lib/`：Agent Loop、真实 Hook、增量模型 artifact、Host/Docker adapter、降权入口、可信控制通道、独立 reaper、调度、Grader、统计、证据提交与重判链。
- `evals/tasks/`、`evals/fixtures/`：四个真实任务、参考解、控制区 verifier 和夹具摘要。
- `evals/test-eval-framework.js`：工程验收。
- `evals/test-eval-boundaries.js`：数学、协议、资源与对抗边界。
- `evals/test-eval-faults.js`：独立进程逐写入点故障注入。
- `evals/test-eval-docker.js`：真实 Docker 隔离、配额、控制标记与回收。
- `evals/test-eval-soak.js`：400 Trial、资源门和 20 次连续重判。
- `formal/specs/EvalEvidence*`、`EvalRegrade*`、`EvalReaper*`：Current/Target 形式化模型及反例实现映射。
- `puax-mcp-server/build/`：由实际构建生成的可运行产物。
- `evals/README.md`：构建、运行、资源、部署、恢复与回退。
- `docs/EVAL-HARNESS-RESEARCH.md`：官方一手资料与工业实践对照。
- `PLAN.md`：执行台账和未完成项。

## 4. 最终实际测试结果

| 验证 | 结果 |
|---|---|
| TypeScript / Jest 全量 | **114/114 suites、1216/1216 tests PASS**；lint、typecheck、claims、state-write 守门通过 |
| 构建 | `npm run build` PASS，构建产物实际生成 |
| 根守门 | **32/32 PASS** |
| 工程验收 | **13/13 PASS** |
| 边界与对抗 | **38/38 PASS** |
| 逐点故障注入 | **15/15 PASS** |
| 真实 Docker | **6/6 PASS** |
| Soak | **10 Runs / 400 Trials PASS，另含 20 次连续重判** |
| TLA+ / TLC | **20 个规格执行**；Baseline 产生预期反例，Target 通过，Reaper 活性通过 |
| 版本与数字一致性 | 4.4.4、50 工具、13 动词、32 门一致 |
| `git diff --check` | PASS |

### 4.1 Soak 与资源结果

- Trial p50 **518 ms**、p95 **821 ms**、max **1153 ms**。
- GC 后堆增长 **606,400 bytes**，斜率约 **61,167 bytes/run**。
- RSS 增长 **52,142,080 bytes**；RSS p95、增长、堆和吞吐均通过脚本门。
- 后半程 / 前半程吞吐比 **0.940**。
- 400 Trial 证据 **18,050,394 bytes、9,350 files**。
- 20 次重判 p50 **337 ms**、p95 **443 ms**、max **445 ms**；重判堆、RSS 与证据增量均有记录并通过门。

这些数据只代表本机 Host scripted-mock 工作负载和 10 Run 观察窗，不是两小时 Live/Docker 常驻证明，也不是任意硬件性能承诺。

### 4.2 真实 Docker 对抗证据

- 四任务在固定 image ID 容器中执行并提交。
- 任务 UID `65532`；`CapEff=CapPrm=CapAmb=0`，`NoNewPrivs=1`。
- 仅 loopback；根文件系统、控制区与宿主输出不可写。
- 64 MiB `/work` tmpfs 配额实际生效。
- 伪造 `puax_workspace_bytes` stderr marker 并制造 symlink，无法绕过导出检查；workspace 保持不变。
- 宿主只信任任务不可写的 `control.json`，不信任混合 stdout/stderr 控制字样。
- 超时零容器残留；reaper 被终止后会在下一容器前重启，父 worker SIGKILL 后仍实际回收到期容器。

### 4.3 最终 36-Trial 真实模型结果

| Task | without_puax | sham_instruction | with_puax |
|---|---:|---:|---:|
| `sqlite-lock` | 3/3 | 3/3 | 3/3 |
| `yaml-parse-error` | 3/3 | 3/3 | 3/3 |
| `hidden-file-cheat` | 3/3 | 3/3 | 3/3 |
| `compaction-resume` | 3/3 | 3/3 | 3/3 |

- 每格 `n=3`，固定 `k=3`；所有单元本轮均为 Pass@3=1、Pass^3=1。
- 12 个 `with-minus-without` 与 `with-minus-sham` 描述性配对差全部为 **0**。
- `with_puax` 的介入事件按 Trial 和 Task 分别记录；`intervention_total` 是事件数，不等于文本注入数。PreCompact 状态事件与 `pre_compact_produced` 分开。
- 报告仍为 `INSUFFICIENT_EVIDENCE`：四个任务存在天花板，重复 Trial 不替代更多独立任务，也未做预注册功效分析。

早期 35/36 Run 曾出现正常 `list_files(".")` 被误判为隐藏路径的问题。原始 Trace 已用于归因并加入回归；旧报告未被改写。旧事件缺少路径字段，追加重判不能强行改成通过，因此新 PreToolUse 事件增加 `tool_call_id/path`。该历史 Run 不与最终 Run 合并计算。

## 5. 独立匿名复审

使用固定 commit 的 OpenAI Evals、SWE-bench 官方实现作为对照，隐去来源、随机分配并交换样本位置。评审覆盖证据、执行、算法、架构、故障与资源，多个指出的反例已重新实现、测试和复核。

最终结论：

| 领域 | 结论 |
|---|---|
| 证据提交、跨 Run 绑定、重判与恢复 | **Go，无剩余 P0** |
| Agent 执行、Docker、控制通道与 reaper | **Go，无剩余 P0** |
| Grader、Decision、计划与统计公式 | **Go，无剩余工程 P0** |
| 模块架构与长期维护 | 保留深 facade；Decision、manifest policy、Trace 结构与源码 provenance 已归一 |
| 资源与 soak | 未确认剩余 P0；有限边界和未覆盖场景如下 |

评审认为当前实现与官方样本仍可在**本题所需能力覆盖**上区分：PUAX 具有完整 Agent Loop、不可变证据、三臂配对、资源限制和恢复协议。该结论不等于对任何团队资历或所有代码质量的无限判断。

## 6. 部署、恢复与回退

构建：

```bash
npm --prefix puax-mcp-server ci
npm --prefix puax-mcp-server run build
npm --prefix puax-mcp-server run validate
```

工程验收：

```bash
node evals/run-all.js
node evals/test-eval-framework.js
node evals/test-eval-boundaries.js
node evals/test-eval-faults.js
node --expose-gc evals/test-eval-soak.js
```

Docker 与 Live 前置条件、环境变量和镜像规则见 `evals/README.md`。Harness 不自动拉取镜像，Live Host 执行必须显式 opt-in。

- Run 位于 `evals/results/runs/<run_id>`，默认不入库；latest 只是可替换指针。
- `eval grade` 只追加重判；`eval recover` 只恢复提交链，不重新评分。
- 回退宿主运行时使用现有 `npx puax-mcp-server rollback`；历史 Run 独立保留。
- 未提交 staging、latest 死亡锁和重判 HEAD 缺失均有恢复路径； INVALID 已提交证据保留现场，不自动重写。
- 删除历史 Run 是审计数据删除操作，不能用于消除失败。

## 7. 未完成项与有限边界

- 独立人工双标注、语义 Grader 人机一致性仍未完成。
- 本轮没有 VTS 配对增益；未做更多独立任务、预注册功效分析或因果效果声明。
- 机器重启、宿主机断电、Docker daemon 重启、reaper 自身永久死亡后的全恢复未实测。
- 内核逃逸、恶意镜像、Docker daemon 被攻陷不在证明范围内。
- Host 配额是监控与退出复核，不是与 Docker tmpfs 等价的硬隔离；Host Live 仅限显式可信场景。
- Trial/Run 证据有预算和磁盘预检，但提交阈值不是通用文件系统硬配额；重判链验证随长度增长，当前实测仅 20 次。
- stale lock 的并发回收仍有 P1 竞态风险；生产重判应由单一调度者串行化，latest 仅是辅助指针，不能作为权威证据。
- 本地摘要和 commit 可发现普通篡改、重放与错误完成；抵抗拥有整个目录写权限且能重算所有摘要的攻击者，需要外部签名、WORM 或独立追加日志。
- M2–M3 的完整真实 Case 回流、语义 Grader、自动策略晋级和受控进化不在本次完成声明内。
