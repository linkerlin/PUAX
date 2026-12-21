# PUAX TLA+ / TLC 形式化验证报告（`docs/tla/README.md`）

> 依据 `TLAPlus` 技能（五条核心铁律与 Phase 0–5 工作流）对 `puax-mcp-server@4.5.0` 执行全仓隐式状态机排查、双阶段对照抓反例、先红后绿源码修缮与全状态空间穷举验证。
>
> 现有模型与自动化运行器位于仓库 [`formal/`](../../formal/)；本文件提供标准化终审汇总报告与一键复现入口。

---

## 一、背景与建模抽象边界

PUAX 并非单步同步工具，而是包含会话状态机、乐观锁 CAS、跨进程文件锁、两段式验真凭证、昼夜双梦巩固、回滚快照与并发进度账本的心智运行时。本轮验证覆盖以下核心边界：

- **四类性质全覆盖**：新增与加固的终版模型均同时检查类型不变式（`TypeOK`）、核心安全不变式（Safety Invariants）、默认死锁检查（合法终态显式 `UNCHANGED vars` 自环，**未启用 `-deadlock`**）与合理弱公平（`WF_vars`）下的活性时序性质（Temporal Liveness）。
- **单模块 + 开关常量对照**：新增 3 套模型均采用开关常量（如 `FixRollbackPurge`、`AtomicDreamCreate`、`LockedProgressTx`），配合 7 份基线 `.cfg` 真实跑出预期反例（exit 12），终版 `.cfg` 跑出 `0 error` 且 `0 states left on queue`。
- **有限缩微抽象**：将无限域缩微至保留竞争对称性的最小集合（如 2 个并发写者、2 个会话、2 条配额容量边界、1–2 个笔记/实体），不证明 OS 文件系统底层故障或未建模的外部网络语义。

---

## 二、全仓隐式状态机盘点表

| 高频类别 | PUAX 状态流与核心约束 | 源码入口 | 形式化验证入口 |
| --- | --- | --- | --- |
| 1. 凭据租约与身份切换 | 受信完成凭证 `active / stale / revoked` 与 `code_revision` / `contract_revision` 绑定；纠偏新规则禁盗用旧凭证 | `completion-credential.ts`, `trusted-verifier.ts`, `dream-consolidator.ts` | `ContractEvidence.tla`, `DreamRollbackAndReentry.tla` |
| 2. 资源账本与幂等重放 | `evolve-progress.json` 多会话进度无丢更新与 `event_id` 幂等；`outcomes.jsonl` 结算唯一性 | `evolve-cycle.ts`, `outcome-settlement.ts` | `EvolveProgressConcurrency.tla`, `TargetProvenance.tla` |
| 3. 进程监督与冷却预算 | `DreamStore` 并发活跃容量 `<= 20`；`L0` 50 MB 配额保底淘汰收敛；压力冷却 | `dream-store.ts`, `memory-store.ts`, `pressure-system.ts` | `DreamCapacityAndBorgesGuard.tla`, `Pressure.tla` |
| 4. 两段式确认与验真 | 昼梦 `candidate → agent_checked → verified` 两段式跃迁；未验禁入 L3 | `dreamscape.ts`, `verify-completion.ts`, `memory-wiki.ts` | `DreamConsolidation.tla`, `DreamConsolidationBaseline.tla` |
| 5. 事件流与终态冻结 | `active → stopped` 终态冻结与迟到事件隔离；重放幂等 | `evolve-cycle.ts`, `state-manager.ts` | `SessionTick.tla`, `TransportReplay.tla` |
| 6. 巩固回滚与跨进程锁 | 夜梦巩固跨进程互斥（禁梦中套梦）；超预算回滚彻底清除中途新建孤儿文件 | `dream-consolidator.ts`, `state-migration.ts`, `dreamscape.ts` | `DreamRollbackAndReentry.tla` |
| 7. Wiki 熔断与并发归属 | 新建 Wiki 页须在作用域门锁内复查反博尔赫斯熔断器 | `memory-wiki.ts` | `DreamCapacityAndBorgesGuard.tla` |
| 8. 多维权限与能力发现 | 默认 13 黄金动词面与随访工具按需揭示；宿主挂载可回滚 | `tool-surface.ts`, `host-setup.ts`, `arena.ts` | `ToolSurface.tla`, `HostMount.tla`, `ArenaScope.tla`, `InjectionAuthority.tla`, `AuthorityComposition.tla` |

---

## 三、基线反例 Trace 摘要与修复 / 回归测试映射

| 基线对照配置 | 退出码 / 违例不变式 | 最小反例关键动作 | 源码修复 | 回归测试 |
| --- | --- | --- | --- | --- |
| `CurrentProvenance.cfg` | rc=12 / `NoUntrustedAuthority` | `EvolveSuccess`（自报推进权威） | `evolve-cycle.ts` 仅产 `outcome_proposal` | `test/core/model-counterexample.test.ts` |
| `EvalEvidenceBaseline.cfg` | rc=12 / `NoCrossRunAccepted` | `Stage`（跨 Run 试次重放） | Eval Harness 不可变 Run commit | `evals/test-eval-framework.js` |
| `EvalRegradeBaseline.cfg` | rc=12 / `NoFalsePublishSuccess` | `WriteCommit`（无效重判报捷） | Eval 重判提交校验 | `evals/test-eval-faults.js` |
| `EvalReaperBaseline.cfg` | rc=12 / `NoEarlyReap` | `Reap`（未到期容器被回收） | 容器回收到期守卫 | `evals/test-eval-boundaries.js` |
| `DreamConsolidationBaseline.cfg` | rc=12 / `NoUnverifiedPromotion` | `EmitHypothesis → AgentCheck → LeakyPromote` | `memory-wiki.ts` 仅放行 `active` 凭证与 `failure_trap` | `test/core/memory-wiki.test.ts` |
| `DreamRollbackAndReentry-baseline-orphan.cfg` | rc=12 / `NoOrphanAfterRollback` | `StartConsolidation → CreateMidPassNote → TriggerBudgetFail → ExecuteRollback` | `state-migration.ts` 增 `purgeExtraInSubdirs: ['memory']` | `test/core/tla-state-machine-regressions.test.ts` (Bug #3B) |
| `DreamRollbackAndReentry-baseline-reentry.cfg` | rc=12 / `NoNestedDream` | `StartConsolidation → EnterDaydream` | `dream-consolidator.ts` 跨进程 `consolidate.lock` + `dreamscape.ts` 预检 | `test/core/tla-state-machine-regressions.test.ts` (Bug #3A) |
| `DreamRollbackAndReentry-baseline-cred.cfg` | rc=12 / `NoStolenCredentialPromotion` | `StartConsolidation → CorrectNoteWithNewText` | `dream-consolidator.ts` 新纠偏规则强制 `disputed` 且清空 `credential_id` | `test/core/tla-state-machine-regressions.test.ts` (Bug #4) |
| `DreamCapacityAndBorgesGuard-baseline-cap.cfg` | rc=12 / `DreamCapacityRespected` | `DreamCheck` 双写者交错穿透容量 `20` | `dream-store.ts` 将容量检查移入 `withFileLock` 内原子执行 | `test/core/tla-state-machine-regressions.test.ts` (Bug #1) |
| `DreamCapacityAndBorgesGuard-baseline-borges.cfg` | rc=12 / `BorgesCircuitRespected` | `WikiCheck` 双写者交错穿透熔断 | `memory-wiki.ts` 新建页持 `.wiki-create.gate` 锁内原子复查 | `test/core/tla-state-machine-regressions.test.ts` (Bug #2) |
| `DreamCapacityAndBorgesGuard-baseline-quota.cfg` | rc=12 / `QuotaConvergedWhenEvictable` | `EnforceQuota` 单次仅淘汰 1 条 | `memory-store.ts` 循环扣减 `remainingBytes` 至配额 80% | `test/core/tla-state-machine-regressions.test.ts` (Bug #5b) |
| `EvolveProgressConcurrency-baseline.cfg` | rc=12 / `NoLostSessionProgress` | `LoadUnlocked` 无锁读-改-写覆写丢另一会话进度 | `evolve-cycle.ts` 用 `withFileLock` 包裹 `evolve-progress.json` | `test/core/tla-state-machine-regressions.test.ts` (Bug #5a) |

---

## 四、终版 SANY / TLC 穷举统计表

以下数字直接提取自 `formal/results/summary.json` 实测运行结果（完整保留千位分隔符）：

| 配置 | 预期 | 退出码 | 总生成状态 | 独立状态 | 队列余数 | 深度 | 耗时 | 结论 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `CurrentProvenance` | violation | 12 | 2 | 2 | - | 2 | 968ms | 复现预期反例 |
| `TargetProvenance` | pass | 0 | 25 | 8 | 0 | 4 | 1,003ms | 0 error |
| `ContractEvidence` | pass | 0 | 107 | 24 | 0 | 6 | 925ms | 0 error |
| `SessionTick` | pass | 0 | 13 | 4 | 0 | 3 | 955ms | 0 error |
| `Pressure` | pass | 0 | 178 | 45 | 0 | 10 | 937ms | 0 error |
| `TransportReplay` | pass | 0 | 25 | 8 | 0 | 4 | 944ms | 0 error |
| `StoreRecovery` | pass | 0 | 33 | 13 | 0 | 6 | 941ms | 0 error |
| `DreamCouncil` | pass | 0 | 97 | 16 | 0 | 7 | 1,015ms | 0 error |
| `InjectionAuthority` | pass | 0 | 14 | 5 | 0 | 4 | 982ms | 0 error |
| `AuthorityComposition` | pass | 0 | 37 | 9 | 0 | 5 | 990ms | 0 error |
| `ArenaScope` | pass | 0 | 49 | 12 | 0 | 5 | 930ms | 0 error |
| `TeamTask` | pass | 0 | 48 | 10 | 0 | 5 | 922ms | 0 error |
| `ToolSurface` | pass | 0 | 81 | 16 | 0 | 5 | 995ms | 0 error |
| `HostMount` | pass | 0 | 11 | 6 | 0 | 5 | 962ms | 0 error |
| `EvalEvidenceBaseline` | violation | 12 | 38 | 27 | - | 5 | 1,011ms | 复现预期反例 |
| `EvalEvidence` | pass | 0 | 233 | 81 | 0 | 9 | 1,024ms | 0 error |
| `EvalRegradeBaseline` | violation | 12 | 10 | 10 | - | 3 | 1,017ms | 复现预期反例 |
| `EvalRegrade` | pass | 0 | 137 | 43 | 0 | 7 | 972ms | 0 error |
| `EvalReaperBaseline` | violation | 12 | 5 | 5 | - | 2 | 957ms | 复现预期反例 |
| `EvalReaper` | pass | 0 | 24 | 12 | 0 | 5 | 1,000ms | 0 error |
| `DreamConsolidationBaseline` | violation | 12 | 4 | 4 | - | 4 | 1,003ms | 复现预期反例 |
| `DreamConsolidation` | pass | 0 | 30,623 | 5,762 | 0 | 16 | 1,702ms | 0 error (含活性) |
| `DreamRollbackAndReentry-baseline-orphan` | violation | 12 | 17 | 12 | - | 5 | 1,051ms | 复现预期反例 |
| `DreamRollbackAndReentry-baseline-reentry` | violation | 12 | 4 | 4 | - | 3 | 988ms | 复现预期反例 |
| `DreamRollbackAndReentry-baseline-cred` | violation | 12 | 5 | 5 | - | 3 | 1,022ms | 复现预期反例 |
| `DreamRollbackAndReentry` | pass | 0 | 25 | 12 | 0 | 5 | 990ms | 0 error (含活性) |
| `DreamCapacityAndBorgesGuard-baseline-cap` | violation | 12 | 90 | 45 | - | 5 | 1,027ms | 复现预期反例 |
| `DreamCapacityAndBorgesGuard-baseline-borges` | violation | 12 | 108 | 51 | - | 5 | 986ms | 复现预期反例 |
| `DreamCapacityAndBorgesGuard-baseline-quota` | violation | 12 | 6 | 6 | - | 2 | 990ms | 复现预期反例 |
| `DreamCapacityAndBorgesGuard` | pass | 0 | 82 | 32 | 0 | 6 | 1,021ms | 0 error (含活性) |
| `EvolveProgressConcurrency-baseline` | violation | 12 | 36 | 31 | - | 5 | 1,003ms | 复现预期反例 |
| `EvolveProgressConcurrency` | pass | 0 | 17 | 9 | 0 | 3 | 1,037ms | 0 error (含活性) |

---

## 五、一键复现命令与实测环境

```bash
# 运行全部 32 项（SANY 语法语义校验 + TLC -cleanup 隔离临时目录 + 反例转换）
node formal/run-tlc.js

# 运行反例驱动回归测试
npm --prefix puax-mcp-server test -- test/core/tla-state-machine-regressions.test.ts
```

- **实测环境**：Windows 11 (`10.0 amd64`) · Java `25.0.3+9-LTS` · `tla2tools.jar v1.7.4`（`TLC2 Version 2.19`, SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`）。
- **未覆盖边界**：本轮模型未覆盖真实 OS 磁盘掉电/半写撕裂、多宿主并发 NFS 锁语义以及真实外部 LLM API 超时返回；相关工程约束继续由 `atomicWriteFileSync`、SHA-256 校验与 `evals/test-process-crash.js` 兜底。
